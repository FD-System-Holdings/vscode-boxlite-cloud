import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { ChildProcess, spawn } from 'child_process';
import {
  BridgeRequest,
  BridgeResponse,
  BoxListItem,
  CreateBoxArgs,
  CreateBoxResult,
  RemoveBoxOptions,
  ExecResult,
  TunnelResult,
  TailLogResult,
  VolumeItem,
  CreateVolumeArgs,
  ImageItem,
  ImageUsage,
  ImageDetail,
  RegistryLoginArgs,
  CreateImageAliasArgs,
  DeleteImageAliasArgs,
  CheckpointItem,
  CreateCheckpointArgs,
  DomainItem,
  DomainListResult,
  CreateDomainArgs,
  BindDomainArgs,
  UpdateDomainArgs,
  VerifySecretInjectionArgs,
  VerifySecretInjectionResult
} from './protocol';
import { CredentialsManager } from '../auth/credentials';
import { PythonEnvManager } from './env';
import { diagnoseError } from '../util/diagnosis';
import { parseExecutableCommand, createCleanSubprocessEnv } from '../util/process';
import { redactSensitiveText } from '../ssh/parse';

export class BoxLiteBridgeClient implements vscode.Disposable {
  private process: ChildProcess | null = null;
  private stdoutRl: readline.Interface | null = null;
  private stderrRl: readline.Interface | null = null;
  private pendingRequests = new Map<
    string,
    {
      resolve: (data: any) => void;
      reject: (err: any) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private inFlightReads = new Map<string, Promise<any>>();
  private requestCounter = 0;
  private startPromise: Promise<ChildProcess> | null = null;
  private spawnGeneration = 0;
  private isDisposed = false;

  constructor(
    private context: vscode.ExtensionContext,
    private credentials: CredentialsManager,
    private envManager: PythonEnvManager,
    private outputChannel: vscode.OutputChannel
  ) {}

  private safeLog(message: string): void {
    if (this.isDisposed) {
      return;
    }
    try {
      this.outputChannel.appendLine(message);
    } catch {
      // Ignore writes after output channel disposal
    }
  }

  private coalesceRead<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlightReads.get(key) as Promise<T> | undefined;
    if (existing) {
      return existing;
    }

    const promise = fn().finally(() => {
      if (this.inFlightReads.get(key) === promise) {
        this.inFlightReads.delete(key);
      }
    });
    this.inFlightReads.set(key, promise);
    return promise;
  }

  public async getBridgeScriptPath(): Promise<string> {
    const candidates = [
      path.join(this.context.extensionPath, 'src', 'bridge', 'python', 'bridge.py'),
      path.join(this.context.extensionPath, 'dist', 'python', 'bridge.py'),
      path.join(this.context.extensionPath, 'python', 'bridge.py')
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        return p;
      }
    }
    return candidates[0];
  }

  private async ensureProcess(): Promise<ChildProcess> {
    if (this.process && !this.process.killed) {
      return this.process;
    }

    if (this.startPromise) {
      return this.startPromise;
    }

    const generation = this.spawnGeneration;
    const promise = this.spawnBridgeProcess(generation).finally(() => {
      if (this.startPromise === promise) {
        this.startPromise = null;
      }
    });
    this.startPromise = promise;

    return promise;
  }

  private async spawnBridgeProcess(generation: number): Promise<ChildProcess> {
    if (this.isDisposed) {
      throw new Error('Bridge client is disposed');
    }

    const apiKey = await this.credentials.getApiKey();
    const restUrl = this.credentials.getRestUrl();
    const pythonPath = await this.envManager.getPythonPath();
    const scriptPath = await this.getBridgeScriptPath();

    if (this.isDisposed) {
      throw new Error('Bridge client is disposed');
    }
    if (generation !== this.spawnGeneration) {
      throw new Error('Bridge restarted during startup');
    }

    const env = createCleanSubprocessEnv({
      BOXLITE_API_KEY: apiKey || '',
      BOXLITE_REST_URL: restUrl,
      PYTHONUNBUFFERED: '1',
      PYTHONUTF8: '1'
    });

    const { bin, args: parsedArgs } = parseExecutableCommand(pythonPath);
    const args = parsedArgs.concat([scriptPath]);

    this.safeLog(`[bridge] Starting python bridge: ${bin} ${args.join(' ')}`);

    const proc = spawn(bin, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    if (this.isDisposed || generation !== this.spawnGeneration) {
      try {
        proc.kill();
      } catch {
        // Ignore
      }
      throw new Error(this.isDisposed ? 'Bridge client is disposed' : 'Bridge restarted during startup');
    }

    proc.on('error', (err) => {
      this.safeLog(`[bridge] Process error: ${err.message}`);
      if (this.process === proc) {
        this.closeReadlines();
        this.rejectAllPending(err);
        this.process = null;
      }
    });

    proc.on('exit', (code, signal) => {
      this.safeLog(`[bridge] Process exited with code ${code}, signal ${signal}`);
      if (this.process === proc) {
        this.closeReadlines();
        this.rejectAllPending(new Error(`Bridge process exited with code ${code}`));
        this.process = null;
      }
    });

    if (proc.stdin) {
      proc.stdin.on('error', (err) => {
        this.safeLog(`[bridge] stdin error: ${err.message}`);
      });
    }

    if (proc.stderr) {
      this.stderrRl = readline.createInterface({ input: proc.stderr });
      this.stderrRl.on('line', (line) => {
        this.safeLog(`[bridge:py] ${redactSensitiveText(line)}`);
      });
    }

    if (proc.stdout) {
      this.stdoutRl = readline.createInterface({ input: proc.stdout });
      this.stdoutRl.on('line', (line) => {
        this.handleStdoutLine(line);
      });
    }

    this.process = proc;
    return proc;
  }

  private closeReadlines(): void {
    if (this.stdoutRl) {
      try {
        this.stdoutRl.close();
      } catch {
        // Ignore
      }
      this.stdoutRl = null;
    }
    if (this.stderrRl) {
      try {
        this.stderrRl.close();
      } catch {
        // Ignore
      }
      this.stderrRl = null;
    }
  }

  private handleStdoutLine(line: string) {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }

    try {
      const res: BridgeResponse = JSON.parse(trimmed);
      if (res && res.id) {
        const pending = this.pendingRequests.get(res.id);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingRequests.delete(res.id);

          if (res.success) {
            pending.resolve(res.data);
          } else {
            const errPayload = res.error || { code: 'UnknownError', message: 'Failed' };
            const diag = errPayload.diagnosis || diagnoseError(errPayload.message, errPayload.code).summary;
            const err = new Error(`BoxLite error [${errPayload.code}]: ${errPayload.message}\nDiagnosis: ${diag}`);
            (err as any).payload = errPayload;
            pending.reject(err);
          }
        }
      }
    } catch (e: any) {
      this.safeLog(`[bridge] Unrecognized output: ${redactSensitiveText(trimmed)}`);
    }
  }

  private rejectAllPending(err: Error) {
    for (const [, req] of this.pendingRequests.entries()) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pendingRequests.clear();
  }

  public async sendRequest<T = any>(op: string, args: any = {}, timeoutMs = 60000): Promise<T> {
    const proc = await this.ensureProcess();
    const reqId = `req_${++this.requestCounter}_${Date.now()}`;
    const req: BridgeRequest = { id: reqId, op, args };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        reject(new Error(`BoxLite operation '${op}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pendingRequests.set(reqId, { resolve, reject, timer });

      const cleanupBrokenProcess = () => {
        if (this.process === proc) {
          this.closeReadlines();
          try {
            proc.kill();
          } catch {
            // Ignore
          }
          this.process = null;
        }
      };

      const line = JSON.stringify(req) + '\n';
      if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
        try {
          proc.stdin.write(line);
        } catch (err: any) {
          clearTimeout(timer);
          this.pendingRequests.delete(reqId);
          cleanupBrokenProcess();
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      } else {
        clearTimeout(timer);
        this.pendingRequests.delete(reqId);
        cleanupBrokenProcess();
        reject(new Error('Bridge stdin is closed'));
      }
    });
  }

  // BoxLite Cloud API Methods
  public async listBoxes(): Promise<BoxListItem[]> {
    return this.coalesceRead('list_boxes', async () => {
      const res = await this.sendRequest<{ boxes: BoxListItem[] }>('list_boxes', {}, 20000);
      return res.boxes || [];
    });
  }

  public async inspectBox(boxId: string): Promise<any> {
    const res = await this.sendRequest<{ box: any }>('inspect_box', { boxId }, 20000);
    return res.box;
  }

  public async createBox(args: CreateBoxArgs): Promise<CreateBoxResult> {
    return this.sendRequest<CreateBoxResult>('create_box', args, 120000);
  }

  public async startBox(boxId: string): Promise<{ boxId: string; status: string }> {
    return this.sendRequest('start_box', { boxId }, 30000);
  }

  public async stopBox(boxId: string): Promise<{ boxId: string; status: string }> {
    return this.sendRequest('stop_box', { boxId }, 30000);
  }

  public async removeBox(
    boxId: string,
    options?: RemoveBoxOptions
  ): Promise<{ boxId: string; removed: boolean; notFound?: boolean }> {
    return this.sendRequest<{ boxId: string; removed: boolean; notFound?: boolean }>(
      'remove_box',
      { boxId, ignoreNotFound: Boolean(options?.ignoreNotFound) },
      30000
    );
  }

  public async exec(boxId: string, command: string, args: string[] = []): Promise<ExecResult> {
    return this.sendRequest<ExecResult>('exec', { boxId, command, args }, 60000);
  }

  public async copyIn(boxId: string, source: string, destination: string): Promise<boolean> {
    const res = await this.sendRequest<{ success: boolean }>('copy_in', { boxId, source, destination }, 120000);
    return res.success;
  }

  public async tunnel(boxId: string, port: number, isPublic = true): Promise<TunnelResult> {
    return this.sendRequest<TunnelResult>('tunnel', { boxId, port, isPublic }, 60000);
  }

  public async revokeTunnel(boxId: string, port: number): Promise<boolean> {
    const res = await this.sendRequest<{ revoked: boolean }>('revoke_tunnel', { boxId, port }, 30000);
    return res.revoked;
  }

  public async updateInbound(boxId: string, mode: 'enabled' | 'disabled'): Promise<void> {
    await this.sendRequest('update_inbound', { boxId, mode }, 30000);
  }

  public async updateOutbound(boxId: string, mode: 'enabled' | 'disabled', allowNet: string[] = []): Promise<void> {
    await this.sendRequest('update_outbound', { boxId, mode, allowNet }, 30000);
  }

  public async tailLog(boxId: string, logFile = '/tmp/server.log', lines = 100): Promise<TailLogResult> {
    return this.sendRequest<TailLogResult>('tail_log', { boxId, logFile, lines }, 15000);
  }

  // Volume Operations
  public async listVolumes(): Promise<VolumeItem[]> {
    return this.coalesceRead('list_volumes', async () => {
      const res = await this.sendRequest<{ volumes: VolumeItem[] }>('list_volumes', {}, 20000);
      return res.volumes || [];
    });
  }

  public async createVolume(args: CreateVolumeArgs = {}): Promise<VolumeItem> {
    return this.sendRequest<VolumeItem>('create_volume', args, 60000);
  }

  public async inspectVolume(volumeId: string): Promise<any> {
    const res = await this.sendRequest<{ volume: any }>('inspect_volume', { volumeId }, 20000);
    return res.volume;
  }

  public async removeVolume(volumeId: string, force = false): Promise<{ volumeId: string; removed: boolean }> {
    return this.sendRequest<{ volumeId: string; removed: boolean }>('remove_volume', { volumeId, force }, 30000);
  }

  // Image Operations
  public async listImages(): Promise<{ images: ImageItem[]; usage?: ImageUsage }> {
    return this.coalesceRead('list_images', async () => {
      const res = await this.sendRequest<{ images: ImageItem[]; usage?: ImageUsage }>('list_images', {}, 20000);
      return res || { images: [] };
    });
  }

  public async inspectImage(name: string): Promise<ImageDetail> {
    const res = await this.sendRequest<{ image: ImageDetail }>('inspect_image', { name }, 20000);
    return res.image;
  }

  public async removeImage(name: string): Promise<{ name: string; removed: boolean }> {
    return this.sendRequest<{ name: string; removed: boolean }>('remove_image', { name }, 30000);
  }

  public async createImageAlias(args: CreateImageAliasArgs): Promise<{ name: string; alias: string; digest: string }> {
    return this.sendRequest('create_image_alias', args, 30000);
  }

  public async deleteImageAlias(args: DeleteImageAliasArgs): Promise<{ name: string; alias: string; deleted: boolean }> {
    return this.sendRequest('delete_image_alias', args, 30000);
  }

  public async createRegistryLogin(args: RegistryLoginArgs): Promise<{ success: boolean; registryHost: string }> {
    return this.sendRequest('create_registry_login', args, 30000);
  }

  // Checkpoint Operations
  public async listCheckpoints(): Promise<CheckpointItem[]> {
    return this.coalesceRead('list_checkpoints', async () => {
      const res = await this.sendRequest<{ checkpoints: CheckpointItem[] }>('list_checkpoints', {}, 20000);
      return res.checkpoints || [];
    });
  }

  public async createCheckpoint(args: CreateCheckpointArgs): Promise<CheckpointItem> {
    return this.sendRequest<CheckpointItem>('create_checkpoint', args, 60000);
  }

  public async inspectCheckpoint(checkpointKey: string): Promise<any> {
    const res = await this.sendRequest<{ checkpoint: any }>('inspect_checkpoint', { checkpointKey }, 20000);
    return res.checkpoint;
  }

  public async removeCheckpoint(
    checkpointKey: string,
    force = false
  ): Promise<{ checkpointKey: string; removed: boolean }> {
    return this.sendRequest<{ checkpointKey: string; removed: boolean }>(
      'remove_checkpoint',
      { checkpointKey, force },
      30000
    );
  }

  // Secret Injection Verification
  public async verifySecretInjection(
    args: VerifySecretInjectionArgs = {}
  ): Promise<VerifySecretInjectionResult> {
    return this.sendRequest<VerifySecretInjectionResult>('verify_secret_injection', args, 120000);
  }

  // Domain Operations
  public async listDomainsWithAllowance(): Promise<DomainListResult> {
    return this.coalesceRead('list_domains', async () => {
      const res = await this.sendRequest<DomainListResult>('list_domains', {}, 20000);
      return {
        domains: res.domains || [],
        allowance: res.allowance
      };
    });
  }

  public async listDomains(): Promise<DomainItem[]> {
    const res = await this.listDomainsWithAllowance();
    return res.domains || [];
  }

  public async createDomain(args: CreateDomainArgs): Promise<DomainItem> {
    return this.sendRequest<DomainItem>('create_domain', args, 30000);
  }

  public async bindDomain(args: BindDomainArgs): Promise<DomainItem> {
    return this.sendRequest<DomainItem>('bind_domain', args, 30000);
  }

  public async unbindDomain(domainKey: string): Promise<{ domainKey: string; unbound: boolean }> {
    return this.sendRequest<{ domainKey: string; unbound: boolean }>('unbind_domain', { domainKey }, 30000);
  }

  public async inspectDomain(domainKey: string): Promise<any> {
    const res = await this.sendRequest<{ domain: any }>('inspect_domain', { domainKey }, 20000);
    return res.domain;
  }

  public async verifyDomain(domainKey: string): Promise<DomainItem> {
    return this.sendRequest<DomainItem>('verify_domain', { domainKey }, 30000);
  }

  public async updateDomain(args: UpdateDomainArgs): Promise<DomainItem> {
    return this.sendRequest<DomainItem>('update_domain', args, 30000);
  }

  public async removeDomain(domainKey: string): Promise<{ domainKey: string; removed: boolean }> {
    return this.sendRequest<{ domainKey: string; removed: boolean }>('remove_domain', { domainKey }, 30000);
  }

  public restartBridge() {
    this.spawnGeneration++;
    this.startPromise = null;
    this.inFlightReads.clear();
    this.closeReadlines();
    if (this.process) {
      try {
        this.process.kill();
      } catch {
        // Ignore
      }
      this.process = null;
    }
    this.rejectAllPending(new Error('Bridge restarted'));
  }

  public dispose() {
    this.isDisposed = true;
    this.restartBridge();
    this.rejectAllPending(new Error('Bridge disposed'));
  }
}

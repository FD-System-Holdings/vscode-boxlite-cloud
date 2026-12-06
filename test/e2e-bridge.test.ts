import * as assert from 'assert';
import * as http from 'http';
import * as path from 'path';
import * as vscode from 'vscode';
import { BoxLiteBridgeClient } from '../src/bridge/client';
import { CredentialsManager } from '../src/auth/credentials';
import { PythonEnvManager } from '../src/bridge/env';

describe('End-to-End Bridge Subprocess & Bundle Activation', function () {
  this.timeout(15000);

  it('communicates with real bridge.py over stdio JSON-lines against a local REST server', async () => {
    const requests: Array<{ method: string; url: string; auth?: string }> = [];
    const server = http.createServer((req, res) => {
      requests.push({
        method: req.method || '',
        url: req.url || '',
        auth: req.headers.authorization
      });

      const sendJson = (code: number, body: unknown) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      if (req.method === 'GET' && req.url === '/v1/boxes') {
        return sendJson(200, {
          boxes: [{ id: 'box-e2e-1', name: 'e2e-box', status: 'running', image: 'python' }]
        });
      }
      if (req.method === 'POST' && req.url === '/v1/boxes') {
        return sendJson(200, { box_id: 'box-e2e-2', name: 'created-box', status: 'configured' });
      }
      if (req.method === 'POST' && req.url === '/v1/boxes/box-e2e-2/start') {
        return sendJson(200, { box_id: 'box-e2e-2', status: 'running' });
      }
      if (req.method === 'GET' && req.url === '/v1/boxes/box-e2e-2') {
        return sendJson(200, { id: 'box-e2e-2', name: 'created-box', status: 'running', image: 'python' });
      }
      if (req.method === 'DELETE' && req.url?.startsWith('/v1/boxes/box-e2e-2')) {
        return sendJson(200, { removed: true });
      }
      if (req.method === 'GET' && req.url === '/v1/volumes') {
        return sendJson(200, { volumes: [{ id: 'vol-1', name: 'data', state: 'ready' }] });
      }
      if (req.method === 'GET' && req.url === '/v1/images') {
        return sendJson(200, { images: [{ name: 'docker.io/library/alpine', digest: 'sha256:' + 'a'.repeat(64) }] });
      }
      if (req.method === 'GET' && req.url === '/v1/images/usage') {
        return sendJson(200, { count: 1, limit: 20, known_bytes: 1024 });
      }
      if (req.method === 'GET' && req.url === '/v1/checkpoints') {
        return sendJson(200, { checkpoints: [{ id: 'chk-1', name: 'snap-1', sourceBoxId: 'box-e2e-1', state: 'ready' }] });
      }
      if (req.method === 'GET' && req.url === '/v1/domains') {
        return sendJson(200, {
          domains: [{ id: 'dom-1', domain: 'e2e.boxliteapp.com', status: 'unbound', kind: 'platform' }],
          limit: 3,
          used: 1,
          remaining: 2
        });
      }
      return sendJson(404, { message: 'Not found' });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const restUrl = `http://127.0.0.1:${addr.port}`;

    const repoRoot = path.resolve(__dirname, '..', '..');
    const fakeContext = {
      extensionPath: repoRoot,
      globalStorageUri: { fsPath: path.join(repoRoot, '.cache', 'e2e-test-storage') },
      subscriptions: [],
      secrets: {
        get: async () => undefined,
        store: async () => {},
        delete: async () => {}
      }
    } as unknown as vscode.ExtensionContext;

    const fakeCreds = {
      getApiKey: async () => 'bl_e2e_test_key_1234',
      getRestUrl: () => restUrl
    } as unknown as CredentialsManager;

    const outputLines: string[] = [];
    const fakeOutput = {
      append: () => {},
      appendLine: (line: string) => outputLines.push(line),
      replace: () => {},
      clear: () => {},
      show: () => {},
      hide: () => {},
      dispose: () => {}
    } as unknown as vscode.OutputChannel;

    const envManager = new PythonEnvManager(fakeContext, fakeOutput);
    const bridge = new BoxLiteBridgeClient(fakeContext, fakeCreds, envManager, fakeOutput);

    try {
      const boxes = await bridge.listBoxes();
      assert.strictEqual(boxes.length, 1);
      assert.strictEqual(boxes[0].id, 'box-e2e-1');

      const created = await bridge.createBox({ name: 'created-box', image: 'python' });
      assert.strictEqual(created.boxId, 'box-e2e-2');

      const volumes = await bridge.listVolumes();
      assert.strictEqual(volumes.length, 1);
      assert.strictEqual(volumes[0].id, 'vol-1');

      const images = await bridge.listImages();
      assert.strictEqual(images.images.length, 1);
      assert.strictEqual(images.usage?.count, 1);

      const checkpoints = await bridge.listCheckpoints();
      assert.strictEqual(checkpoints.length, 1);

      const domains = await bridge.listDomainsWithAllowance();
      assert.strictEqual(domains.domains.length, 1);
      assert.strictEqual(domains.allowance?.remaining, 2);

      const removed = await bridge.removeBox('box-e2e-2');
      assert.strictEqual(removed.removed, true);

      assert.ok(requests.every((r) => r.auth === 'Bearer bl_e2e_test_key_1234'));
    } finally {
      bridge.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('activates and deactivates the bundled dist/extension.js without errors', async () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const bundlePath = path.join(repoRoot, 'dist', 'extension.js');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const bundle = require(bundlePath);

    const createdTreeViews: string[] = [];
    const registeredCommands: string[] = [];
    const subscriptions: vscode.Disposable[] = [];

    const origCreateTreeView = (vscode.window as any).createTreeView;
    const origCreateStatusBarItem = (vscode.window as any).createStatusBarItem;
    const origStatusBarAlignment = (vscode as any).StatusBarAlignment;
    const origOnDidChangeConfig = (vscode.workspace as any).onDidChangeConfiguration;
    const origRegisterCommand = vscode.commands.registerCommand;

    (vscode as any).StatusBarAlignment = { Left: 1, Right: 2 };
    (vscode.window as any).createTreeView = (viewId: string) => {
      createdTreeViews.push(viewId);
      return { dispose: () => {} };
    };
    (vscode.window as any).createStatusBarItem = () => ({
      show: () => {},
      hide: () => {},
      dispose: () => {}
    });
    (vscode.workspace as any).onDidChangeConfiguration = () => ({ dispose: () => {} });
    (vscode.commands as any).registerCommand = (id: string, cb: (...args: any[]) => any) => {
      registeredCommands.push(id);
      return origRegisterCommand(id, cb);
    };

    const fakeContext = {
      extensionPath: repoRoot,
      globalStorageUri: { fsPath: path.join(repoRoot, '.cache', 'e2e-bundle-storage') },
      subscriptions,
      globalState: {
        get: () => undefined,
        update: async () => {}
      },
      secrets: {
        get: async () => undefined,
        store: async () => {},
        delete: async () => {}
      }
    } as unknown as vscode.ExtensionContext;

    try {
      await bundle.activate(fakeContext);
      assert.deepStrictEqual(createdTreeViews, [
        'boxlite.accountView',
        'boxlite.boxesView',
        'boxlite.domainsView',
        'boxlite.secretsView',
        'boxlite.imagesView',
        'boxlite.volumesView',
        'boxlite.checkpointsView'
      ]);
      assert.ok(registeredCommands.includes('boxlite.deploy'));
      assert.ok(registeredCommands.includes('boxlite.sshConnect'));
      assert.ok(registeredCommands.includes('boxlite.rotateSecret'));
      bundle.deactivate();
    } finally {
      (vscode as any).StatusBarAlignment = origStatusBarAlignment;
      (vscode.window as any).createTreeView = origCreateTreeView;
      (vscode.window as any).createStatusBarItem = origCreateStatusBarItem;
      (vscode.workspace as any).onDidChangeConfiguration = origOnDidChangeConfig;
      (vscode.commands as any).registerCommand = origRegisterCommand;
      for (const d of subscriptions) {
        d.dispose();
      }
    }
  });
});

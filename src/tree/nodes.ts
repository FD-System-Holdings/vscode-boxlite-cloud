import * as vscode from 'vscode';
import {
  BoxListItem,
  TunnelInfo,
  VolumeItem,
  ImageItem,
  ImageUsage,
  CheckpointItem,
  SecretConfigSpec,
  DomainItem,
  DomainAllowance
} from '../bridge/protocol';

export abstract class BoxLiteTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None
  ) {
    super(label, collapsibleState);
  }
}

export class AccountTreeItem extends BoxLiteTreeItem {
  constructor(
    public readonly restUrl: string,
    public readonly apiKey?: string,
    public readonly activeKeyName?: string
  ) {
    super(
      apiKey ? 'BoxLite Cloud Account' : 'BoxLite Cloud (Not Signed In)',
      apiKey ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
    );

    const displayName = activeKeyName || (apiKey ? 'Connected' : 'Click to Sign In');
    this.description = apiKey
      ? `${displayName} · ${restUrl.replace(/^https?:\/\//, '')}`
      : 'Click to Sign In';
    this.iconPath = new vscode.ThemeIcon(apiKey ? 'account' : 'sign-in');
    // shortcut: account context menu targets signed-in accounts; add signed-out actions if offline configuration is needed
    this.contextValue = apiKey ? 'account-signed-in' : 'account-signed-out';

    if (!apiKey) {
      this.command = {
        command: 'boxlite.setApiKey',
        title: 'Sign In / Set API Key'
      };
    }
  }
}

export class ApiKeyTreeItem extends BoxLiteTreeItem {
  constructor(
    public readonly keyId: string,
    public readonly keyName: string,
    public readonly isActive: boolean,
    public readonly isEnv?: boolean
  ) {
    super(keyName, vscode.TreeItemCollapsibleState.None);

    this.description = isActive ? 'Active' : '';
    this.iconPath = new vscode.ThemeIcon(isActive ? 'check' : 'key');
    this.contextValue = isEnv ? 'apikey-env' : (isActive ? 'apikey-active' : 'apikey');
    this.tooltip = `API Key: ${keyName}${isActive ? ' (Active)' : ''}${isEnv ? ' (From environment)' : ''}\nClick to switch active API key.`;

    this.command = {
      command: 'boxlite.selectApiKey',
      title: 'Select API Key',
      arguments: [keyId]
    };
  }
}

export class LinkApiKeyActionTreeItem extends BoxLiteTreeItem {
  constructor() {
    super('Link new API key...', vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('add');
    this.contextValue = 'account-link-key';
    this.command = {
      command: 'boxlite.setApiKey',
      title: 'Link API Key'
    };
  }
}

const BOX_RUNNING_STATUSES = new Set(['running', 'ready', 'active']);
const BOX_STOPPED_STATUSES = new Set([
  'stopped',
  'terminated',
  'exited',
  'configured',
  'paused',
  'inactive',
  'shutdown'
]);

export function isBoxRunningStatus(status?: string): boolean {
  return BOX_RUNNING_STATUSES.has((status || '').toLowerCase().trim());
}

export function isBoxStoppedStatus(status?: string): boolean {
  return BOX_STOPPED_STATUSES.has((status || '').toLowerCase().trim());
}

export class BoxTreeItem extends BoxLiteTreeItem {
  public readonly box: BoxListItem;
  public readonly tunnels: TunnelInfo[] = [];

  constructor(box: BoxListItem, sshReady = false) {
    super(box.name || `box-${box.id.substring(0, 8)}`, vscode.TreeItemCollapsibleState.Collapsed);
    this.box = box;
    this.tunnels = box.tunnels || [];

    const status = (box.status || '').toLowerCase().trim() || 'unknown';
    const isRunning = isBoxRunningStatus(status);
    const isStopped = isBoxStoppedStatus(status);
    const canStop = isRunning;
    const canStart = isStopped && !isRunning;

    this.description = `${status} · ${box.id.substring(0, 8)}`;
    this.tooltip = `Box ID: ${box.id}\nName: ${box.name}\nStatus: ${status}\nImage: ${box.image || 'python'}`;

    if (isRunning) {
      this.iconPath = new vscode.ThemeIcon('play-circle', new vscode.ThemeColor('testing.iconPassed'));
    } else if (isStopped) {
      this.iconPath = new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('testing.iconQueued'));
    } else {
      this.iconPath = new vscode.ThemeIcon('sync~spin');
    }

    // Context value controls context menu and inline actions
    const hasTunnels = this.tunnels.length > 0;
    const hasToken = this.tunnels.some((t) => !!t.token);
    this.contextValue = `box-${status}${canStop ? '-canStop' : ''}${canStart ? '-canStart' : ''}${isRunning ? '-isRunning' : ''}${isStopped ? '-isStopped' : ''}${hasTunnels ? '-canOpenUrl' : ''}${hasToken ? '-hasToken' : ''}${sshReady ? '-sshReady' : ''}`;
  }
}

export class BoxChildTreeItem extends BoxLiteTreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: string,
    command?: vscode.Command,
    collapsible: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    contextValue?: string,
    public readonly boxId?: string
  ) {
    super(label, collapsible);
    this.description = description;
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    this.command = command;
    this.contextValue = contextValue;
  }
}

export class VolumeTreeItem extends BoxLiteTreeItem {
  public readonly volume: VolumeItem;

  constructor(volume: VolumeItem) {
    super(volume.name || `vol-${volume.id.substring(0, 8)}`, vscode.TreeItemCollapsibleState.Collapsed);
    this.volume = volume;

    const state = (volume.state || 'ready').toLowerCase().trim();
    const isReady = state === 'ready';
    const isDeleting = state === 'deleting' || state === 'pending_delete' || state === 'deleted';
    const isError = state === 'error';
    const isCreating = state === 'creating' || state === 'pending_create';

    const shortId = volume.id.length > 8 ? volume.id.substring(0, 8) : volume.id;
    this.description = `${state} · ${shortId}`;
    this.tooltip = `Volume ID: ${volume.id}\nName: ${volume.name}\nState: ${state}\nCreated: ${volume.createdAt || 'N/A'}`;

    if (isReady) {
      this.iconPath = new vscode.ThemeIcon('database', new vscode.ThemeColor('symbolIcon.fieldForeground'));
    } else if (isCreating) {
      this.iconPath = new vscode.ThemeIcon('sync~spin');
    } else if (isDeleting) {
      this.iconPath = new vscode.ThemeIcon('trash');
    } else if (isError) {
      this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    } else {
      this.iconPath = new vscode.ThemeIcon('database');
    }

    this.contextValue = `volume-item volume-${state}${isReady ? '-ready' : ''}${isDeleting ? '-deleting' : ''}${isError ? '-error' : ''}`;
  }
}

export class VolumeChildTreeItem extends BoxLiteTreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: string,
    command?: vscode.Command,
    collapsible: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    contextValue?: string,
    public readonly volumeId?: string,
    tooltip?: string
  ) {
    super(label, collapsible);
    this.description = description;
    this.tooltip = tooltip || description;
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    this.command = command;
    this.contextValue = contextValue;
  }
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(1).replace(/\.0$/, '')} ${units[idx]}`;
}

export class ImageUsageTreeItem extends BoxLiteTreeItem {
  constructor(public readonly usage: ImageUsage) {
    const bytesFormatted = formatBytes(usage.knownBytes);
    super(`${usage.count} of ${usage.limit} images · ${bytesFormatted}`, vscode.TreeItemCollapsibleState.None);
    this.description = usage.count >= usage.limit ? 'Limit reached' : (usage.count >= usage.limit - 2 ? 'Near limit' : undefined);
    this.iconPath = new vscode.ThemeIcon(
      usage.count >= usage.limit ? 'warning' : 'layers',
      usage.count >= usage.limit ? new vscode.ThemeColor('testing.iconFailed') : undefined
    );
    this.tooltip = `BoxLite Cloud Organization Catalog Usage:\n${usage.count} of ${usage.limit} custom images recorded (${bytesFormatted}). Limit: ${usage.limit} per organization.\n\nBuilt-in images (base, python, node, sandbaseai-hermes) are free and do not count against this limit (agent.md & docs.boxlite.ai/cloud/image-catalog).`;
    this.contextValue = 'image-usage-item';
  }
}

export class ImageGroupTreeItem extends BoxLiteTreeItem {
  constructor(
    label: string,
    description?: string,
    icon: string = 'package',
    collapsible: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.Expanded
  ) {
    super(label, collapsible);
    this.description = description;
    this.iconPath = new vscode.ThemeIcon(icon);
    this.contextValue = 'image-group-item';
  }
}

export class ImageTreeItem extends BoxLiteTreeItem {
  public readonly image: ImageItem;

  constructor(image: ImageItem) {
    super(image.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.image = image;

    const isBuiltin = !!image.builtin;
    const isDefault = !!image.isDefault;
    const isRecorded = image.recorded !== false;
    const boxCount = image.boxCount || (image.boxes ? image.boxes.length : 0);

    const parts: string[] = [];
    if (isDefault) {
      parts.push('★ default');
    }
    if (isBuiltin) {
      parts.push('free');
    } else if (!isRecorded) {
      parts.push('saved (not booted)');
    }

    if (boxCount > 0) {
      parts.push(`${boxCount} ${boxCount === 1 ? 'box' : 'boxes'}`);
    } else if (!isDefault && isRecorded) {
      parts.push('unused');
    }

    if (image.sizeBytes && image.sizeBytes > 0) {
      parts.push(formatBytes(image.sizeBytes));
    }

    this.description = parts.join(' · ');

    let tooltip = `Image: ${image.name}\nType: ${isBuiltin ? 'BoxLite Built-in (free · not counted)' : 'Catalog / Custom'}`;
    if (isDefault) {
      tooltip += '\nStatus: Default creation image (boxlite.defaultImage)';
    }
    if (boxCount > 0) {
      tooltip += `\nIn use by: ${boxCount} active box(es)`;
    }
    if (image.digest) {
      tooltip += `\nDigest: ${image.digest}`;
    }
    if (image.lastUsedAt) {
      tooltip += `\nLast used: ${image.lastUsedAt}`;
    }
    if (image.sizeBytes) {
      tooltip += `\nSize: ${formatBytes(image.sizeBytes)}`;
    }
    this.tooltip = tooltip;

    if (isDefault) {
      this.iconPath = new vscode.ThemeIcon('star-full', new vscode.ThemeColor('symbolIcon.fieldForeground'));
    } else if (isBuiltin) {
      this.iconPath = new vscode.ThemeIcon('symbol-package', new vscode.ThemeColor('symbolIcon.colorForeground'));
    } else if (!isRecorded) {
      this.iconPath = new vscode.ThemeIcon('cloud-download');
    } else {
      this.iconPath = new vscode.ThemeIcon('package');
    }

    this.contextValue = `image-item ${isBuiltin ? 'image-builtin' : 'image-custom'}${isDefault ? ' image-default' : ''}${isRecorded ? ' image-recorded' : ' image-unrecorded'}${boxCount > 0 ? ' image-in-use' : ''}`;
  }
}

export class ImageChildTreeItem extends BoxLiteTreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: string,
    command?: vscode.Command,
    collapsible: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    contextValue?: string,
    public readonly imageName?: string,
    tooltip?: string
  ) {
    super(label, collapsible);
    this.description = description;
    this.tooltip = tooltip || description;
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    this.command = command;
    this.contextValue = contextValue;
  }
}

export class CheckpointTreeItem extends BoxLiteTreeItem {
  public readonly checkpoint: CheckpointItem;

  constructor(checkpoint: CheckpointItem) {
    const shortId = checkpoint.id.length > 8 ? checkpoint.id.substring(0, 8) : checkpoint.id;
    super(checkpoint.name || `chk-${shortId}`, vscode.TreeItemCollapsibleState.Collapsed);
    this.checkpoint = checkpoint;

    const state = (checkpoint.state || 'ready').toLowerCase().trim();
    const isReady = state === 'ready';
    const isCreating = state === 'creating' || state === 'pending_create';
    const isDeleting = state === 'deleting' || state === 'pending_delete';
    const isFailed = state === 'failed' || state === 'error';

    const sizeSuffix = checkpoint.sizeBytes && checkpoint.sizeBytes > 0 ? ` · ${formatBytes(checkpoint.sizeBytes)}` : '';
    this.description = `${state} · ${shortId}${sizeSuffix}`;

    let tooltip = `Checkpoint ID: ${checkpoint.id}\nName: ${checkpoint.name || `chk-${shortId}`}\nState: ${state}\nSource Box: ${checkpoint.sourceBoxId || 'N/A'}`;
    if (checkpoint.sizeBytes && checkpoint.sizeBytes > 0) {
      tooltip += `\nSize: ${formatBytes(checkpoint.sizeBytes)}`;
    }
    if (checkpoint.createdAt) {
      tooltip += `\nCreated: ${checkpoint.createdAt}`;
    }
    if (checkpoint.errorReason) {
      tooltip += `\nError: ${checkpoint.errorReason}`;
    }
    this.tooltip = tooltip;

    if (isReady) {
      this.iconPath = new vscode.ThemeIcon('archive', new vscode.ThemeColor('symbolIcon.fieldForeground'));
    } else if (isCreating) {
      this.iconPath = new vscode.ThemeIcon('sync~spin');
    } else if (isDeleting) {
      this.iconPath = new vscode.ThemeIcon('trash');
    } else if (isFailed) {
      this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    } else {
      this.iconPath = new vscode.ThemeIcon('archive');
    }

    this.contextValue = `checkpoint-item checkpoint-${state}${isReady ? '-ready' : ''}${isCreating ? '-creating' : ''}${isDeleting ? '-deleting' : ''}${isFailed ? '-failed' : ''}`;
  }
}

export class CheckpointChildTreeItem extends BoxLiteTreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: string,
    command?: vscode.Command,
    collapsible: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    contextValue?: string,
    public readonly checkpointKey?: string,
    tooltip?: string
  ) {
    super(label, collapsible);
    this.description = description;
    this.tooltip = tooltip || description;
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    this.command = command;
    this.contextValue = contextValue;
  }
}

export interface SecretTreeItemData extends SecretConfigSpec {
  hasValue?: boolean;
  usedByBoxes?: string[];
  source?: 'workstation' | 'project' | 'box' | 'merged';
}

export class SecretTreeItem extends BoxLiteTreeItem {
  public readonly secret: SecretTreeItemData;

  constructor(secret: SecretTreeItemData) {
    super(secret.name, vscode.TreeItemCollapsibleState.Collapsed);
    this.secret = secret;

    const placeholder = `<BOXLITE_SECRET:${secret.name}>`;
    const hostsStr = (secret.hosts || []).join(', ') || 'no hosts';
    const hasValue = secret.hasValue !== false;
    this.description = `${placeholder} · ${hostsStr}${hasValue ? '' : ' · (value not set)'}`;

    this.iconPath = new vscode.ThemeIcon(
      hasValue ? 'shield' : 'warning',
      hasValue
        ? new vscode.ThemeColor('symbolIcon.fieldForeground')
        : new vscode.ThemeColor('testing.iconQueued')
    );

    const headerMappings = Object.entries(secret.headers || {})
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');

    let tooltip = `Secret: ${secret.name}\nPlaceholder (inside box): ${placeholder}\nAllowed Hosts: ${hostsStr}\nHeader Template: ${headerMappings || 'Authorization: Bearer {value}'}`;
    if (secret.envVar) {
      tooltip += `\nGuest Env Variable: ${secret.envVar}=${placeholder}`;
    }
    if (secret.usedByBoxes && secret.usedByBoxes.length > 0) {
      tooltip += `\nAttached to Boxes: ${secret.usedByBoxes.join(', ')}`;
    }
    tooltip += '\nStatus: ' + (hasValue ? 'Credential stored securely in VS Code SecretStorage' : 'Missing local credential value (set before deploying)');
    tooltip += '\n\nSecurity boundary: Real value is supplied only via BoxOptions.secrets; outbound proxy injects it only on matching hosts with an existing target header.';
    this.tooltip = tooltip;

    this.contextValue = `secret-item ${hasValue ? 'secret-ready' : 'secret-missing-value'}`;
  }
}

export class SecretChildTreeItem extends BoxLiteTreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: string,
    command?: vscode.Command,
    collapsible: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    contextValue?: string,
    public readonly secretName?: string,
    tooltip?: string
  ) {
    super(label, collapsible);
    this.description = description;
    this.tooltip = tooltip || description;
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    this.command = command;
    this.contextValue = contextValue;
  }
}

export class DomainAllowanceTreeItem extends BoxLiteTreeItem {
  constructor(public readonly allowance: DomainAllowance) {
    const label = `${allowance.used} of ${allowance.limit} platform ${allowance.limit === 1 ? 'domain' : 'domains'}`;
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = allowance.remaining <= 0 ? 'Limit reached' : `${allowance.remaining} remaining`;
    this.iconPath = new vscode.ThemeIcon(
      allowance.remaining <= 0 ? 'warning' : 'globe',
      allowance.remaining <= 0 ? new vscode.ThemeColor('charts.yellow') : undefined
    );
    const suffixNote = allowance.domainSuffix ? `\nPlatform Suffix: *.${allowance.domainSuffix}` : '';
    this.tooltip =
      `BoxLite Cloud Platform Domain Allowance:\n${allowance.used} of ${allowance.limit} platform domains reserved (${allowance.remaining} remaining).` +
      `${suffixNote}\nMinimum subdomain length: ${allowance.minLength} characters.\n\nNote: Unbinding a domain keeps the hostname reserved and does not free a quota slot.`;
    this.contextValue = 'domain-allowance-item';
  }
}

export class DomainTreeItem extends BoxLiteTreeItem {
  public readonly domain: DomainItem;

  constructor(domain: DomainItem) {
    const label = domain.domain || domain.id;
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.domain = domain;

    const hasTarget = Boolean(domain.boxId || domain.appId);
    const rawStatus = (domain.status || '').toLowerCase().trim();
    const status = rawStatus || (hasTarget ? 'active' : 'unbound');
    const targetLabel = domain.boxName || domain.boxId || domain.appId;
    const portSuffix = domain.port ? `:${domain.port}` : '';
    const isCustom = domain.kind === 'custom';
    const targetDesc = targetLabel
      ? `→ ${targetLabel}${portSuffix}`
      : status === 'unbound'
        ? isCustom
          ? 'custom'
          : 'reserved'
        : 'unattached';

    this.description = `${status} · ${targetDesc}`;

    if (status === 'active' || status === 'verified' || status === 'ready') {
      this.iconPath = new vscode.ThemeIcon('globe', new vscode.ThemeColor('charts.green'));
    } else if (status === 'unbound') {
      this.iconPath = new vscode.ThemeIcon('globe');
    } else if (status === 'pending' || status === 'verifying' || status === 'provisioning') {
      this.iconPath = new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('charts.yellow'));
    } else if (status === 'deleting') {
      this.iconPath = new vscode.ThemeIcon('trash', new vscode.ThemeColor('charts.red'));
    } else if (status === 'failed' || status === 'error') {
      this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red'));
    } else {
      this.iconPath = new vscode.ThemeIcon('globe');
    }

    const lines = [
      `Domain: ${label}`,
      `Status: ${status}`,
      `Target: ${targetLabel ? `${targetLabel}${portSuffix}` : 'Not bound to a Box'}`
    ];
    if (domain.kind) {
      lines.push(`Kind: ${isCustom ? 'Custom domain' : 'Platform (*.boxliteapp.com)'}`);
    }
    if (domain.url) {
      lines.push(`URL: ${domain.url}`);
    }
    if (domain.tlsStatus) {
      lines.push(`TLS: ${domain.tlsStatus}`);
    }
    if (domain.cnameTarget) {
      lines.push(`CNAME Target: ${domain.cnameTarget}`);
    }
    if (domain.verificationRecordName && domain.verificationRecordValue) {
      lines.push(`DNS ${domain.verificationMethod || 'TXT'}: ${domain.verificationRecordName} = ${domain.verificationRecordValue}`);
    }
    if (domain.errorReason) {
      lines.push(`Error: ${domain.errorReason}`);
    }
    this.tooltip = lines.join('\n');

    this.contextValue = `domain-${status}`;
  }
}

export class DomainChildTreeItem extends BoxLiteTreeItem {
  constructor(
    label: string,
    description?: string,
    icon?: string,
    command?: vscode.Command,
    collapsible: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None,
    contextValue?: string,
    public readonly domainKey?: string,
    tooltip?: string
  ) {
    super(label, collapsible);
    this.description = description;
    this.tooltip = tooltip || description;
    if (icon) {
      this.iconPath = new vscode.ThemeIcon(icon);
    }
    this.command = command;
    this.contextValue = contextValue;
  }
}

export interface ErrorTreeItemOptions<T extends BoxLiteTreeItem> {
  label: string;
  rawMessage: string;
  retryCommand: string;
  contextPrefix: string;
  forbiddenDescription: string;
  forbiddenTooltip: string;
  unauthorizedTooltip?: string;
  unavailableDescription?: string;
  unavailableTooltip?: string;
  createItem: (
    label: string,
    description: string,
    icon: string,
    command: vscode.Command,
    collapsible: vscode.TreeItemCollapsibleState,
    contextValue: string,
    key: undefined,
    tooltip: string
  ) => T;
}

export function createErrorTreeItem<T extends BoxLiteTreeItem>(opts: ErrorTreeItemOptions<T>): T {
  const rawMsg = opts.rawMessage || '';
  const lower = rawMsg.toLowerCase();
  const is401 = rawMsg.includes('401') || lower.includes('unauthorized');
  const is403 = rawMsg.includes('403') || lower.includes('forbidden');
  const isUnavailable =
    Boolean(opts.unavailableDescription) &&
    (rawMsg.includes('404') || rawMsg.includes('501') || lower.includes('not found') || lower.includes('not implemented'));

  let desc: string;
  let tooltip = rawMsg;
  let command: vscode.Command = { command: opts.retryCommand, title: 'Retry' };
  let icon = 'warning';
  let contextValue = `${opts.contextPrefix}-error`;

  if (is403) {
    desc = opts.forbiddenDescription;
    tooltip = opts.forbiddenTooltip;
    icon = 'lock';
    contextValue = `${opts.contextPrefix}-forbidden`;
  } else if (is401) {
    desc = '401 Unauthorized · Invalid credentials';
    tooltip =
      opts.unauthorizedTooltip ||
      'BoxLite Cloud API Error (401): Unauthorized.\n\nCheck credentials. Configure your BOXLITE_API_KEY via "BoxLite: Sign In / Set API Key".';
    command = { command: 'boxlite.setApiKey', title: 'Sign In / Set API Key' };
    icon = 'key';
  } else if (isUnavailable && opts.unavailableDescription) {
    desc = opts.unavailableDescription;
    tooltip = opts.unavailableTooltip || rawMsg;
    icon = 'info';
    contextValue = `${opts.contextPrefix}-unavailable`;
  } else {
    const firstLine = rawMsg.split('\n')[0];
    desc = firstLine.length > 60 ? firstLine.slice(0, 57) + '...' : firstLine;
  }

  return opts.createItem(
    opts.label,
    desc,
    icon,
    command,
    vscode.TreeItemCollapsibleState.None,
    contextValue,
    undefined,
    tooltip
  );
}

/** Shared TreeDataProvider lifecycle (startup readiness gate, auto-refresh timer, disposal). */
export abstract class BaseBoxLiteTreeDataProvider
  implements vscode.TreeDataProvider<BoxLiteTreeItem>, vscode.Disposable
{
  private _onDidChangeTreeData = new vscode.EventEmitter<BoxLiteTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  protected startupReady = true;
  private refreshTimer?: NodeJS.Timeout;
  protected disposed = false;

  public setStartupReady(ready: boolean): void {
    this.startupReady = ready;
  }

  protected clearRefreshTimer(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
  }

  protected scheduleAutoRefresh(delayMs: number): void {
    if (this.disposed) {
      return;
    }
    this.clearRefreshTimer();
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      this.refresh();
    }, delayMs);
  }

  public refresh(): void {
    this.clearRefreshTimer();
    if (!this.disposed) {
      this._onDidChangeTreeData.fire();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearRefreshTimer();
    this._onDidChangeTreeData.dispose();
  }

  public getTreeItem(element: BoxLiteTreeItem): vscode.TreeItem {
    return element;
  }

  public abstract getChildren(element?: BoxLiteTreeItem): Promise<BoxLiteTreeItem[]>;
}

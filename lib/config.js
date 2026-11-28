/**
 * Configuration and credential resolution for the WeCom bridge.
 *
 * No schema service is imported here: the bundle validates its own config so it
 * stays installable on any DSH profile. Invalid values fall back to defaults and
 * produce warnings instead of failing activation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  bot: {
    botId: '',
    secret: '',
    wsUrl: '',
    maxReconnectAttempts: -1,
    heartbeatInterval: 30000,
  },
  credentialsFile: '',
  inbound: {
    enabled: true,
    workspace: '',
    inboxDir: 'wecom-inbox',
    scope: 'per-chat',
    agentPreset: 'cordis',
    permissionPreset: 'workspace-write',
    approval: 'never',
    model: { provider: '', model: '' },
    pendingAckText: '文件已收到，请发送你的问题。',
    mergeWindowMs: 800,
    groupIsolation: true,
    maxFileBytes: 52428800,
    maxTextChars: 100000,
  },
  reply: {
    auto: true,
    ackText: '已收到，正在处理…',
    emptyText: '（处理完成，但模型没有返回文本）',
    errorPrefix: '处理失败：',
    maxBytes: 20000,
    turnTimeoutMs: 600000,
    slowNoticeText: '这个任务比较耗时，我先转到后台继续处理，完成后把结果发给你。',
    progressIntervalMs: 1500,
    progressMaxMessages: 80,
    progressHeartbeat: true,
    progressHeartbeatMs: [60000, 300000, 900000],
    progressPrefix: '🤪 疯狂处理中',
  },
  outbound: {
    defaultChatId: '',
    allowOutsideWorkspace: false,
    maxUploadBytes: 52428800,
    // Deterministic delivery hook: files produced during a WeCom inbound turn
    // are sent back as attachments even when the model never calls
    // wecom_send_file / present.
    autoSendFiles: true,
    autoSendScan: 'inbox',
    autoSendExtensions: [
      'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'rtf',
      'odt', 'ods', 'odp', 'txt', 'md',
      'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg',
      'zip', '7z', 'rar', 'tar', 'gz',
      'mp3', 'm4a', 'wav', 'mp4', 'mov',
    ],
    autoSendMaxFiles: 10,
  },
  notify: {
    enabled: false,
    chatId: '',
    onError: true,
    onCompleted: false,
    scope: 'non-bridge',
    includeSummary: true,
  },
  cards: {
    enabled: true,
    ttlMs: 86400000,
  },
  commands: {
    enabled: true,
    newSession: { keywords: ['新对话', '/new', '新会话'], reply: '已开始新对话，下一条消息会创建新的 DSH 会话。' },
    stop: { keywords: ['停止', '/stop', '停止任务'], reply: '已停止当前任务。' },
    status: { keywords: ['状态', '/status'], reply: '' },
    help: { keywords: ['帮助', '/help'], reply: '' },
  },
  welcomeText: '',
  status: {
    enabled: true,
    recentLimit: 20,
  },
  log: {
    level: 'info',
  },
};

const SCOPES = new Set(['per-chat', 'shared', 'per-message']);
const APPROVALS = new Set(['never', 'ask']);
const NOTIFY_SCOPES = new Set(['non-bridge', 'all']);
const LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const AUTO_SEND_SCANS = new Set(['inbox', 'workspace', 'none']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Deep-merge plain objects; arrays and scalars replace. */
export function deepMerge(base, override) {
  const out = clone(base);
  if (!isPlainObject(override)) return out;
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : clone(value);
  }
  return out;
}

/** DSH home directory, used for state and credentials outside the workspace. */
export function dshHome(env = process.env) {
  if (env && env.DSH_HOME) return env.DSH_HOME;
  if (process.platform === 'win32') {
    return path.join(os.homedir(), 'AppData', 'Roaming', 'dsh-desktop', 'harness');
  }
  return path.join(os.homedir(), '.dsh');
}

/** Mask an opaque identifier for status output and logs. */
export function maskId(value) {
  if (value === undefined || value === null) return '';
  const text = String(value);
  if (text.length === 0) return '';
  if (text.length <= 8) return text.length <= 2 ? '***' : `${text[0]}***${text[text.length - 1]}`;
  return `${text.slice(0, 4)}***${text.slice(-4)}`;
}

function stringOr(value, fallback) {
  return typeof value === 'string' ? value.trim() : fallback;
}

function boolOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function intOr(value, fallback, min, max, warnings, label) {
  if (!Number.isFinite(value)) return fallback;
  const number = Math.trunc(value);
  if (number < min || number > max) {
    warnings.push(`${label} 应在 ${min}..${max} 之间，已回退为 ${fallback}`);
    return fallback;
  }
  return number;
}

/**
 * Normalize progress heartbeat tiers: integers inside 1000..3600000ms,
 * de-duplicated, ascending, at most 10 entries. An empty or fully invalid list
 * falls back to the defaults; heartbeats are turned off with
 * `reply.progressHeartbeat: false` instead.
 */
function progressHeartbeatMsOr(value, warnings) {
  const defaults = [...DEFAULT_CONFIG.reply.progressHeartbeatMs];
  if (!Array.isArray(value)) {
    if (value !== undefined) warnings.push(`reply.progressHeartbeatMs 必须是数组，已回退为 ${defaults.join(',')}`);
    return defaults;
  }
  const normalized = [];
  for (const item of value) {
    if (!Number.isFinite(item)) continue;
    const number = Math.trunc(item);
    if (number < 1000 || number > 3600000) continue;
    if (!normalized.includes(number)) normalized.push(number);
  }
  if (normalized.length === 0) {
    if (value.length > 0) warnings.push('reply.progressHeartbeatMs 需要 1000..3600000 之间的整数，已回退为默认值');
    return defaults;
  }
  if (normalized.length > 10) warnings.push('reply.progressHeartbeatMs 最多 10 个，多余项已忽略');
  return normalized.sort((left, right) => left - right).slice(0, 10);
}

function stringArrayOr(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim());
}

/** Normalize file extensions to lowercase values without leading dots. */
function extensionsOr(value, fallback) {
  const list = Array.isArray(value) ? value : [];
  const normalized = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase().replace(/^\.+/, '').replace(/[^a-z0-9]/g, '');
    if (clean && !normalized.includes(clean)) normalized.push(clean);
    if (normalized.length >= 100) break;
  }
  return normalized.length > 0 ? normalized : [...fallback];
}

function inboxDirOr(value, warnings) {
  const text = stringOr(value, 'wecom-inbox');
  const normalized = text.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.split('/').some((part) => part === '..' || part === '.' || part === '')) {
    warnings.push('inbound.inboxDir 必须是工作区内的相对目录，已回退为 wecom-inbox');
    return 'wecom-inbox';
  }
  return normalized;
}

/**
 * Read one JSON credentials file. The file is the recommended home for the
 * bot secret because it lives outside the workspace and the plugin package.
 */
export function readCredentialsFile(file) {
  if (!file) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isPlainObject(parsed)) return null;
    const botId = stringOr(parsed.botId ?? parsed.bot_id, '');
    const secret = stringOr(parsed.secret, '');
    return botId && secret ? { botId, secret } : null;
  } catch {
    return null;
  }
}

/**
 * Read one local JSON config overlay from $DSH_HOME/wecom/config.json.
 * The overlay is non-secret convenience configuration; loader patch config
 * still wins field by field when both set the same option.
 */
export function readLocalConfigFile(file) {
  if (!file) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Validate and normalize raw loader config, then resolve credentials from
 * config, environment, and the JSON file in that order.
 *
 * @returns {{ config: object, credentials: {botId: string, secret: string},
 *   configured: boolean, credentialSource: string, credentialsFile: string,
 *   warnings: string[] }}
 */
export function normalizeConfig(raw, env = process.env) {
  const warnings = [];
  const config = deepMerge(DEFAULT_CONFIG, isPlainObject(raw) ? raw : {});
  const environment = env ?? {};

  config.bot.botId = stringOr(config.bot.botId, '');
  config.bot.secret = stringOr(config.bot.secret, '');
  config.bot.wsUrl = stringOr(config.bot.wsUrl, '');
  config.bot.maxReconnectAttempts = intOr(config.bot.maxReconnectAttempts, -1, -1, 10000, warnings, 'bot.maxReconnectAttempts');
  config.bot.heartbeatInterval = intOr(config.bot.heartbeatInterval, 30000, 5000, 300000, warnings, 'bot.heartbeatInterval');

  config.credentialsFile = stringOr(config.credentialsFile, '');

  config.inbound.enabled = boolOr(config.inbound.enabled, true);
  config.inbound.workspace = stringOr(config.inbound.workspace, '');
  config.inbound.inboxDir = inboxDirOr(config.inbound.inboxDir, warnings);
  config.inbound.scope = SCOPES.has(config.inbound.scope) ? config.inbound.scope : 'per-chat';
  if (!SCOPES.has(raw?.inbound?.scope) && raw?.inbound?.scope !== undefined) {
    warnings.push(`inbound.scope=${String(raw.inbound.scope)} 无效，已回退为 per-chat`);
  }
  config.inbound.agentPreset = stringOr(config.inbound.agentPreset, 'cordis');
  config.inbound.pendingAckText = stringOr(config.inbound.pendingAckText, '文件已收到，请发送你的问题。');
  config.inbound.permissionPreset = stringOr(config.inbound.permissionPreset, 'workspace-write');
  config.inbound.approval = APPROVALS.has(config.inbound.approval) ? config.inbound.approval : 'never';
  config.inbound.model = isPlainObject(config.inbound.model) ? config.inbound.model : { provider: '', model: '' };
  config.inbound.model.provider = stringOr(config.inbound.model.provider, '');
  config.inbound.model.model = stringOr(config.inbound.model.model, '');
  config.inbound.mergeWindowMs = intOr(config.inbound.mergeWindowMs, 800, 0, 10000, warnings, 'inbound.mergeWindowMs');
  config.inbound.groupIsolation = boolOr(config.inbound.groupIsolation, true);
  config.inbound.maxFileBytes = intOr(config.inbound.maxFileBytes, 52428800, 1, 524288000, warnings, 'inbound.maxFileBytes');
  config.inbound.maxTextChars = intOr(config.inbound.maxTextChars, 100000, 1, 1000000, warnings, 'inbound.maxTextChars');

  config.reply.auto = boolOr(config.reply.auto, true);
  config.reply.ackText = stringOr(config.reply.ackText, '');
  config.reply.emptyText = stringOr(config.reply.emptyText, '（处理完成，但模型没有返回文本）');
  config.reply.errorPrefix = stringOr(config.reply.errorPrefix, '处理失败：');
  config.reply.maxBytes = intOr(config.reply.maxBytes, 20000, 256, 20400, warnings, 'reply.maxBytes');
  config.reply.turnTimeoutMs = intOr(config.reply.turnTimeoutMs, 600000, 1000, 86400000, warnings, 'reply.turnTimeoutMs');
  config.reply.slowNoticeText = stringOr(config.reply.slowNoticeText, '这个任务比较耗时，我先转到后台继续处理，完成后把结果发给你。');
  config.reply.progressIntervalMs = intOr(config.reply.progressIntervalMs, 1500, 0, 60000, warnings, 'reply.progressIntervalMs');
  config.reply.progressMaxMessages = intOr(config.reply.progressMaxMessages, 80, 0, 10000, warnings, 'reply.progressMaxMessages');
  config.reply.progressHeartbeat = boolOr(config.reply.progressHeartbeat, true);
  config.reply.progressHeartbeatMs = progressHeartbeatMsOr(config.reply.progressHeartbeatMs, warnings);
  config.reply.progressPrefix = stringOr(config.reply.progressPrefix, '🤪 疯狂处理中') || '🤪 疯狂处理中';

  config.outbound.defaultChatId = stringOr(config.outbound.defaultChatId, '');
  config.outbound.allowOutsideWorkspace = boolOr(config.outbound.allowOutsideWorkspace, false);
  config.outbound.maxUploadBytes = intOr(config.outbound.maxUploadBytes, 52428800, 1, 52428800, warnings, 'outbound.maxUploadBytes');
  config.outbound.autoSendFiles = boolOr(config.outbound.autoSendFiles, true);
  if (!AUTO_SEND_SCANS.has(config.outbound.autoSendScan)) {
    if (config.outbound.autoSendScan !== undefined) {
      warnings.push(`outbound.autoSendScan=${String(config.outbound.autoSendScan)} 无效，已回退为 inbox`);
    }
    config.outbound.autoSendScan = 'inbox';
  }
  config.outbound.autoSendExtensions = extensionsOr(
    config.outbound.autoSendExtensions,
    DEFAULT_CONFIG.outbound.autoSendExtensions,
  );
  config.outbound.autoSendMaxFiles = intOr(config.outbound.autoSendMaxFiles, 10, 1, 100, warnings, 'outbound.autoSendMaxFiles');

  config.notify.enabled = boolOr(config.notify.enabled, false);
  config.notify.chatId = stringOr(config.notify.chatId, '');
  config.notify.onError = boolOr(config.notify.onError, true);
  config.notify.onCompleted = boolOr(config.notify.onCompleted, false);
  config.notify.scope = NOTIFY_SCOPES.has(config.notify.scope) ? config.notify.scope : 'non-bridge';
  config.notify.includeSummary = boolOr(config.notify.includeSummary, true);

  config.cards.enabled = boolOr(config.cards.enabled, true);
  config.cards.ttlMs = intOr(config.cards.ttlMs, 86400000, 60000, 604800000, warnings, 'cards.ttlMs');

  config.commands = isPlainObject(config.commands) ? config.commands : {};
  config.commands.enabled = boolOr(config.commands.enabled, true);
  for (const action of ['newSession', 'stop', 'status', 'help']) {
    const fallback = DEFAULT_CONFIG.commands[action];
    const rawAction = isPlainObject(config.commands[action]) ? config.commands[action] : {};
    config.commands[action] = {
      keywords: stringArrayOr(rawAction.keywords).slice(0, 20).length > 0
        ? stringArrayOr(rawAction.keywords).slice(0, 20)
        : [...fallback.keywords],
      reply: stringOr(rawAction.reply, fallback.reply),
    };
  }

  config.welcomeText = stringOr(config.welcomeText, '');

  config.status.enabled = boolOr(config.status.enabled, true);
  config.status.recentLimit = intOr(config.status.recentLimit, 20, 1, 100, warnings, 'status.recentLimit');

  config.log.level = LOG_LEVELS.has(config.log.level) ? config.log.level : 'info';

  const credentialsFile = config.credentialsFile || path.join(dshHome(environment), 'wecom', 'credentials.json');

  let credentials = { botId: config.bot.botId, secret: config.bot.secret };
  let credentialSource = credentials.botId && credentials.secret ? 'config' : 'none';

  if (!credentials.botId && stringOr(environment.WECOM_BOT_ID, '')) {
    credentials.botId = stringOr(environment.WECOM_BOT_ID, '');
    credentialSource = 'env';
  }
  if (!credentials.secret && stringOr(environment.WECOM_BOT_SECRET, '')) {
    credentials.secret = stringOr(environment.WECOM_BOT_SECRET, '');
    credentialSource = credentialSource === 'none' ? 'env' : credentialSource;
  }
  if (!config.bot.wsUrl && stringOr(environment.WECOM_WS_URL, '')) {
    config.bot.wsUrl = stringOr(environment.WECOM_WS_URL, '');
  }

  if (!credentials.botId || !credentials.secret) {
    const fromFile = readCredentialsFile(credentialsFile);
    if (fromFile) {
      credentials = {
        botId: credentials.botId || fromFile.botId,
        secret: credentials.secret || fromFile.secret,
      };
      credentialSource = 'file';
    }
  }

  const configured = Boolean(credentials.botId && credentials.secret);
  return {
    config,
    credentials,
    configured,
    credentialSource: configured ? credentialSource : 'none',
    credentialsFile,
    warnings,
  };
}

/**
 * Read/write the local, non-loader configuration used by the settings form.
 *
 * Writes only go to $DSH_HOME/wecom/config.json and the credentials file; the
 * loader patch layer keeps precedence. Every accepted field is explicitly
 * whitelisted and coerced so a malformed request cannot smuggle unknown keys
 * into the plugin config.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deepMerge, normalizeConfig, readCredentialsFile, readLocalConfigFile } from './config.js';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  return typeof value === 'string' ? value : undefined;
}

function cleanBool(value) {
  return typeof value === 'boolean' ? value : undefined;
}

function cleanInt(value) {
  return Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function cleanList(value) {
  if (Array.isArray(value)) {
    return value.filter((item) => typeof item === 'string').map((item) => item.trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(/[\n,，;；]+/).map((item) => item.trim()).filter(Boolean);
  }
  return undefined;
}

function assign(target, key, value) {
  if (value !== undefined) target[key] = value;
}

function sanitizeModel(raw) {
  if (!isPlainObject(raw)) return undefined;
  const out = {};
  assign(out, 'provider', cleanString(raw.provider)?.trim());
  assign(out, 'model', cleanString(raw.model)?.trim());
  return Object.keys(out).length > 0 ? out : undefined;
}

export function sanitizeConfigPatch(rawPatch) {
  if (!isPlainObject(rawPatch)) return {};
  const out = {};

  if (isPlainObject(rawPatch.bot)) {
    const bot = {};
    const botId = cleanString(rawPatch.bot.botId)?.trim();
    const secret = cleanString(rawPatch.bot.secret);
    assign(bot, 'botId', botId || undefined);
    if (secret) bot.secret = secret;
    assign(bot, 'wsUrl', cleanString(rawPatch.bot.wsUrl));
    if (Object.keys(bot).length > 0) out.bot = bot;
  }

  if (isPlainObject(rawPatch.inbound)) {
    const raw = rawPatch.inbound;
    const inbound = {};
    assign(inbound, 'enabled', cleanBool(raw.enabled));
    assign(inbound, 'workspace', cleanString(raw.workspace));
    assign(inbound, 'inboxDir', cleanString(raw.inboxDir)?.trim());
    assign(inbound, 'scope', cleanString(raw.scope));
    assign(inbound, 'agentPreset', cleanString(raw.agentPreset)?.trim());
    assign(inbound, 'pendingAckText', cleanString(raw.pendingAckText));
    assign(inbound, 'permissionPreset', cleanString(raw.permissionPreset)?.trim());
    assign(inbound, 'approval', cleanString(raw.approval));
    assign(inbound, 'maxFileBytes', cleanInt(raw.maxFileBytes));
    assign(inbound, 'maxTextChars', cleanInt(raw.maxTextChars));
    assign(inbound, 'mergeWindowMs', cleanInt(raw.mergeWindowMs));
    assign(inbound, 'groupIsolation', cleanBool(raw.groupIsolation));
    const model = sanitizeModel(raw.model);
    if (model) inbound.model = model;
    if (Object.keys(inbound).length > 0) out.inbound = inbound;
  }

  if (isPlainObject(rawPatch.reply)) {
    const raw = rawPatch.reply;
    const reply = {};
    assign(reply, 'auto', cleanBool(raw.auto));
    assign(reply, 'ackText', cleanString(raw.ackText));
    assign(reply, 'emptyText', cleanString(raw.emptyText));
    assign(reply, 'errorPrefix', cleanString(raw.errorPrefix));
    assign(reply, 'maxBytes', cleanInt(raw.maxBytes));
    assign(reply, 'turnTimeoutMs', cleanInt(raw.turnTimeoutMs));
    assign(reply, 'slowNoticeText', cleanString(raw.slowNoticeText));
    assign(reply, 'progressIntervalMs', cleanInt(raw.progressIntervalMs));
    assign(reply, 'progressMaxMessages', cleanInt(raw.progressMaxMessages));
    assign(reply, 'progressPrefix', cleanString(raw.progressPrefix));
    if (Object.keys(reply).length > 0) out.reply = reply;
  }

  if (isPlainObject(rawPatch.outbound)) {
    const raw = rawPatch.outbound;
    const outbound = {};
    assign(outbound, 'defaultChatId', cleanString(raw.defaultChatId)?.trim());
    assign(outbound, 'allowOutsideWorkspace', cleanBool(raw.allowOutsideWorkspace));
    assign(outbound, 'maxUploadBytes', cleanInt(raw.maxUploadBytes));
    assign(outbound, 'autoSendFiles', cleanBool(raw.autoSendFiles));
    assign(outbound, 'autoSendScan', cleanString(raw.autoSendScan));
    if (Array.isArray(raw.autoSendExtensions) || typeof raw.autoSendExtensions === 'string') {
      assign(outbound, 'autoSendExtensions', cleanList(raw.autoSendExtensions));
    }
    assign(outbound, 'autoSendMaxFiles', cleanInt(raw.autoSendMaxFiles));
    if (Object.keys(outbound).length > 0) out.outbound = outbound;
  }

  if (isPlainObject(rawPatch.notify)) {
    const raw = rawPatch.notify;
    const notify = {};
    assign(notify, 'enabled', cleanBool(raw.enabled));
    assign(notify, 'chatId', cleanString(raw.chatId)?.trim());
    assign(notify, 'onError', cleanBool(raw.onError));
    assign(notify, 'onCompleted', cleanBool(raw.onCompleted));
    assign(notify, 'scope', cleanString(raw.scope));
    assign(notify, 'includeSummary', cleanBool(raw.includeSummary));
    if (Object.keys(notify).length > 0) out.notify = notify;
  }

  if (isPlainObject(rawPatch.cards)) {
    const cards = {};
    assign(cards, 'enabled', cleanBool(rawPatch.cards.enabled));
    assign(cards, 'ttlMs', cleanInt(rawPatch.cards.ttlMs));
    if (Object.keys(cards).length > 0) out.cards = cards;
  }

  if (isPlainObject(rawPatch.commands)) {
    const commands = {};
    assign(commands, 'enabled', cleanBool(rawPatch.commands.enabled));
    for (const action of ['newSession', 'stop', 'status', 'help', 'workspace']) {
      if (!isPlainObject(rawPatch.commands[action])) continue;
      const item = {};
      assign(item, 'keywords', cleanList(rawPatch.commands[action].keywords));
      assign(item, 'reply', cleanString(rawPatch.commands[action].reply));
      if (Object.keys(item).length > 0) commands[action] = item;
    }
    if (Object.keys(commands).length > 0) out.commands = commands;
  }

  assign(out, 'welcomeText', cleanString(rawPatch.welcomeText));
  if (isPlainObject(rawPatch.log)) {
    const level = cleanString(rawPatch.log.level);
    if (level) out.log = { level };
  }

  return out;
}

function publicConfig(config) {
  return {
    bot: {
      wsUrl: config.bot.wsUrl,
      maxReconnectAttempts: config.bot.maxReconnectAttempts,
      heartbeatInterval: config.bot.heartbeatInterval,
    },
    inbound: {
      enabled: config.inbound.enabled,
      workspace: config.inbound.workspace,
      inboxDir: config.inbound.inboxDir,
      scope: config.inbound.scope,
      agentPreset: config.inbound.agentPreset,
      permissionPreset: config.inbound.permissionPreset,
      approval: config.inbound.approval,
      model: { ...config.inbound.model },
      pendingAckText: config.inbound.pendingAckText,
      maxFileBytes: config.inbound.maxFileBytes,
      mergeWindowMs: config.inbound.mergeWindowMs,
    },
    reply: { ...config.reply },
    outbound: { ...config.outbound },
    notify: { ...config.notify },
    cards: { ...config.cards },
    commands: {
      enabled: config.commands.enabled,
      newSession: { keywords: [...config.commands.newSession.keywords], reply: config.commands.newSession.reply },
      stop: { keywords: [...config.commands.stop.keywords], reply: config.commands.stop.reply },
      status: { keywords: [...config.commands.status.keywords], reply: config.commands.status.reply },
      help: { keywords: [...config.commands.help.keywords], reply: config.commands.help.reply },
      // The settings panel edits the 工作区 keyword too; omitting it here made the
      // form show an empty field and silently reset the keywords on save.
      workspace: { keywords: [...(config.commands.workspace?.keywords ?? [])], reply: config.commands.workspace?.reply ?? '' },
    },
    welcomeText: config.welcomeText,
    log: { ...config.log },
  };
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function createConfigController({
  env = process.env,
  configFile,
  credentialsFile,
  loaderConfig = {},
  getState,
  listWorkspaces,
  // The supervisor enables dev mode when `$DSH_HOME/wecom/config.json` carries
  // `dev.source`; only then is reloading Host code from the settings panel
  // useful, so the panel hides that button for normal installations.
  devMode = false,
  log,
}) {
  function readLocal() {
    return readLocalConfigFile(configFile) ?? {};
  }

  function currentNormalized() {
    return normalizeConfig(deepMerge(readLocal(), isPlainObject(loaderConfig) ? loaderConfig : {}), env);
  }

  function view() {
    const current = currentNormalized();
    const fileCredentials = readCredentialsFile(credentialsFile);
    // Prefer the effective (resolved) credential so the form always shows the
    // value the connection actually uses, including credentials from env/config.
    const secret = current.credentials.secret || fileCredentials?.secret || '';
    let workspaces = [];
    if (typeof listWorkspaces === 'function') {
      try {
        workspaces = listWorkspaces();
      } catch {
        workspaces = [];
      }
    }
    return {
      ok: true,
      configured: current.configured,
      credentialSource: current.credentialSource,
      configFile,
      credentialsFile,
      botId: current.credentials.botId || fileCredentials?.botId || '',
      hasSecret: Boolean(secret),
      // The local settings form shows the secret in plain text on request; the
      // value is never written into config.json, only into credentials.json.
      secret,
      devMode: Boolean(devMode),
      workspaces,
      config: publicConfig(current.config),
      warnings: current.warnings,
    };
  }

  function save(rawPatch) {
    const sanitized = sanitizeConfigPatch(rawPatch);
    // The secret never enters config.json; it belongs to credentials.json.
    const secretFromPatch = isPlainObject(sanitized.bot) ? sanitized.bot.secret : undefined;
    if (isPlainObject(sanitized.bot)) delete sanitized.bot.secret;
    const before = currentNormalized();
    const nextLocal = deepMerge(readLocal(), sanitized);
    writeJsonAtomic(configFile, nextLocal);

    let credentialsWritten = false;
    const botPatch = isPlainObject(rawPatch?.bot) ? rawPatch.bot : {};
    const state = getState?.() ?? { credentials: {} };
    const existing = readCredentialsFile(credentialsFile);
    const requestedSecret = typeof secretFromPatch === 'string' && secretFromPatch.length > 0
      ? secretFromPatch
      : (typeof botPatch.secret === 'string' && botPatch.secret.length > 0 ? botPatch.secret : '');
    const nextBotId = typeof botPatch.botId === 'string' && botPatch.botId.trim()
      ? botPatch.botId.trim()
      : (existing?.botId ?? state.credentials?.botId ?? '');
    const nextSecret = requestedSecret || existing?.secret || state.credentials?.secret || '';
    // Credentials resolved from the environment stay there. Every form save
    // posts the displayed secret back, so writing it to credentials.json here
    // would silently copy the env secret to disk without changing the
    // connection (env still wins on the next resolve).
    const envSecret = typeof env?.WECOM_BOT_SECRET === 'string' ? env.WECOM_BOT_SECRET.trim() : '';
    const envCredentialsActive = before.credentialSource === 'env';
    const requestedSecretIsEnvSecret = Boolean(requestedSecret) && requestedSecret === envSecret;
    const credentialWriteSkipped = envCredentialsActive && (!requestedSecret || requestedSecretIsEnvSecret);
    const wantsCredentialsWrite =
      (requestedSecret || (nextBotId && nextBotId !== (existing?.botId ?? ''))) && nextBotId && nextSecret;
    if (wantsCredentialsWrite && !credentialWriteSkipped) {
      writeJsonAtomic(credentialsFile, { botId: nextBotId, secret: nextSecret });
      credentialsWritten = true;
    } else if (wantsCredentialsWrite) {
      log?.debug?.('凭据来自环境变量，未重复写入 credentials.json');
    }

    const normalized = currentNormalized();
    log?.info?.(`配置已更新（config.json${credentialsWritten ? ' + credentials.json' : ''}）`);
    return {
      normalized,
      credentialsWritten,
      credentialWriteSkipped,
      sanitized,
      view: view(),
    };
  }

  return { view, save };
}

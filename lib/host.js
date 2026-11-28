/**
 * Reloadable Host runtime for the WeCom bridge.
 *
 * The supervisor in index.js imports this file from a freshly copied runtime
 * directory on every (re)load, so editing the workspace source and pressing
 * "reload" applies new Host code without restarting DSH.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createLogger, errorMessage } from './logger.js';
import { deepMerge, dshHome, normalizeConfig, readLocalConfigFile } from './config.js';
import { createConfigController } from './config-controller.js';
import { registerConfigRoutes } from './config-routes.js';
import { createStateStore } from './state-store.js';
import { createStatus, registerStatusRoute } from './status.js';
import { createCardStore } from './cards.js';
import { createAgentBridge } from './agent-bridge.js';
import { createInboundRouter } from './inbound-router.js';
import { registerTools } from './tools.js';
import { createNotifier } from './notify.js';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Copy a freshly normalized config into the long-lived object plugins read. */
function copyConfigInto(target, source) {
  for (const key of Object.keys(target)) {
    if (!(key in source)) delete target[key];
  }
  for (const [key, value] of Object.entries(source)) {
    if (isPlainObject(value) && isPlainObject(target[key])) copyConfigInto(target[key], value);
    else target[key] = value;
  }
}

export async function start({ ctx, rawConfig, sdk, generation }) {
  const wecomDir = path.join(dshHome(process.env), 'wecom');
  const configFile = path.join(wecomDir, 'config.json');
  const localConfig = readLocalConfigFile(configFile);
  const loaderConfig = isPlainObject(rawConfig) ? rawConfig : {};
  const initial = normalizeConfig(
    localConfig ? deepMerge(localConfig, loaderConfig) : loaderConfig,
    process.env,
  );
  const config = initial.config;
  let credentials = initial.credentials;
  let credentialSource = initial.credentialSource;
  const credentialsFile = initial.credentialsFile;

  const log = createLogger(ctx.logger, config.log.level);
  for (const warning of initial.warnings) log.warn(warning);

  function configuredNow() {
    return Boolean(credentials.botId && credentials.secret);
  }

  /**
   * Workspaces DSH already knows about. Shared by the settings form dropdown
   * and the 「工作区」 command's button card.
   */
  function listWorkspaces() {
    try {
      const registry = typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : undefined;
      const workspaces = typeof registry?.list === 'function' ? registry.list() : [];
      return workspaces
        .filter((item) => item && typeof item.path === 'string' && item.path)
        .map((item) => ({
          id: String(item.id ?? item.path),
          title: String(item.title ?? item.path),
          path: item.path,
        }));
    } catch {
      return [];
    }
  }

  const status = createStatus({ config, log, credentialSource });
  const state = createStateStore({
    file: path.join(wecomDir, 'state.json'),
    log,
  });
  status.setBridgeInfo(() => state.snapshot());
  const cards = createCardStore({ config, log });
  const bridge = createAgentBridge({ ctx, config, log, state, status });
  const holder = { connection: null };
  const getConnection = () => holder.connection;
  const router = createInboundRouter({ ctx, config, log, state, status, bridge, cards, getConnection, listWorkspaces, switchWorkspace });
  // Expose live router counters (active turns, queue depth) through
  // status.snapshot().runtime for the 状态 command, wecom_status and the panel.
  status.setRuntimeInfo(() => router.stats?.() ?? {});
  const unregisterTools = registerTools({ ctx, config, log, state, status, bridge, cards, getConnection, outbox: router });
  const configController = createConfigController({
    env: process.env,
    configFile,
    credentialsFile,
    loaderConfig,
    getState: () => ({ config, credentials }),
    listWorkspaces,
    // Loader/dev installs point `dev.source` at the workspace source tree so the
    // settings panel can offer "reload plugin code"; normal installs hide it.
    devMode: Boolean(localConfig?.dev?.source),
    log,
  });

  let disposed = false;
  let notifier = null;
  let restartChain = Promise.resolve();

  async function startConnection() {
    if (disposed) return;
    if (!configuredNow()) {
      log.warn(`未配置企业微信机器人凭据（凭据文件：${credentialsFile}），仅注册工具与配置面板`);
      status.setConnection({ phase: 'unconfigured', wsUrl: config.bot.wsUrl });
      return;
    }
    try {
      const { createConnection } = await import('./wecom-connection.js');
      const connection = createConnection({
        config,
        credentials,
        log,
        status,
        sdk,
        handlers: {
          onMessage: (frame) => {
            void router.handleMessage(frame).catch((error) => log.error(`入站消息处理异常：${errorMessage(error)}`));
          },
          onCardEvent: (frame) => {
            void router.handleCardEvent(frame).catch((error) => log.error(`卡片事件处理异常：${errorMessage(error)}`));
          },
          onEnterChat: (frame) => {
            void router.handleEnterChat(frame).catch((error) => log.error(`进入会话事件处理异常：${errorMessage(error)}`));
          },
        },
      });
      if (disposed) {
        connection.dispose();
        return;
      }
      holder.connection = connection;
      await connection.start();
      log.info(`企业微信桥接连接启动（凭据来源：${credentialSource}）`);
    } catch (error) {
      const message = errorMessage(error);
      log.error(`启动企业微信连接失败：${message}`);
      status.setConnection({ phase: 'error' });
      status.setError(message);
    }
  }

  function restartConnection() {
    restartChain = restartChain.then(async () => {
      const previous = holder.connection;
      holder.connection = null;
      try {
        previous?.dispose();
      } catch (error) {
        log.debug(`关闭旧连接失败：${errorMessage(error)}`);
      }
      await startConnection();
    });
    return restartChain;
  }

  /**
   * Manual restart triggered from the settings panel's "test connection" /
   * "reconnect" buttons. Resolves with the phase observed right after the
   * socket was re-created; the panel keeps polling GET /dsh-wecom/status for
   * the final authenticate/error outcome.
   */
  async function reconnectNow() {
    log.info('设置面板触发重新连接');
    await restartConnection();
    return { restarted: true, phase: status.snapshot().connection.phase };
  }

  async function bootstrap() {
    const workspace = bridge.resolveWorkspace();
    status.setPaths({
      workspace,
      inbox: path.join(workspace, ...config.inbound.inboxDir.split('/')),
    });
    log.info(`入站工作区：${workspace}${localConfig ? `（本地配置：${configFile}）` : ''}`);
    await startConnection();
  }

  /** Apply a saved config to the live plugin and restart the socket if needed. */
  async function applyConfiguration(next) {
    const previous = {
      botId: credentials.botId,
      secret: credentials.secret,
      wsUrl: config.bot.wsUrl,
    };
    copyConfigInto(config, next.config);
    credentials = next.credentials;
    credentialSource = next.credentialSource;
    status.setCredentialSource(credentialSource);
    log.setLevel?.(config.log.level);
    bridge.invalidateWorkspace();
    const workspace = bridge.resolveWorkspace();
    status.setPaths({
      workspace,
      inbox: path.join(workspace, ...config.inbound.inboxDir.split('/')),
    });
    const needsRestart =
      !configuredNow() ||
      previous.botId !== credentials.botId ||
      previous.secret !== credentials.secret ||
      previous.wsUrl !== config.bot.wsUrl;
    if (needsRestart) await restartConnection();
    return { restarted: needsRestart };
  }

  /**
   * Persist a workspace chosen from the 「工作区」 card and apply it live.
   * `inbound.workspace` is global, so every conversation starts its next
   * session in the new directory; sessions created earlier keep their cwd.
   */
  async function switchWorkspace(workspacePath) {
    const next = String(workspacePath ?? '').trim();
    if (!next) throw new Error('工作区路径为空');
    let stat = null;
    try {
      stat = fs.statSync(next);
    } catch {
      stat = null;
    }
    if (!stat?.isDirectory()) throw new Error(`工作区不存在或不是目录：${next}`);
    const saved = configController.save({ inbound: { workspace: next } });
    await applyConfiguration(saved.normalized);
    return { workspace: saved.normalized.config.inbound.workspace, configFile };
  }

  const routeDisposers = [];

  async function waitForWebServer(timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !disposed) {
      const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
      if (webServer && typeof webServer.register === 'function') return webServer;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  }

  async function registerWebRoutes() {
    const webServer = await waitForWebServer();
    if (disposed) return;
    if (!webServer) {
      log.warn('webServer 未就绪，状态与配置表单路由未注册（收发不受影响）');
      return;
    }
    const webCtx = { get: (name) => (name === 'webServer' ? webServer : undefined) };
    routeDisposers.push(registerStatusRoute({ ctx: webCtx, config, status, log }));
    routeDisposers.push(
      registerConfigRoutes({
        webCtx,
        log,
        controller: configController,
        applyConfig: applyConfiguration,
        reconnect: reconnectNow,
      }),
    );
  }

  await registerWebRoutes();

  const lifecycle = ctx.effect(() => {
    notifier = createNotifier({ ctx, config, log, state, bridge, getConnection, status });
    void bootstrap();
    return () => {
      disposed = true;
      try {
        holder.connection?.dispose();
      } catch (error) {
        log.debug(`关闭连接失败：${errorMessage(error)}`);
      }
      holder.connection = null;
      for (const dispose of routeDisposers.splice(0)) {
        try {
          dispose();
        } catch (error) {
          log.debug(`注销 Web 路由失败：${errorMessage(error)}`);
        }
      }
      try {
        notifier?.dispose();
      } catch (error) {
        log.debug(`停用通知失败：${errorMessage(error)}`);
      }
      try {
        unregisterTools();
      } catch (error) {
        log.debug(`注销工具失败：${errorMessage(error)}`);
      }
      try {
        cards.clear();
      } catch {
        // Ignore.
      }
      try {
        router.dispose();
      } catch (error) {
        log.debug(`释放进度上报失败：${errorMessage(error)}`);
      }
      try {
        state.dispose();
      } catch (error) {
        log.debug(`保存桥接状态失败：${errorMessage(error)}`);
      }
      log.info('企业微信桥接运行时已卸载');
    };
  }, 'wecom.runtime.lifecycle()');

  log.info(
    `企业微信桥接已加载（${configuredNow() ? `凭据来源：${credentialSource}` : '未配置凭据'}${localConfig ? `，本地配置：${configFile}` : ''}${generation ? `，代次：${generation.id}` : ''}）`,
  );

  return {
    generation: generation?.id ?? '',
    configFile,
    async dispose() {
      try {
        lifecycle?.();
      } catch (error) {
        log.debug(`卸载运行时失败：${errorMessage(error)}`);
      }
    },
  };
}

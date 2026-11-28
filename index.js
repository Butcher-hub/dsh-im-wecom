/**
 * WeCom bridge supervisor.
 *
 * The Host logic lives in lib/host.js. This file copies that source tree into a
 * fresh runtime generation and imports it with a cache-busting URL, so
 * `POST /dsh-wecom/reload-code` can apply edited Host code without restarting
 * DSH. The supervisor itself still requires a restart when it changes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareRuntimeCopy } from './lib/runtime-store.js';
import { createLogger, errorMessage } from './lib/logger.js';
import { dshHome, readLocalConfigFile } from './lib/config.js';

export const name = 'wecom-bridge';
export const inject = ['tools', 'agents'];

const RELOAD_PATH = '/dsh-wecom/reload-code';
const RUNTIME_KEEP = 3;

function writeJson(response, statusCode, value) {
  const body = JSON.stringify(value);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

export function apply(ctx, rawConfig) {
  const home = dshHome(process.env);
  const configFile = path.join(home, 'wecom', 'config.json');
  const runtimeRoot = path.join(home, 'wecom', 'runtime');
  const log = createLogger(ctx.logger, 'info');
  const installedDir = path.dirname(fileURLToPath(import.meta.url));
  const localConfig = readLocalConfigFile(configFile) ?? {};
  const configuredSource = typeof localConfig?.dev?.source === 'string' ? localConfig.dev.source.trim() : '';
  const sourceDir =
    configuredSource && fs.existsSync(path.join(configuredSource, 'lib', 'host.js'))
      ? configuredSource
      : installedDir;
  if (configuredSource && sourceDir !== configuredSource) {
    log.warn(`dev.source 无有效 lib/host.js，回退到安装目录：${configuredSource}`);
  }

  let disposed = false;
  let current = null;
  let reloadChain = Promise.resolve();
  const sdkPromise = (async () => {
    try {
      return await import('@wecom/aibot-node-sdk');
    } catch (error) {
      log.warn(`加载 @wecom/aibot-node-sdk 失败：${errorMessage(error)}`);
      return null;
    }
  })();

  async function importRuntime() {
    const copy = prepareRuntimeCopy({ sourceDir, root: runtimeRoot, keep: RUNTIME_KEEP, log });
    const moduleUrl = `${pathToFileURL(copy.entry).href}?rev=${copy.id}`;
    const module = await import(moduleUrl);
    if (typeof module.start !== 'function') {
      throw new Error(`运行时 ${copy.entry} 未导出 start()`);
    }
    return { copy, module };
  }

  async function startGeneration(generation) {
    const sdk = await sdkPromise;
    const handle = await generation.module.start({
      ctx,
      rawConfig: rawConfig && typeof rawConfig === 'object' ? rawConfig : {},
      sdk,
      generation: generation.copy,
    });
    return { ...generation, handle };
  }

  async function disposeCurrent() {
    const previous = current;
    current = null;
    if (!previous?.handle?.dispose) return;
    try {
      await previous.handle.dispose();
    } catch (error) {
      log.warn(`卸载运行时失败：${errorMessage(error)}`);
    }
  }

  async function startFresh() {
    const loaded = await importRuntime();
    current = await startGeneration(loaded);
    log.info(`运行时已启动：${loaded.copy.id}（源码：${sourceDir}）`);
    return current;
  }

  function reloadRuntime(reason) {
    // Previous failures must not poison later attempts, and the promise kept in
    // reloadChain must never reject unhandled (a fatal unhandled rejection in
    // DSH would take down the whole Harness process).
    const task = reloadChain.then(async () => {
      if (disposed) throw new Error('插件已卸载');
      const startedAt = Date.now();
      const previous = current;
      const loaded = await importRuntime(); // import errors leave the old runtime untouched
      await disposeCurrent();
      try {
        current = await startGeneration(loaded);
      } catch (error) {
        if (previous) {
          try {
            await disposeCurrent();
            current = await startGeneration(previous);
          } catch (restoreError) {
            log.error(`恢复旧运行时失败：${errorMessage(restoreError)}`);
          }
        }
        throw error;
      }
      return {
        ok: true,
        generation: current.copy.id,
        previous: previous?.copy?.id ?? '',
        source: sourceDir,
        reason,
        durationMs: Date.now() - startedAt,
      };
    });
    reloadChain = task.catch(() => {});
    return task;
  }

  function registerReloadRoute(webCtx) {
    const webServer = typeof webCtx.get === 'function' ? webCtx.get('webServer') : undefined;
    if (!webServer || typeof webServer.register !== 'function') {
      log.warn('webServer 不可用，热重载接口停用');
      return () => {};
    }
    let origin = '';
    try {
      origin = webServer.getOrigin?.() ?? '';
    } catch {
      origin = '';
    }
    const allowedOrigins = new Set(
      [origin, origin.replace('127.0.0.1', 'localhost'), origin.replace('localhost', '127.0.0.1')].filter(Boolean),
    );
    async function handler(request, response) {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' });
        response.end('Method Not Allowed');
        return;
      }
      if (request.headers['x-dsh-wecom-ui'] !== '1') {
        writeJson(response, 403, { ok: false, error: '缺少 x-dsh-wecom-ui 请求头' });
        return;
      }
      if (request.headers.origin && !allowedOrigins.has(request.headers.origin)) {
        writeJson(response, 403, { ok: false, error: '不允许的请求来源' });
        return;
      }
      if (!/^application\/json/i.test(String(request.headers['content-type'] ?? ''))) {
        writeJson(response, 415, { ok: false, error: 'Content-Type 必须是 application/json' });
        return;
      }
      try {
        for await (const _chunk of request) {
          // Body is intentionally ignored.
        }
      } catch {
        // A dropped request body must not break the reload.
      }
      try {
        const result = await reloadRuntime('manual');
        writeJson(response, 200, result);
      } catch (error) {
        log.error(`热重载失败：${errorMessage(error)}`);
        writeJson(response, 500, { ok: false, error: errorMessage(error), source: sourceDir });
      }
    }
    try {
      return webServer.register({ kind: 'exact', path: RELOAD_PATH, handler });
    } catch (error) {
      log.warn(`注册热重载路由失败：${errorMessage(error)}`);
      return () => {};
    }
  }

  ctx.effect(() => {
    reloadChain = reloadChain
      .then(async () => {
        if (disposed) return;
        await startFresh();
      })
      .catch((error) => log.error(`启动运行时失败：${errorMessage(error)}`));
    const releaseRoute = ctx.inject(['webServer'], (webCtx) => registerReloadRoute(webCtx));
    return () => {
      disposed = true;
      try {
        releaseRoute?.();
      } catch (error) {
        log.debug(`注销热重载路由失败：${errorMessage(error)}`);
      }
      void reloadChain.catch(() => {}).finally(() => disposeCurrent());
    };
  }, 'wecom.supervisor()');

  log.info(`企业微信插件 supervisor 已加载（源码目录：${sourceDir}，热重载：POST ${RELOAD_PATH}）`);
}

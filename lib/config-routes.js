/**
 * Host routes for the settings form.
 *
 * Get/set of the local config file. The mutating route is protected against
 * cross-site requests from other browser origins: it requires a JSON content
 * type plus the custom `x-dsh-wecom-ui` header (which forces a CORS preflight
 * that this server does not grant), and rejects foreign Origin headers.
 */
import { errorMessage } from './logger.js';

const MAX_BODY_BYTES = 256 * 1024;
const BODY_TIMEOUT_MS = 15000;
const CONFIG_PATH = '/dsh-wecom/config';

function writeJson(response, statusCode, value) {
  const body = JSON.stringify(value);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const timer = setTimeout(() => finish(new Error('读取请求体超时')), BODY_TIMEOUT_MS);
    function cleanup() {
      clearTimeout(timer);
      request.removeListener?.('data', onData);
      request.removeListener?.('end', onEnd);
      request.removeListener?.('error', onError);
    }
    function finish(error, value) {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value);
    }
    function onData(chunk) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish(new Error('请求体过大'));
        try {
          request.destroy?.();
        } catch {
          // Ignore a socket already closed by the client.
        }
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      finish(null, Buffer.concat(chunks).toString('utf8'));
    }
    function onError(error) {
      finish(error);
    }
    request.on('data', onData);
    request.on('end', onEnd);
    request.on('error', onError);
  });
}

export function isAllowedOrigin(origin, allowedOrigins) {
  if (!origin) return true;
  return allowedOrigins.has(origin);
}

export function registerConfigRoutes({ webCtx, log, controller, applyConfig }) {
  const webServer = typeof webCtx.get === 'function' ? webCtx.get('webServer') : undefined;
  if (!webServer || typeof webServer.register !== 'function') {
    log?.warn?.('webServer 不可用，配置表单停用');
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
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
      response.writeHead(405, { allow: 'GET, HEAD, POST', 'content-type': 'text/plain; charset=utf-8' });
      response.end('Method Not Allowed');
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      try {
        const body = JSON.stringify(controller.view());
        response.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
        });
        if (method === 'HEAD') response.end();
        else response.end(body);
      } catch (error) {
        log?.warn?.(`读取配置失败：${errorMessage(error)}`);
        writeJson(response, 500, { ok: false, error: '读取配置失败' });
      }
      return;
    }

    // POST: mutate the local configuration.
    if (request.headers['x-dsh-wecom-ui'] !== '1') {
      writeJson(response, 403, { ok: false, error: '缺少 x-dsh-wecom-ui 请求头' });
      return;
    }
    if (!isAllowedOrigin(request.headers.origin, allowedOrigins)) {
      writeJson(response, 403, { ok: false, error: '不允许的请求来源' });
      return;
    }
    const contentType = String(request.headers['content-type'] ?? '');
    if (!/^application\/json/i.test(contentType)) {
      writeJson(response, 415, { ok: false, error: 'Content-Type 必须是 application/json' });
      return;
    }

    let raw;
    try {
      raw = await readBody(request);
    } catch (error) {
      writeJson(response, 400, { ok: false, error: errorMessage(error) });
      return;
    }
    let patch;
    try {
      patch = JSON.parse(raw || '{}');
    } catch {
      writeJson(response, 400, { ok: false, error: '请求体不是合法 JSON' });
      return;
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      writeJson(response, 400, { ok: false, error: '请求体必须是 JSON 对象' });
      return;
    }

    let saved;
    try {
      saved = controller.save(patch);
    } catch (error) {
      log?.warn?.(`写入配置失败：${errorMessage(error)}`);
      writeJson(response, 400, { ok: false, error: errorMessage(error) });
      return;
    }

    let restarted = false;
    try {
      const applied = await applyConfig?.(saved.normalized);
      restarted = Boolean(applied?.restarted);
    } catch (error) {
      log?.warn?.(`应用配置失败：${errorMessage(error)}`);
      writeJson(response, 500, { ok: false, error: `配置已写入但应用失败：${errorMessage(error)}`, view: saved.view });
      return;
    }

    log?.info?.(`配置表单已保存${restarted ? '（连接已重启）' : ''}`);
    writeJson(response, 200, {
      ok: true,
      restarted,
      credentialsWritten: saved.credentialsWritten,
      warnings: saved.view.warnings,
      view: saved.view,
    });
  }

  try {
    return webServer.register({ kind: 'exact', path: CONFIG_PATH, handler });
  } catch (error) {
    log?.warn?.(`注册配置路由失败：${errorMessage(error)}`);
    return () => {};
  }
}

/**
 * Host routes for the settings form.
 *
 * Get/set of the local config file plus a manual reconnect trigger. The
 * mutating routes are protected against cross-site requests from other browser
 * origins: each requires a JSON content type plus the custom `x-dsh-wecom-ui`
 * header (which forces a CORS preflight that this server does not grant), and
 * rejects foreign Origin headers.
 */
import { errorMessage } from './logger.js';

const MAX_BODY_BYTES = 256 * 1024;
const BODY_TIMEOUT_MS = 15000;
const CONFIG_PATH = '/dsh-wecom/config';
const RECONNECT_PATH = '/dsh-wecom/reconnect';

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

/**
 * CSRF-style guard shared by every mutating settings route: require the custom
 * UI header, reject foreign origins and require a JSON content type.
 * Returns false after writing the rejection response.
 */
function guardMutation(request, response, allowedOrigins) {
  if (request.headers['x-dsh-wecom-ui'] !== '1') {
    writeJson(response, 403, { ok: false, error: '缺少 x-dsh-wecom-ui 请求头' });
    return false;
  }
  if (!isAllowedOrigin(request.headers.origin, allowedOrigins)) {
    writeJson(response, 403, { ok: false, error: '不允许的请求来源' });
    return false;
  }
  const contentType = String(request.headers['content-type'] ?? '');
  if (!/^application\/json/i.test(contentType)) {
    writeJson(response, 415, { ok: false, error: 'Content-Type 必须是 application/json' });
    return false;
  }
  return true;
}

/** Read and parse a JSON object request body; writes the error response itself. */
async function readJsonObject(request, response) {
  let raw;
  try {
    raw = await readBody(request);
  } catch (error) {
    writeJson(response, 400, { ok: false, error: errorMessage(error) });
    return null;
  }
  let value;
  try {
    value = JSON.parse(raw || '{}');
  } catch {
    writeJson(response, 400, { ok: false, error: '请求体不是合法 JSON' });
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    writeJson(response, 400, { ok: false, error: '请求体必须是 JSON 对象' });
    return null;
  }
  return value;
}

export function registerConfigRoutes({ webCtx, log, controller, applyConfig, reconnect }) {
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

  async function configHandler(request, response) {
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
    if (!guardMutation(request, response, allowedOrigins)) return;
    const patch = await readJsonObject(request, response);
    if (!patch) return;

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
      credentialWriteSkipped: Boolean(saved.credentialWriteSkipped),
      warnings: saved.view.warnings,
      view: saved.view,
    });
  }

  async function reconnectHandler(request, response) {
    if ((request.method ?? 'GET') !== 'POST') {
      response.writeHead(405, { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' });
      response.end('Method Not Allowed');
      return;
    }
    if (!guardMutation(request, response, allowedOrigins)) return;
    const body = await readJsonObject(request, response);
    if (body === null) return;
    if (typeof reconnect !== 'function') {
      writeJson(response, 501, { ok: false, error: '重连回调未配置' });
      return;
    }
    const startedAt = Date.now();
    try {
      const result = await reconnect(body);
      writeJson(response, 200, {
        ok: true,
        restarted: result?.restarted !== false,
        phase: typeof result?.phase === 'string' ? result.phase : '',
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      log?.warn?.(`重新连接失败：${errorMessage(error)}`);
      writeJson(response, 500, { ok: false, error: `重新连接失败：${errorMessage(error)}` });
    }
  }

  const disposers = [];
  const routes = [
    { path: CONFIG_PATH, handler: configHandler, label: '配置' },
    { path: RECONNECT_PATH, handler: reconnectHandler, label: '重连' },
  ];
  for (const route of routes) {
    try {
      const dispose = webServer.register({ kind: 'exact', path: route.path, handler: route.handler });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (error) {
      log?.warn?.(`注册${route.label}路由失败：${errorMessage(error)}`);
    }
  }
  return () => {
    for (const dispose of disposers.splice(0)) {
      try {
        dispose();
      } catch (error) {
        log?.debug?.(`注销路由失败：${errorMessage(error)}`);
      }
    }
  };
}

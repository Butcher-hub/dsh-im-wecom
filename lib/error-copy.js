/**
 * User-facing error copy for the WeCom bridge.
 *
 * Internal errors (SDK error frames, provider/config keys, stack traces) are
 * useful in logs but confusing and leaky in a WeCom chat, especially in a
 * group. This module maps an error to a stable category plus a short id,
 * renders a short actionable Chinese message for the user, and keeps the raw
 * text for logs and the status panel only.
 *
 * Every exported function is total: it never throws, even for `undefined`,
 * non-Error objects or values whose `toString` throws.
 */

const MAX_SUMMARY_CHARS = 160;
const MAX_COPY_BODY_CHARS = 180;
const MAX_SAFE_DETAIL_CHARS = 32;
const DEFAULT_PREFIX = '处理失败：';

/**
 * Ordered classification rules. First match wins, so a connection failure that
 * also mentions a token stays `connection` and a model error that mentions a
 * timeout stays `model` (the model layer is what actually failed).
 */
const CATEGORY_RULES = [
  {
    code: 'connection',
    pattern: /连接未就绪|连接已断开|连接已关闭|errcode|ECONN|ECONNRESET|socket|fetch failed|network|reconnect/i,
  },
  {
    code: 'model',
    pattern: /没有可用的默认模型|模型|provider|api.?key|401|403|429|LLM|token/i,
  },
  {
    code: 'limit',
    pattern: /超过大小限制|超过发送上限|超出工作区|文件不存在|不是普通文件/i,
  },
  {
    code: 'timeout',
    pattern: /超时|timeout/i,
  },
  {
    code: 'cancel',
    pattern: /取消|cancel|abort/i,
  },
  {
    code: 'config',
    pattern: /未配置|凭据|credentials|Secret/i,
  },
];

const KNOWN_CODES = new Set(CATEGORY_RULES.map((rule) => rule.code));

const ADVICE = {
  connection: '连接暂时不可用，请稍后重试；持续出现请查看设置页的连接状态。',
  model: '模型调用失败，请检查 DSH 的默认模型/API 配置，或稍后重试。',
  timeout: '处理超时，可稍后重试，或发送「新对话」重新开始。',
  cancel: '已取消。',
  config: '企业微信凭据未配置或无效，请在「设置 → 企业微信」检查 BotId/Secret。',
  unknown: '处理失败，请稍后重试；反复出现可把错误码发给管理员查日志。',
};

const LIMIT_FALLBACK = '文件或附件不符合发送限制，请换个文件再试。';

/** Strip stack frames, English paths and config-key hints from a raw message. */
const STACK_LINE = /^\s*at\s/;
const STACK_PATH = /(?:file|node|data):\/\//;
const SOURCE_LOCATION = /\.(?:[cm]?js|ts|tsx|jsx):\d+/;
const CONFIG_HINT =
  /[（(][^（()）]*(?:inbound|outbound|allowOutsideWorkspace|maxUploadBytes|maxFileBytes|autoSend)[^（()）]*[）)]/gi;

/** A short user-safe detail must not carry ASCII words (provider keys, stack traces). */
const ASCII_LETTER = /[A-Za-z]/;

/** FNV-1a, 32 bit, rendered as 8 lowercase hex characters. Stable per input. */
function hash8(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Best-effort raw message of an Error, a string or anything else; never throws. */
function rawOf(error) {
  if (error === undefined || error === null) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    try {
      if (typeof error.message === 'string' && error.message) return error.message;
    } catch {
      // Ignore getters that throw.
    }
  }
  try {
    const text = String(error);
    return text === '[object Object]' ? '' : text;
  } catch {
    return '';
  }
}

/** Already-classified value, e.g. the result of a previous classifyError call. */
function isClassification(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.code === 'string' &&
      KNOWN_CODES.has(value.code) &&
      typeof value.id === 'string' &&
      typeof value.raw === 'string',
  );
}

function normalized(value) {
  return { code: value.code, id: value.id || hash8(value.raw), raw: value.raw };
}

/** Accept either an already-classified `{ code, id, raw }` or anything else. */
function asClassification(value) {
  return isClassification(value) ? normalized(value) : classifyError(value);
}

/**
 * Classify an error into `{ code, id, raw }`.
 *
 * `code` is one of `connection | model | limit | timeout | cancel | config |
 * unknown`; `id` is a stable 8-character hash of the raw message so a user can
 * quote it to the administrator and it can be found in the logs. Passing an
 * already-classified value returns it unchanged (idempotent).
 */
export function classifyError(error) {
  if (isClassification(error)) return normalized(error);
  const raw = rawOf(error);
  let code = 'unknown';
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(raw)) {
      code = rule.code;
      break;
    }
  }
  return { code, id: hash8(raw), raw };
}

function prefixOf(config) {
  const candidate = config?.reply?.errorPrefix;
  if (typeof candidate === 'string' && candidate.trim()) return candidate;
  return DEFAULT_PREFIX;
}

function cleanLimitRaw(raw) {
  const lines = String(raw ?? '').split(/\r?\n/);
  const kept = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (STACK_LINE.test(line)) continue;
    if (STACK_PATH.test(line)) continue;
    if (SOURCE_LOCATION.test(line)) continue;
    kept.push(line.trim());
  }
  let text = kept.join(' ');
  text = text.replace(/^(?:\w*Error:\s*)/, '');
  text = text.replace(CONFIG_HINT, '');
  return text.replace(/\s+/g, ' ').trim();
}

function limitAdvice(raw) {
  const text = String(raw ?? '');
  if (/超过大小限制|超过发送上限|maxUploadBytes|maxFileBytes|过大/i.test(text)) {
    return '可压缩后重发，或分几个文件发送。';
  }
  if (/超出工作区|allowOutsideWorkspace/i.test(text)) {
    return '请把文件放到当前工作区后再发送。';
  }
  if (/文件不存在|不是普通文件|缺少文件路径/i.test(text)) {
    return '请确认文件路径正确后再发送。';
  }
  return '';
}

function limitCopy(raw) {
  const cleaned = cleanLimitRaw(raw);
  const advice = limitAdvice(raw);
  let body = cleaned || LIMIT_FALLBACK;
  // Keep the actionable sentence inside the budget even for a long raw message.
  const room = MAX_COPY_BODY_CHARS - advice.length - 1;
  if (advice && body.length > room) body = `${body.slice(0, Math.max(0, room - 1))}…`;
  if (advice && !body.includes(advice)) {
    body = /[。！？…]$/.test(body) ? `${body}${advice}` : `${body}。${advice}`;
  }
  return body.length > MAX_COPY_BODY_CHARS ? `${body.slice(0, MAX_COPY_BODY_CHARS - 1)}…` : body;
}

/** Only surface a detail that cannot leak internals: short, no ASCII words. */
function safeDetail(raw) {
  const detail = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!detail || detail.length > MAX_SAFE_DETAIL_CHARS) return '';
  if (ASCII_LETTER.test(detail)) return '';
  return detail;
}

function copyFor(code, raw) {
  if (code === 'model') {
    const detail = safeDetail(raw);
    if (!detail) return ADVICE.model;
    return `模型调用失败（${detail}），请检查 DSH 的默认模型/API 配置，或稍后重试。`;
  }
  if (code === 'limit') return limitCopy(raw);
  return ADVICE[code] ?? ADVICE.unknown;
}

/**
 * Render the full Chinese message shown to the WeCom user:
 * `${config.reply.errorPrefix}${body}（错误码 ${id}）`.
 *
 * The message never contains the raw stack, provider keys or config paths; the
 * error id lets the administrator find the raw error in the log.
 */
export function userFacingError(error, config) {
  const { code, id, raw } = asClassification(error);
  const prefix = prefixOf(config);
  let body = copyFor(code, raw);
  if (prefix.includes('处理失败') && body.startsWith('处理失败，')) {
    body = body.slice('处理失败，'.length);
  }
  return `${prefix}${body}（错误码 ${id}）`;
}

/**
 * One-line summary for logs and the status panel: `code · raw（id）`, capped at
 * 160 characters. The id is always kept so the log line can be matched to the
 * message the user saw.
 */
export function errorSummary(error) {
  const { code, id, raw } = asClassification(error);
  const oneLine = String(raw ?? '').replace(/\s+/g, ' ').trim() || '未知错误';
  const head = `${code} · `;
  const tail = `（${id}）`;
  const room = MAX_SUMMARY_CHARS - head.length - tail.length - 1;
  const clipped = oneLine.length > room ? `${oneLine.slice(0, Math.max(0, room))}…` : oneLine;
  return `${head}${clipped}${tail}`;
}

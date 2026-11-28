/**
 * Path safety, file naming, and byte helpers shared by inbound and outbound
 * media handling. Pure Node built-ins so this module is unit-testable.
 */
import fs from 'node:fs';
import path from 'node:path';

const CONTROL_CHARS = /[\u0000-\u001f\u007f<>:"/\\|?*]/g;

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Truncate a JS string so its UTF-8 encoding fits in maxBytes. */
export function truncateUtf8(text, maxBytes) {
  const input = typeof text === 'string' ? text : String(text ?? '');
  if (maxBytes <= 0) return '';
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input;
  const suffix = '\n…（内容过长已截断）';
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  let used = 0;
  let out = '';
  for (const char of input) {
    const size = Buffer.byteLength(char, 'utf8');
    if (used + size > budget) break;
    used += size;
    out += char;
  }
  return out + suffix;
}

/** Return a safe basename, preserving the extension when possible. */
export function sanitizeFilename(name, fallback = 'file') {
  const raw = String(name ?? '').split(/[\\/]/).pop() ?? '';
  let cleaned = raw.replace(CONTROL_CHARS, '_').replace(/\s+/g, ' ').trim();
  cleaned = cleaned.replace(/^[. ]+|[. ]+$/g, '');
  if (!cleaned) cleaned = fallback;
  if (cleaned.length > 120) {
    const ext = path.extname(cleaned).slice(0, 20);
    cleaned = cleaned.slice(0, Math.max(1, 120 - ext.length)) + ext;
  }
  return cleaned;
}

/** Sniff the image formats WeCom/DSH commonly exchange. */
export function sniffImage(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mediaType: 'image/png', ext: '.png' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mediaType: 'image/jpeg', ext: '.jpg' };
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return { mediaType: 'image/gif', ext: '.gif' };
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mediaType: 'image/webp', ext: '.webp' };
  }
  return null;
}

export function isInside(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Resolve a tool-supplied path for sending. Absolute paths and relative paths
 * are both accepted; by default the resolved real path must stay inside the
 * workspace, which also defeats symlink escapes.
 */
export function resolveWorkspacePath({ cwd, workspace, input, allowOutside = false }) {
  if (typeof input !== 'string' || input.trim() === '') throw new Error('缺少文件路径 path');
  const base = cwd || workspace || process.cwd();
  const resolved = path.isAbsolute(input) ? path.resolve(input) : path.resolve(base, input);
  let realPath;
  try {
    realPath = fs.realpathSync(resolved);
  } catch {
    throw new Error(`文件不存在：${input}`);
  }
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) throw new Error(`不是普通文件：${input}`);
  if (!allowOutside) {
    if (!workspace) throw new Error('未配置工作区，无法校验文件路径');
    const root = fs.realpathSync(path.resolve(workspace));
    if (!isInside(root, realPath)) throw new Error(`路径超出工作区：${input}（可用 outbound.allowOutsideWorkspace 放开）`);
  }
  return { realPath, size: stat.size, name: path.basename(realPath) };
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function stamp(now) {
  const date = new Date(now);
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return { day, time };
}

function uniqueName(dir, filename) {
  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  let candidate = filename;
  let index = 1;
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${stem}-${index}${ext}`;
    index += 1;
    if (index > 1000) break;
  }
  return candidate;
}

/**
 * Persist one inbound attachment under <workspace>/<inboxDir>/<date>/.
 *
 * @returns {{ absPath: string, relPath: string, filename: string, bytes: number }}
 */
export function saveInboxFile({ workspace, inboxDir = 'wecom-inbox', msgid = '', filename = 'file', data, now = Date.now() }) {
  const root = path.resolve(workspace);
  const { day, time } = stamp(now);
  const dir = path.join(root, ...inboxDir.split('/'), day);
  fs.mkdirSync(dir, { recursive: true });
  const safe = sanitizeFilename(filename, `wecom-${msgid || 'file'}`);
  const prefix = msgid ? `${time}-${String(msgid).replace(CONTROL_CHARS, '').slice(-8)}-` : `${time}-`;
  const limitedPrefix = prefix.slice(0, 40);
  const finalName = uniqueName(dir, `${limitedPrefix}${safe}`);
  const absPath = path.join(dir, finalName);
  fs.writeFileSync(absPath, data);
  const relPath = path.relative(root, absPath).split(path.sep).join('/');
  return { absPath, relPath, filename: finalName, bytes: data.length };
}

export function relativeToWorkspace(workspace, absPath) {
  const root = path.resolve(workspace);
  return path.relative(root, absPath).split(path.sep).join('/');
}

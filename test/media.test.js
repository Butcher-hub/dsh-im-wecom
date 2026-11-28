import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatBytes,
  isInside,
  resolveWorkspacePath,
  sanitizeFilename,
  saveInboxFile,
  sniffImage,
  truncateUtf8,
} from '../lib/media.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wecom-media-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const GIF_BYTES = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(8)]);
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
const TEXT_BYTES = Buffer.from('hello world');

test('sniffImage recognizes the supported raster formats', () => {
  assert.equal(sniffImage(PNG_BYTES)?.ext, '.png');
  assert.equal(sniffImage(JPEG_BYTES)?.ext, '.jpg');
  assert.equal(sniffImage(GIF_BYTES)?.ext, '.gif');
  assert.equal(sniffImage(WEBP_BYTES)?.ext, '.webp');
  assert.equal(sniffImage(TEXT_BYTES), null);
});

test('sanitizeFilename strips path and control characters', () => {
  assert.equal(sanitizeFilename('..\\..\\evil<name>.txt'), 'evil_name_.txt');
  assert.equal(sanitizeFilename('   '), 'file');
  assert.equal(sanitizeFilename('报告.pdf'), '报告.pdf');
  const long = `${'字'.repeat(200)}.pdf`;
  assert.ok(sanitizeFilename(long).length <= 120);
  assert.ok(sanitizeFilename(long).endsWith('.pdf'));
});

test('truncateUtf8 respects the byte budget for CJK text', () => {
  const text = '你好世界'.repeat(100);
  const truncated = truncateUtf8(text, 100);
  assert.ok(Buffer.byteLength(truncated, 'utf8') <= 100);
  assert.ok(truncated.startsWith('你好世界'));
  assert.equal(truncateUtf8('short', 100), 'short');
});

test('isInside accepts descendants and rejects siblings', (t) => {
  const root = tempDir(t);
  assert.equal(isInside(root, path.join(root, 'a', 'b.txt')), true);
  assert.equal(isInside(root, path.join(path.dirname(root), 'outside.txt')), false);
});

test('resolveWorkspacePath rejects paths outside the workspace', (t) => {
  const root = tempDir(t);
  const outside = tempDir(t);
  const insideFile = path.join(root, 'report.txt');
  fs.writeFileSync(insideFile, 'data');
  const outsideFile = path.join(outside, 'secret.txt');
  fs.writeFileSync(outsideFile, 'secret');

  const resolved = resolveWorkspacePath({ cwd: root, workspace: root, input: 'report.txt' });
  assert.equal(resolved.realPath, fs.realpathSync(insideFile));
  assert.equal(resolved.size, 4);

  assert.throws(
    () => resolveWorkspacePath({ cwd: root, workspace: root, input: outsideFile }),
    /路径超出工作区/,
  );
  assert.throws(() => resolveWorkspacePath({ cwd: root, workspace: root, input: 'missing.txt' }), /文件不存在/);
  assert.throws(() => resolveWorkspacePath({ cwd: root, workspace: root, input: '.' }), /不是普通文件/);
});

test('saveInboxFile creates dated unique files and returns a workspace-relative path', (t) => {
  const root = tempDir(t);
  const now = new Date(2026, 10, 25, 21, 30, 0).getTime();
  const first = saveInboxFile({
    workspace: root,
    inboxDir: 'wecom-inbox',
    msgid: 'msg-abcdef123456',
    filename: '报告.pdf',
    data: Buffer.from('one'),
    now,
  });
  const second = saveInboxFile({
    workspace: root,
    inboxDir: 'wecom-inbox',
    msgid: 'msg-abcdef123456',
    filename: '报告.pdf',
    data: Buffer.from('two'),
    now,
  });
  assert.ok(first.absPath.includes('2026-11-25'));
  assert.equal(first.relPath.split('/')[0], 'wecom-inbox');
  assert.ok(first.relPath.endsWith('报告.pdf'));
  assert.notEqual(first.absPath, second.absPath);
  assert.equal(fs.readFileSync(first.absPath, 'utf8'), 'one');
});

test('formatBytes is human readable', () => {
  assert.equal(formatBytes(12), '12 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
});

/**
 * Error copy: internal errors become short, actionable Chinese messages with a
 * stable error id, and the raw text stays available for logs/status.
 *
 * 运行：node test/error-copy.test.js
 * （沙箱内 node --test 会 spawn EPERM，因此直接用 node 执行本文件。）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyError, errorSummary, userFacingError } from '../lib/error-copy.js';

const config = { reply: { errorPrefix: '处理失败：' } };

test('classifyError maps every user-facing category by priority', () => {
  const cases = [
    ['企业微信连接未就绪（当前状态：reconnecting）', 'connection'],
    ['errcode=40013 invalid corpid', 'connection'],
    ['fetch failed: ECONNRESET', 'connection'],
    ['没有可用的默认模型：请配置 inbound.model.provider/model，或在 DSH 中设置默认模型', 'model'],
    ['模型服务返回 401', 'model'],
    ['api_key is invalid', 'model'],
    ['附件超过大小限制（60.0 MB > 50.0 MB）', 'limit'],
    ['路径超出工作区：/tmp/report.pdf', 'limit'],
    ['文件不存在：report.pdf', 'limit'],
    ['下载企微附件超时', 'timeout'],
    ['request timeout after 30s', 'timeout'],
    ['当前任务已取消', 'cancel'],
    ['AbortError: aborted', 'cancel'],
    ['企业微信凭据未配置', 'config'],
    ['credentials missing', 'config'],
    ['未知的内部错误', 'unknown'],
    [undefined, 'unknown'],
    [null, 'unknown'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(classifyError(input).code, expected, `classify ${String(input)}`);
  }
});

test('classifyError accepts Error, string and already-classified values', () => {
  const error = new Error('下载企微附件超时');
  const fromError = classifyError(error);
  assert.equal(fromError.code, 'timeout');
  assert.equal(fromError.raw, '下载企微附件超时');
  assert.deepEqual(classifyError(fromError), fromError);
  assert.equal(classifyError({ message: '连接已断开' }).code, 'connection');
});

test('classifyError returns a stable 8-char id and never throws', () => {
  const first = classifyError('模型调用超时');
  const second = classifyError('模型调用超时');
  assert.deepEqual(first, second);
  assert.match(first.id, /^[0-9a-f]{8}$/);
  assert.notEqual(classifyError('连接已断开').id, first.id);

  const weirdInputs = [
    undefined,
    null,
    0,
    false,
    {},
    [],
    Symbol('x'),
    { message: 42 },
    {
      toString() {
        throw new Error('boom');
      },
    },
  ];
  for (let index = 0; index < weirdInputs.length; index += 1) {
    const result = classifyError(weirdInputs[index]);
    assert.equal(result.code, 'unknown', `code for weird input #${index}`);
    assert.match(result.id, /^[0-9a-f]{8}$/);
  }
});

test('userFacingError renders the prefix, actionable copy and the error id', () => {
  const cases = [
    ['企业微信连接未就绪（当前状态：reconnecting）', ['连接暂时不可用', '稍后重试']],
    ['没有可用的默认模型：请配置 inbound.model.provider/model，或在 DSH 中设置默认模型', ['模型调用失败', '默认模型']],
    ['附件超过大小限制（60.0 MB > 50.0 MB）', ['超过大小限制', '压缩']],
    ['下载企微附件超时', ['处理超时', '新对话']],
    ['当前任务已取消', ['已取消。']],
    ['企业微信凭据未配置', ['BotId/Secret', '设置']],
    ['未知的内部错误', ['请稍后重试', '管理员']],
  ];
  for (const [error, fragments] of cases) {
    const text = userFacingError(error, config);
    const { id } = classifyError(error);
    assert.ok(text.startsWith('处理失败：'), text);
    assert.ok(text.includes(`（错误码 ${id}）`), text);
    for (const fragment of fragments) assert.ok(text.includes(fragment), `${text} 缺少「${fragment}」`);
  }
});

test('userFacingError never leaks stack traces, config keys or internal terms', () => {
  const text = userFacingError(
    new Error('路径超出工作区：/tmp/report.pdf（可用 outbound.allowOutsideWorkspace 放开）\n    at resolveWorkspacePath (/repo/lib/media.js:92:11)'),
    config,
  );
  assert.ok(text.includes('路径超出工作区'), text);
  assert.ok(text.includes('当前工作区'), text);
  assert.equal(text.includes('at resolveWorkspacePath'), false, text);
  assert.equal(text.includes('media.js'), false, text);
  assert.equal(text.includes('outbound.'), false, text);

  const modelText = userFacingError('没有可用的默认模型：请配置 inbound.model.provider/model', config);
  assert.equal(modelText.includes('inbound.'), false, modelText);
});

test('userFacingError keeps a short safe detail for model failures', () => {
  const text = userFacingError('模型调用超时', config);
  assert.ok(text.includes('模型调用失败'), text);
  assert.ok(text.includes('模型调用超时'), text);
  assert.ok(text.includes('默认模型/API 配置'), text);
});

test('userFacingError uses config.reply.errorPrefix and falls back to 处理失败：', () => {
  const custom = userFacingError('连接已断开', { reply: { errorPrefix: '⚠️ ' } });
  assert.ok(custom.startsWith('⚠️ '), custom);
  assert.ok(custom.includes('（错误码 '), custom);
  assert.ok(userFacingError('连接已断开').startsWith('处理失败：'));
  assert.ok(userFacingError('连接已断开', { reply: { errorPrefix: '' } }).startsWith('处理失败：'));
});

test('limit copy keeps the actionable hint even for a long raw message', () => {
  const text = userFacingError(`附件超过大小限制（${'9'.repeat(240)} MB）`, config);
  assert.ok(text.includes('压缩'), text);
  assert.ok(text.length < 400, `length=${text.length}`);
});

test('errorSummary renders one line with code, raw text and the error id', () => {
  const error = new Error('连接已断开');
  const { id } = classifyError(error);
  const summary = errorSummary(error);
  assert.equal(summary.includes('\n'), false);
  assert.ok(summary.startsWith('connection · '), summary);
  assert.ok(summary.includes('连接已断开'), summary);
  assert.ok(summary.includes(`（${id}）`), summary);
  assert.ok(errorSummary(undefined).startsWith('unknown · '));
});

test('errorSummary caps the line at 160 characters but keeps the id', () => {
  const error = new Error('超时'.repeat(300));
  const { id } = classifyError(error);
  const summary = errorSummary(error);
  assert.ok(summary.length <= 160, `length=${summary.length}`);
  assert.ok(summary.startsWith('timeout · '), summary);
  assert.ok(summary.includes(`（${id}）`), summary);
  assert.equal(errorSummary('连接已断开\n\tat foo (/x/y.js:1:2)').includes('\n'), false);
});

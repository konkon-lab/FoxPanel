import test from 'node:test';
import assert from 'node:assert/strict';
import { chatTranslate, parseTranslation, tokenCount } from '../components/_shared/chat-translate.ts';

test('对话接口翻译：译文取第一条并去掉首尾空白，usage 原样交回，没有时为空对象', () => {
  assert.deepEqual(parseTranslation('{"choices":[{"message":{"content":" こんにちは \\n"}},{"message":{"content":"x"}}],"usage":{"prompt_tokens":12}}'),
    { text: 'こんにちは', usage: { prompt_tokens: 12 } });
  assert.deepEqual(parseTranslation('{"choices":[{"message":{"content":"a"}}]}'), { text: 'a', usage: {} });
  assert.deepEqual(parseTranslation('{"choices":[{"message":{"content":"a"}}],"usage":null}'), { text: 'a', usage: {} });
});

test('对话接口翻译：没有译文时抛出接口给的错误说明，未给说明时抛出响应正文；不是 JSON 对象时另行说明', () => {
  assert.throws(() => parseTranslation('{"error":{"message":"Invalid key","code":"401"}}'), { message: '翻译失败：Invalid key' });
  assert.throws(() => parseTranslation('{"error":{"code":"InvalidParameter"}}'), { message: '翻译失败：InvalidParameter' });
  assert.throws(() => parseTranslation('{"error":{"message":5}}'), { message: '翻译失败：{"error":{"message":5}}' });
  for (const body of [
    '{}',
    '{"choices":[]}',
    '{"choices":{"0":{"message":{"content":"a"}}}}',
    '{"choices":[{"message":{"content":"  "}}]}',
    '{"choices":[{"message":{"content":5}}]}',
    '{"choices":[null]}',
  ]) assert.throws(() => parseTranslation(body), { message: `翻译失败：${body}` });
  for (const body of ['<html>', 'null', '[]']) assert.throws(() => parseTranslation(body), { message: `翻译响应不是 JSON：${body}` });
});

test('对话接口翻译：Token 数缺失、不是数字、不大于 0 时按 0', () => {
  assert.deepEqual([12, 0, -3, NaN, Infinity, '12', null, undefined].map(tokenCount), [12, 0, 0, 0, 0, 0, 0, 0]);
});

test('对话接口翻译：请求带密钥和给定的请求体；被拒绝时抛出状态码和响应正文', async t => {
  const sent: unknown[] = [];
  let reply = { status: 200, body: '{"choices":[{"message":{"content":"hi"}}]}' };
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit = {}) => {
    sent.push([url, init.method, init.headers, init.body]);
    return Promise.resolve(new Response(reply.body, { status: reply.status }));
  });
  assert.deepEqual(await chatTranslate('https://mt.test/chat', 'sk-test', '{"model":"m"}'), { text: 'hi', usage: {} });
  assert.deepEqual(sent, [[
    'https://mt.test/chat', 'POST', { Authorization: 'Bearer sk-test', 'Content-Type': 'application/json' }, '{"model":"m"}',
  ]]);
  reply = { status: 429, body: 'busy' };
  await assert.rejects(chatTranslate('https://mt.test/chat', 'sk-test', '{}'), { message: '翻译请求被拒绝 429：busy' });
});

test('对话接口翻译：10 秒未返回响应时中断请求', async t => {
  const limits: number[] = [];
  const stop = new AbortController();
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    limits.push(ms);
    return stop.signal;
  });
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit = {}) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => { reject(new Error('timed out')); });
  }));
  const failed = assert.rejects(chatTranslate('https://mt.test/chat', 'sk-test', '{}'), /timed out/);
  stop.abort();
  await failed;
  assert.deepEqual(limits, [10_000]);
});

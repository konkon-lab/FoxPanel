import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesize } from '../components/bailian/shared/tts.ts';
import { translate } from '../components/bailian/shared/translate.ts';
import { fakeFetch } from './cloud-service.ts';

const TTS_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
const MT_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';

test('合成请求：地址、请求头、请求体；分块的 SSE 拼成一段 mp3，计费字符取接口给的', async t => {
  const sse = 'id:1\ndata:{"output":{"audio":{"data":"QUJD"}},"usage":{"characters":2}}\n\n'
    + 'id:2\ndata:{"output":{"audio":{"data":"REVG"},"finish_reason":"stop"},"usage":{"characters":4}}\n\n';
  const sent = fakeFetch(t, () => ({ status: 200, body: sse }));
  const out = await synthesize('sk-test', { url: TTS_URL, model: 'cosyvoice-v3-flash', voice: 'longhua_v3', text: '你好' });
  assert.deepEqual(sent, [{
    url: TTS_URL,
    method: 'POST',
    headers: { Authorization: 'Bearer sk-test', 'Content-Type': 'application/json', 'X-DashScope-SSE': 'enable' },
    body: '{"model":"cosyvoice-v3-flash","input":{"text":"你好","voice":"longhua_v3","format":"mp3","sample_rate":24000}}',
  }]);
  assert.equal(out.mp3.toString(), 'ABCDEF');
  assert.equal(out.characters, 4);
});

test('合成：接口没给计费字符时按字数；被拒绝、出错、没正常结束都抛出原因', async t => {
  let reply = { status: 200, body: 'data:{"output":{"audio":{"data":"QUJD"},"finish_reason":"stop"}}\n\n' };
  fakeFetch(t, () => reply);
  const req = { url: TTS_URL, model: 'cosyvoice-v3-flash', voice: 'longhua_v3', text: '你好👋' };
  assert.equal((await synthesize('sk-test', req)).characters, 3);
  reply = { status: 200, body: 'data:{"output":{"audio":{"data":"QUJD"}}}\n\n' };
  await assert.rejects(synthesize('sk-test', req), /未正常结束/);
  reply = { status: 200, body: 'data:{"code":"InvalidApiKey","message":"Invalid API-key provided."}\n\n' };
  await assert.rejects(synthesize('sk-test', req), /合成失败：InvalidApiKey Invalid API-key provided\./);
  reply = { status: 401, body: 'no' };
  await assert.rejects(synthesize('sk-test', req), /合成请求被拒绝 401：no/);
  reply = { status: 400, body: 'error code: 418' };
  await assert.rejects(synthesize('sk-test', req), /音色 longhua_v3 不能用于 cosyvoice-v3-flash/);
});

test('合成：数据持续到达但总时长超过 40 秒时中断请求并抛出异常', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let feed: ReadableStreamDefaultController<Uint8Array> | undefined;
  let aborted = false;
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit = {}) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        feed = c;
        init.signal?.addEventListener('abort', () => {
          aborted = true;
          c.error(new Error('aborted'));
        });
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  });
  const settle = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
  const failed = assert.rejects(
    synthesize('sk-test', { url: TTS_URL, model: 'cosyvoice-v3-flash', voice: 'longhua_v3', text: '你好' }),
    /合成超时：40 秒未完成/,
  );
  const chunk = new TextEncoder().encode('data:{"output":{"audio":{"data":"QUJD"}}}\n\n');
  // 每 10 秒到达一块：两块间隔不足 15 秒，不视为未收到数据
  for (let i = 0; i < 4; i++) {
    await settle();
    assert.equal(aborted, false);
    feed?.enqueue(chunk);
    await settle();
    t.mock.timers.tick(10_000);
  }
  await failed;
  assert.equal(aborted, true);
});

test('翻译请求：地址、请求头、请求体；返回译文和 Token 用量', async t => {
  let reply = { status: 200, body: '{"choices":[{"message":{"content":"こんにちは"}}],"usage":{"prompt_tokens":12,"completion_tokens":7}}' };
  const sent = fakeFetch(t, () => reply);
  const out = await translate('sk-test', { url: MT_URL, model: 'qwen-mt-flash', target: 'Japanese', text: '你好' });
  assert.deepEqual(sent, [{
    url: MT_URL,
    method: 'POST',
    headers: { Authorization: 'Bearer sk-test', 'Content-Type': 'application/json' },
    body: '{"model":"qwen-mt-flash","messages":[{"role":"user","content":"你好"}],"translation_options":{"source_lang":"auto","target_lang":"Japanese"}}',
  }]);
  assert.deepEqual(out, { text: 'こんにちは', input: 12, output: 7 });
  reply = { status: 401, body: 'denied' };
  await assert.rejects(translate('sk-test', { url: MT_URL, model: 'qwen-mt-flash', target: 'Japanese', text: '你好' }), /翻译请求被拒绝 401：denied/);
});

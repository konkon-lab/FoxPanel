import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { parseRecognition, recognize } from '../components/_deepseek/asr.ts';
import { asrCost, asrSeconds, chatCost, isPeak, ttsChars, ttsCost } from '../components/_deepseek/pricing.ts';
import { extractTokens, extractTranslation, systemPrompt, translate } from '../components/_deepseek/translate.ts';
import { synthesize } from '../components/_deepseek/tts.ts';
import { wavFile } from '../components/_deepseek/wav.ts';
import asrPlugin from '../components/asr-deepseek/src/main.ts';
import { MIC, MIC_ERROR, PCM } from '../components/asr-deepseek/src/channels.ts';
import mtPlugin from '../components/mt-deepseek/src/main.ts';
import ttsPlugin from '../components/tts-deepseek/src/main.ts';
import { PLAY } from '../components/tts-deepseek/src/channels.ts';

interface Sent {
  url: string;
  method: string | undefined;
  headers: unknown;
  body: unknown;
}

// 换上假的 fetch：记下请求，每次用 reply 给的状态和内容回应
function fakeFetch(t: TestContext, reply: () => { status: number; body: string | Uint8Array<ArrayBuffer> }): Sent[] {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method, headers: init.headers, body: init.body });
    const { status, body } = reply();
    return Promise.resolve(new Response(body, { status }));
  });
  return sent;
}

// 等排着队的请求都做完
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
};

const CHAT = '{"choices":[{"message":{"content":" こんにちは \\n"}}],"usage":{"prompt_tokens":80,"prompt_cache_hit_tokens":64,"prompt_cache_miss_tokens":16,"completion_tokens":7}}';
const PEAK = new Date('2026-12-03T02:30:00Z');   // 北京时间周四 10:30
const IDLE = new Date('2026-12-05T02:30:00Z');   // 北京时间周六 10:30

test('DeepSeek 翻译请求：地址、请求头、请求体(系统提示、关思考)；返回译文和 Token 用量', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: CHAT }));
  const out = await translate('sk-test', { model: 'deepseek-flash', target: 'Japanese', text: '你好' });
  assert.deepEqual(sent, [{
    url: 'https://api.deepseek.com/chat/completions',
    method: 'POST',
    headers: { Authorization: 'Bearer sk-test', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-flash',
      messages: [{ role: 'system', content: systemPrompt('Japanese') }, { role: 'user', content: '你好' }],
      thinking: { type: 'disabled' },
      max_tokens: 1024,
    }),
  }]);
  assert.match(systemPrompt('Japanese'), /into Japanese\./);
  assert.deepEqual(out, { text: 'こんにちは', tokens: { hit: 64, miss: 16, output: 7 } });
  fakeFetch(t, () => ({ status: 401, body: 'denied' }));
  await assert.rejects(translate('sk-test', { model: 'deepseek-flash', target: 'Japanese', text: '你好' }), /翻译请求被拒绝 401：denied/);
});

test('DeepSeek 翻译响应：没有译文、不是 JSON 时报出原因；Token 用量缺失或不是数字时按 0', () => {
  assert.throws(() => extractTranslation('<html>'), /翻译响应不是 JSON：<html>/);
  assert.throws(() => extractTranslation('{"choices":[{"message":{"content":"  "}}]}'), /翻译失败：/);
  assert.throws(() => extractTranslation('{"choices":[{"message":{"content":5}}]}'), /翻译失败：/);
  assert.deepEqual(extractTokens('{}'), { hit: 0, miss: 0, output: 0 });
  assert.deepEqual(extractTokens('{"usage":{"prompt_tokens":"9","completion_tokens":3}}'), { hit: 0, miss: 0, output: 3 });
  assert.deepEqual(extractTokens('{"usage":{"prompt_tokens":10,"completion_tokens":3}}'), { hit: 0, miss: 10, output: 3 });
  assert.deepEqual(extractTokens('{"usage":{"prompt_tokens":10,"prompt_cache_hit_tokens":40}}'), { hit: 10, miss: 0, output: 0 });
});

test('DeepSeek 计费：对话分高峰和空闲时段、分命中缓存，合成按计费字符，识别按秒；表里没有的对话模型不算钱', () => {
  assert.equal(isPeak(PEAK), true);
  assert.equal(isPeak(IDLE), false);
  assert.equal(isPeak(new Date('2026-12-03T04:30:00Z')), false);   // 周四 12:30
  assert.equal(isPeak(new Date('2026-12-03T06:00:00Z')), true);    // 周四 14:00
  assert.equal(isPeak(new Date('2026-12-03T10:00:00Z')), false);   // 周四 18:00
  assert.equal(isPeak(new Date('2026-12-06T17:30:00Z')), false);   // 周一 01:30
  assert.equal(isPeak(new Date('2026-12-07T01:00:00Z')), true);    // 周一 09:00
  const tokens = { hit: 1e6, miss: 1e6, output: 1e6 };
  assert.equal(chatCost('deepseek-flash', tokens, PEAK), 0.04 + 2 + 8);
  assert.equal(chatCost('deepseek-flash', tokens, IDLE), (0.04 + 2 + 8) / 2);
  assert.equal(chatCost('deepseek-v4-pro', tokens, PEAK), 0.3 + 9 + 27);
  assert.equal(chatCost('other-model', tokens, PEAK), undefined);
  assert.equal(ttsChars('你好, VR 👋'), 2 + 2 + 1 + 1 + 2 + 1 + 1);
  assert.equal(ttsCost(10000), 3);
  assert.deepEqual([asrSeconds(0), asrSeconds(1), asrSeconds(3200), asrSeconds(4000)], [0, 1, 4, 4]);
  assert.equal(asrCost(3600), 0.78);
});

test('WAV 文件头：单声道 16 位，采样率和长度照给的', () => {
  const wav = wavFile(new Uint8Array([1, 2, 3, 4]), 16000);
  const v = new DataView(wav.buffer);
  const tag = (at: number): string => String.fromCharCode(...wav.subarray(at, at + 4));
  assert.equal(wav.byteLength, 48);
  assert.deepEqual([tag(0), tag(8), tag(12), tag(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([v.getUint32(4, true), v.getUint32(16, true), v.getUint16(20, true), v.getUint16(22, true)], [40, 16, 1, 1]);
  assert.deepEqual([v.getUint32(24, true), v.getUint32(28, true), v.getUint16(32, true), v.getUint16(34, true), v.getUint32(40, true)], [16000, 32000, 2, 16, 4]);
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);
});

test('DeepSeek 合成请求：地址、请求头、请求体；返回的 PCM 包成 24 kHz 的 WAV；被拒绝、没有音频、音频不完整都抛出原因', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: new Uint8Array([1, 2, 3, 4]) }));
  const wav = await synthesize('sk-test', { voice: 'tide', text: '你好' });
  assert.deepEqual(sent, [{
    url: 'https://api.deepseek.com/v1/tools/tts',
    method: 'POST',
    headers: { Authorization: 'Bearer sk-test', 'Content-Type': 'application/json' },
    body: '{"text":"你好","voice_id":"tide","format":"pcm"}',
  }]);
  assert.equal(new DataView(wav.buffer).getUint32(24, true), 24000);
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);
  fakeFetch(t, () => ({ status: 400, body: 'Content Exists Risk' }));
  await assert.rejects(synthesize('sk-test', { voice: 'tide', text: '你好' }), /合成请求被拒绝 400：Content Exists Risk/);
  fakeFetch(t, () => ({ status: 200, body: '' }));
  await assert.rejects(synthesize('sk-test', { voice: 'tide', text: '你好' }), /合成结果里没有音频/);
  fakeFetch(t, () => ({ status: 200, body: new Uint8Array([1, 2, 3]) }));
  await assert.rejects(synthesize('sk-test', { voice: 'tide', text: '你好' }), /合成的音频不完整/);
});

test('DeepSeek 识别请求：整段录音包成 16 kHz 的 WAV 放在表单的 file 里；返回文字和时长；被拒绝、格式不对都抛出原因', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: '{"request_id":"r","text":"今天天气怎么样？","duration_ms":3200}' }));
  const out = await recognize('sk-test', new Uint8Array([1, 2, 3, 4]));
  assert.deepEqual(out, { text: '今天天气怎么样？', durationMs: 3200 });
  assert.deepEqual([sent[0]!.url, sent[0]!.method, sent[0]!.headers], ['https://api.deepseek.com/v1/tools/asr', 'POST', { Authorization: 'Bearer sk-test' }]);
  const file = (sent[0]!.body as FormData).get('file') as File;
  assert.deepEqual([file.name, file.type, file.size], ['audio.wav', 'audio/wav', 48]);
  const wav = new Uint8Array(await file.arrayBuffer());
  assert.equal(new DataView(wav.buffer).getUint32(24, true), 16000);
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);
  fakeFetch(t, () => ({ status: 413, body: 'too large' }));
  await assert.rejects(recognize('sk-test', new Uint8Array(4)), /识别请求被拒绝 413：too large/);
  assert.throws(() => parseRecognition('{"text":5}'), /识别响应格式不对/);
  assert.throws(() => parseRecognition('oops'), /识别响应格式不对：oops/);
  assert.deepEqual(parseRecognition('{"text":""}'), { text: '', durationMs: 0 });
});

// 组件的主进程部分接在假的上下文上：登记的输出、输入源、翻译函数，总线上发的，记的用量，日志，发给远程服务 keyboard 的调用
function mount(plugin: { apply(ctx: MainContext): void }, config: Record<string, unknown>) {
  const listeners: [string, (data: unknown) => void][] = [];
  const disposers: (() => void)[] = [];
  const m = {
    bus: [] as [string, unknown][],
    usage: [] as unknown[],
    logs: [] as string[],
    tells: [] as unknown[][],
    output: undefined as { send(p: { text: string; spoken: string; notify: boolean }): void } | undefined,
    input: undefined as { start(): void; stop(): void } | undefined,
    translator: undefined as ((text: string) => string | Promise<string>) | undefined,
    deliver: (channel: string, data: unknown): void => { for (const [c, fn] of listeners) if (c === channel) fn(data); },
    dispose: (): void => { for (const d of disposers) d(); },
  };
  const ctx = {
    id: 'yanuo.test',
    config,
    app: { info: { inputs: ['yanuo.test'] } },
    bus: {
      send: (channel: string, data?: unknown) => { m.bus.push([channel, data]); },
      on: (channel: string, fn: (data: unknown) => void) => { listeners.push([channel, fn]); return () => undefined; },
    },
    relay: { use: () => ({ state: null, tell: (...call: unknown[]) => { m.tells.push(call); } }) },
    output: { register: (o: typeof m.output) => { m.output = o; } },
    input: { register: (i: typeof m.input) => { m.input = i; } },
    translator: { register: (f: typeof m.translator) => { m.translator = f; } },
    log: (text: string) => { m.logs.push(text); },
    get: (name: string) => (name === 'usage' ? { add: (e: unknown) => { m.usage.push(e); } } : undefined),
    effect: (fn: () => () => void) => { disposers.push(fn()); },
    inject: () => assert.fail('没开跟随静音，不该要 osc'),
  };
  plugin.apply(ctx as unknown as MainContext);
  return m;
}

test('DeepSeek 翻译组件：译文有缓存，命中的不发请求、不记用量；用量按输入、输出 Token，费用按请求时的时段；没填密钥时报错', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: PEAK });
  const sent = fakeFetch(t, () => ({ status: 200, body: CHAT }));
  const mt = mount(mtPlugin, { apiKey: 'sk-test', model: 'deepseek-flash', target: 'Japanese' });
  assert.equal(await mt.translator?.('  你好 '), 'こんにちは');
  assert.equal(await mt.translator?.('你好'), 'こんにちは');
  assert.equal(await mt.translator?.('  '), '');
  assert.equal(sent.length, 1);
  assert.deepEqual(mt.usage, [{ item: 'deepseek-flash', amount: { input: 80, output: 7 }, cost: (64 * 0.04 + 16 * 2 + 7 * 8) / 1e6 }]);

  const custom = mount(mtPlugin, { apiKey: 'sk-test', model: 'my-model', target: 'English' });
  await custom.translator?.('你好');
  assert.deepEqual(custom.usage, [{ item: 'my-model', amount: { input: 80, output: 7 } }]);

  const noKey = mount(mtPlugin, { apiKey: '', model: 'deepseek-flash', target: 'Japanese' });
  await assert.rejects(async () => noKey.translator?.('你好'), /deepseek api key not set/);
  assert.deepEqual(noKey.logs, ['deepseek api key not set']);
  assert.equal(sent.length, 2);
});

test('DeepSeek 语音合成组件：读译文，合成好的 WAV 交给媒体页，按计费字符记用量；失败记日志，后面的句子照常合成', async t => {
  let status = 200;
  const sent = fakeFetch(t, () => ({ status, body: status === 200 ? new Uint8Array(4) : 'busy' }));
  const tts = mount(ttsPlugin, { apiKey: 'sk-test', voice: 'stella' });
  tts.output?.send({ text: '你好', spoken: ' hi 你 ', notify: true });
  tts.output?.send({ text: '空', spoken: '  ', notify: true });
  await settle();
  assert.equal(sent[0]!.body, '{"text":"hi 你","voice_id":"stella","format":"pcm"}');
  assert.deepEqual(tts.bus.map(([c, d]) => [c, (d as Uint8Array).byteLength]), [[PLAY, 48]]);
  assert.deepEqual(tts.usage, [{ item: 'tts', amount: { chars: 5 }, cost: 5 * 3 / 10000 }]);

  status = 503;
  tts.output?.send({ text: 'a', spoken: 'a', notify: true });
  tts.output?.send({ text: 'b', spoken: 'x'.repeat(501), notify: true });
  await settle();
  status = 200;
  assert.deepEqual(tts.logs.filter(l => l.startsWith('synthesize failed')), ['synthesize failed: 合成请求被拒绝 503：busy', 'synthesize failed: at most 500 chars per sentence']);
  tts.output?.send({ text: 'c', spoken: 'c', notify: true });
  await settle();
  assert.equal(tts.bus.length, 2);

  const noKey = mount(ttsPlugin, { apiKey: '', voice: 'stella' });
  noKey.output?.send({ text: 'a', spoken: 'a', notify: true });
  await settle();
  assert.deepEqual(noKey.logs, ['synthesize failed: deepseek api key not set']);
});

const FRAME_BYTES = 3200;   // 100 毫秒的 16 kHz 单声道 16 位 PCM
const ASR_CONFIG = { apiKey: 'sk-test', followMute: false, sendAfter: false };

test('DeepSeek 听写组件：停下时整段送去识别，文字插入输入框，按接口报的时长记用量；太短的不送', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: '{"text":" 你好。 ","duration_ms":1200}' }));
  const asr = mount(asrPlugin, ASR_CONFIG);
  asr.deliver(PCM, new ArrayBuffer(FRAME_BYTES));
  asr.input?.start();
  assert.deepEqual(asr.bus, [[MIC, true]]);
  for (let i = 0; i < 12; i++) asr.deliver(PCM, new ArrayBuffer(FRAME_BYTES));
  asr.deliver(PCM, 'not audio');
  assert.equal(sent.length, 0);
  asr.input?.stop();
  asr.input?.stop();
  assert.deepEqual(asr.bus, [[MIC, true], [MIC, false]]);
  await settle();
  assert.equal(((sent[0]!.body as FormData).get('file') as File).size, 44 + 12 * FRAME_BYTES);
  assert.deepEqual(asr.tells, [['insert', '你好。']]);
  assert.deepEqual(asr.usage, [{ item: 'asr', amount: { seconds: 2 }, cost: 2 * 0.78 / 3600 }]);

  asr.input?.start();
  asr.deliver(PCM, new ArrayBuffer(FRAME_BYTES));
  asr.input?.stop();
  await settle();
  assert.equal(sent.length, 1);
});

test('DeepSeek 听写组件：录满 100 秒先送一段接着录；识别完自动发送；空的结果不插入；识别出错记日志', async t => {
  let reply = { status: 200, body: '{"text":"第一段","duration_ms":100000}' };
  const sent = fakeFetch(t, () => reply);
  const asr = mount(asrPlugin, { ...ASR_CONFIG, sendAfter: true });
  asr.input?.start();
  for (let i = 0; i < 1000; i++) asr.deliver(PCM, new Uint8Array(new ArrayBuffer(FRAME_BYTES * 2), FRAME_BYTES, FRAME_BYTES));
  await settle();
  assert.equal(((sent[0]!.body as FormData).get('file') as File).size, 44 + 1000 * FRAME_BYTES);
  assert.deepEqual(asr.tells, [['insert', '第一段'], ['act', { kind: 'send' }]]);
  assert.deepEqual(asr.bus, [[MIC, true]]);

  reply = { status: 200, body: '{"text":"  ","duration_ms":500}' };
  for (let i = 0; i < 5; i++) asr.deliver(PCM, new ArrayBuffer(FRAME_BYTES));
  asr.dispose();
  await settle();
  assert.equal(sent.length, 2);
  assert.equal(asr.tells.length, 2);
  assert.deepEqual(asr.usage[1], { item: 'asr', amount: { seconds: 1 }, cost: 0.78 / 3600 });

  reply = { status: 429, body: 'busy' };
  asr.input?.start();
  for (let i = 0; i < 5; i++) asr.deliver(PCM, new ArrayBuffer(FRAME_BYTES));
  asr.input?.stop();
  await settle();
  assert.deepEqual(asr.logs.filter(l => l.startsWith('recognize:')), ['recognize: 识别请求被拒绝 429：busy']);
  assert.equal(asr.usage.length, 2);
});

test('DeepSeek 听写组件：没填密钥不开麦克风；麦克风打不开时停下并告诉键盘', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: '{"text":"x","duration_ms":1000}' }));
  const noKey = mount(asrPlugin, { ...ASR_CONFIG, apiKey: '' });
  noKey.input?.start();
  assert.deepEqual(noKey.bus, []);
  assert.deepEqual(noKey.tells, [['dictationEnded']]);
  assert.deepEqual(noKey.logs, ['deepseek api key not set']);

  const asr = mount(asrPlugin, ASR_CONFIG);
  asr.input?.start();
  asr.deliver(MIC_ERROR, 'Permission denied');
  asr.deliver(MIC_ERROR, 'again');
  assert.deepEqual(asr.bus, [[MIC, true], [MIC, false]]);
  assert.deepEqual(asr.tells, [['dictationEnded']]);
  await settle();
  assert.equal(sent.length, 0);
});

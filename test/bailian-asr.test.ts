import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AsrStream } from '../components/bailian/shared/asr.ts';
import asrPlugin from '../components/bailian/asr/src/main.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { FRAME_BYTES, mountRecognizer } from './recognizer-helpers.ts';

const RECONNECT_MS = 1000;
const OPTS = { url: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference', model: 'fun-asr-realtime', language: 'zh' };

type Listener = (e: { data?: unknown }) => void;

// 假的 WebSocket：记下地址、请求头和发出的数据，连接、消息、断开由测试触发
class FakeSocket {
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readonly url: string;
  readonly init: unknown;
  readonly sent: (string | Uint8Array)[] = [];
  readyState = 0;
  binaryType = '';
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string, init: unknown) {
    this.url = url;
    this.init = init;
    FakeSocket.all.push(this);
  }

  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }

  // 建立连接并收到 task-started
  begin(): void {
    this.readyState = FakeSocket.OPEN;
    this.emit('open');
    this.emit('message', { data: '{"header":{"event":"task-started"}}' });
  }

  emit(type: string, e: { data?: unknown } = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(e);
  }

  get audioBytes(): number {
    return this.sent.reduce((n, d) => n + (typeof d === 'string' ? 0 : d.byteLength), 0);
  }
}

// 替换为模拟的 WebSocket 和定时器，测试结束时还原
function useFakes(t: TestContext): void {
  const real = globalThis.WebSocket;
  FakeSocket.all = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => { globalThis.WebSocket = real; });
}

const last = (): FakeSocket => FakeSocket.all.at(-1)!;
const frame = (): Uint8Array<ArrayBuffer> => new Uint8Array(FRAME_BYTES);
// 服务端发来的一条识别结果
const sentence = (text: string, end: boolean): { data: string } => ({ data: JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence: { text, sentence_end: end } } } }) });

// 连接失败：每个连接均在 task-started 之前断开，直至放弃；返回建立的连接总数
function failEveryConnection(t: TestContext): number {
  let closed = 0;
  while (FakeSocket.all.length > closed) {
    FakeSocket.all[closed++]!.close();
    t.mock.timers.tick(RECONNECT_MS);
  }
  return closed;
}

test('识别连接：地址、请求头和 run-task 指令；task-started 之前的音频仅缓存最近 50 帧，仅对已发送的音频上报字节数', t => {
  useFakes(t);
  let sent = 0;
  const texts: [string, boolean][] = [];
  const asr = new AsrStream('sk-test', OPTS, { text: (text, final) => texts.push([text, final]), sent: n => { sent += n; }, gaveUp: () => assert.fail('不该放弃'), error: m => assert.fail(m) });
  const ws = last();
  assert.equal(ws.url, 'wss://dashscope.aliyuncs.com/api-ws/v1/inference');
  assert.deepEqual(ws.init, { headers: { Authorization: 'Bearer sk-test' } });
  assert.equal(ws.binaryType, 'arraybuffer');
  ws.readyState = FakeSocket.OPEN;
  ws.emit('open');
  assert.equal(ws.sent.length, 1);
  const runTask = ws.sent[0] as string;
  const taskId = /"task_id":"([0-9a-f]{32})"/.exec(runTask)?.[1];
  assert.ok(taskId);
  assert.equal(runTask, `{"header":{"action":"run-task","task_id":"${taskId}","streaming":"duplex"},"payload":{"task_group":"audio","task":"asr","function":"recognition",`
    + '"model":"fun-asr-realtime","parameters":{"format":"pcm","sample_rate":16000,"max_sentence_silence":400,'
    + '"heartbeat":true,"language_hints":["zh"]},"input":{}}}');

  for (let i = 0; i < 60; i++) asr.push(frame());
  assert.equal(ws.audioBytes, 0);
  assert.equal(sent, 0);
  ws.emit('message', { data: '{"header":{"event":"task-started"}}' });
  assert.equal(ws.audioBytes, 50 * FRAME_BYTES);
  assert.equal(sent, 50 * FRAME_BYTES);

  asr.push(frame());
  assert.equal(sent, 51 * FRAME_BYTES);
  ws.emit('message', sentence('你好。', true));
  assert.deepEqual(texts, [['你好。', true]]);

  asr.stop();
  assert.equal(ws.readyState, 3);
  asr.push(frame());
  assert.equal(sent, 51 * FRAME_BYTES);
  t.mock.timers.tick(RECONNECT_MS);
  assert.equal(FakeSocket.all.length, 1);
});

test('识别连接：断线后间隔 1 秒重连，重连后继续发送；连续 5 次连接失败后放弃，期间的音频不计为已发送', t => {
  useFakes(t);
  let sent = 0;
  let gaveUp = 0;
  const errors: string[] = [];
  const asr = new AsrStream('sk-test', OPTS, { text: () => undefined, sent: n => { sent += n; }, gaveUp: () => gaveUp++, error: m => errors.push(m) });
  last().begin();
  asr.push(frame());
  last().close();
  asr.push(frame());
  assert.equal(FakeSocket.all.length, 1);
  t.mock.timers.tick(RECONNECT_MS);
  assert.equal(FakeSocket.all.length, 2);
  last().begin();
  assert.equal(sent, 2 * FRAME_BYTES);

  last().close();
  t.mock.timers.tick(RECONNECT_MS);
  for (let i = 0; i < 20; i++) asr.push(frame());
  assert.equal(failEveryConnection(t), 2 + 5);
  assert.equal(gaveUp, 1);
  assert.equal(errors.length, 1);
  assert.equal(sent, 2 * FRAME_BYTES);
  asr.push(frame());
  assert.equal(sent, 2 * FRAME_BYTES);
});

test('识别连接：断线后等待重连期间停止，到期不再重连', t => {
  useFakes(t);
  const asr = new AsrStream('sk-test', OPTS, { text: () => undefined, sent: () => undefined, gaveUp: () => assert.fail('不该放弃'), error: m => assert.fail(m) });
  last().begin();
  last().close();
  asr.stop();
  t.mock.timers.tick(RECONNECT_MS);
  assert.equal(FakeSocket.all.length, 1);
});

test('识别连接：仅处理当前连接的消息——停止后、下一次识别开始后、断线重连后，此前连接延迟到达的结果、task-started、task-failed 均予丢弃', t => {
  useFakes(t);
  let sent = 0;
  const texts: [string, boolean][] = [];
  const errors: string[] = [];
  const open = (): AsrStream => new AsrStream('sk-test', OPTS, { text: (text, final) => texts.push([text, final]), sent: n => { sent += n; }, gaveUp: () => assert.fail('不该放弃'), error: m => errors.push(m) });
  const started = { data: '{"header":{"event":"task-started"}}' };
  const failed = { data: '{"header":{"event":"task-failed","error_message":"late"}}' };

  const stopped = open();
  const first = last();
  first.begin();
  stopped.stop();
  first.emit('message', sentence('停下之后才到的', true));
  first.emit('message', failed);
  assert.deepEqual([texts, errors], [[], []]);

  // 下一次识别：新连接尚未收到 task-started，已停止的那次的 task-started 不触发缓存音频的发送
  const asr = open();
  const second = last();
  asr.push(frame());
  first.emit('message', started);
  first.emit('message', sentence('上一次的', true));
  assert.deepEqual([sent, first.audioBytes, second.audioBytes, texts], [0, 0, 0, []]);
  second.begin();
  second.emit('message', sentence('这一次的', true));
  assert.deepEqual([sent, second.audioBytes, texts], [FRAME_BYTES, FRAME_BYTES, [['这一次的', true]]]);

  // 断线重连：已断开连接延迟到达的消息不予处理，新连接的消息正常处理
  second.close();
  t.mock.timers.tick(RECONNECT_MS);
  const third = last();
  assert.notEqual(third, second);
  second.emit('message', sentence('断线之前的', true));
  second.emit('message', failed);
  third.begin();
  third.emit('message', sentence('重连之后的', false));
  assert.deepEqual([texts.slice(1), errors, third.readyState], [[['重连之后的', false]], [], FakeSocket.OPEN]);
  asr.stop();
});

test('识别连接：task-started 之前收到 task-failed 时报出原因并放弃，不重连；之后的音频不发送', t => {
  useFakes(t);
  let sent = 0;
  let gaveUp = 0;
  const errors: string[] = [];
  const asr = new AsrStream('sk-test', OPTS, { text: () => undefined, sent: n => { sent += n; }, gaveUp: () => gaveUp++, error: m => errors.push(m) });
  const ws = last();
  ws.readyState = FakeSocket.OPEN;
  ws.emit('open');
  asr.push(frame());
  ws.emit('message', { data: '{"header":{"event":"task-failed","error_code":"ModelNotFound","error_message":"Model not exist."}}' });
  assert.deepEqual([errors, gaveUp, ws.readyState], [['Model not exist.'], 1, 3]);
  t.mock.timers.tick(RECONNECT_MS);
  asr.push(frame());
  assert.deepEqual([FakeSocket.all.length, sent], [1, 0]);
});

test('识别连接：task-started 之后收到 task-failed 时报出原因，断开后重连', t => {
  useFakes(t);
  const errors: string[] = [];
  const asr = new AsrStream('sk-test', OPTS, { text: () => undefined, sent: () => undefined, gaveUp: () => assert.fail('不该放弃'), error: m => errors.push(m) });
  const ws = last();
  ws.begin();
  ws.emit('message', { data: '{"header":{"event":"task-failed","error_message":"timeout"}}' });
  assert.deepEqual([errors, ws.readyState], [['timeout'], 3]);
  t.mock.timers.tick(RECONNECT_MS);
  assert.equal(FakeSocket.all.length, 2);
  asr.stop();
});

// ---------- 组件 ----------

// 组件自己的设置
const CONFIG = { model: 'fun-asr-realtime', language: 'zh' };
// 清单 requires 的 aliyun 服务交出的设置：密钥和接入域名
const DOMAIN = 'dashscope.aliyuncs.com';
const EXPOSED = { aliyun: { apiKey: 'sk-test', domain: DOMAIN } };
const EMPTY = { audio: true, seq: 0, session: 0, text: '', final: false, failed: 0 };

test('百炼识别服务的清单：提供 recognizer，由语音输入选用；设置只有模型和识别语言，识别语言的三项各有五种语言的说明；没有媒体页部分，装上时关着', () => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'bailian', 'asr', 'component.json'), 'utf8'));
  const r = parseManifest(raw);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const m = r.manifest;
  assert.deepEqual([m.id, m.enabled, m.main, m.media, m.window], ['yanuo.asr-bailian', false, 'main.js', undefined, undefined]);
  assert.deepEqual([m.provides, m.requires], [{ recognizer: {} }, { aliyun: {}, usage: { optional: true } }]);
  assert.deepEqual(m.settings.map(d => d.key), ['model', 'language']);
  const model = m.settings.find(d => d.key === 'model');
  assert.ok(model?.type === 'select');
  assert.deepEqual([model.default, model.options.map(o => o.value)], ['qwen-audio-3.1-asr-flash-message', [
    'qwen-audio-3.1-asr-flash-message', 'qwen-audio-3.1-asr-flash-streaming', 'qwen-audio-3.0-asr-flash-streaming',
    'fun-asr-realtime', 'fun-asr-realtime-2026-02-28', 'paraformer-realtime-v2',
  ]]);
  const language = m.settings.find(d => d.key === 'language');
  assert.ok(language?.type === 'select');
  assert.deepEqual([language.default, language.options.map(o => o.value)], ['zh', ['zh', 'en', 'ja']]);
  for (const o of language.options) assert.deepEqual(typeof o.label === 'object' && Object.keys(o.label).sort(), ['en', 'ja', 'ko', 'zh-Hans', 'zh-Hant'], o.value);
});

test('百炼识别服务：登记为 recognizer；每次识别建立一条连接，半句和整句按到达顺序以本次编号发布', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,CONFIG, EXPOSED);
  assert.deepEqual([asr.states, FakeSocket.all.length], [[EMPTY], 0]);
  asr.begin(1);
  const first = last();
  assert.deepEqual([first.url, first.init], [OPTS.url, { headers: { Authorization: 'Bearer sk-test' } }]);
  first.begin();
  asr.audio(1);
  first.emit('message', sentence('你', false));
  first.emit('message', sentence('你好。', true));
  assert.deepEqual(asr.results(), [[1, 1, '你', false], [2, 1, '你好。', true]]);
  assert.deepEqual(asr.logs, ['recognized 0.1s of audio']);

  // 说话结束：断开连接，此后该连接延迟到达的结果不发布
  asr.end(1);
  assert.equal(first.readyState, 3);
  first.emit('message', sentence('断开之后才到的', true));
  assert.equal(asr.results().length, 2);

  // 下一次是新的连接，结果记在它自己的编号上
  asr.begin(2);
  const second = last();
  assert.equal(FakeSocket.all.length, 2);
  second.begin();
  first.emit('message', sentence('上一次迟到的', true));
  second.emit('message', sentence('再见。', true));
  assert.deepEqual(asr.results().slice(2), [[3, 2, '再见。', true]]);
  await asr.unload();
  assert.equal(second.readyState, 3);
});

test('百炼识别服务：密钥和接入域名依据 aliyun 服务提供的设置、模型和识别语言依据自身设置传给连接；价格表中未列出的模型仅记录时长', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,{ model: 'my-asr', language: 'ja' }, { aliyun: { apiKey: 'sk-other', domain: 'dashscope-intl.aliyuncs.com' } });
  asr.begin(1);
  const ws = last();
  assert.deepEqual([ws.url, ws.init], ['wss://dashscope-intl.aliyuncs.com/api-ws/v1/inference', { headers: { Authorization: 'Bearer sk-other' } }]);
  ws.begin();
  const runTask = JSON.parse(ws.sent[0] as string) as { payload: { model: unknown; parameters: { language_hints: unknown } } };
  assert.deepEqual([runTask.payload.model, runTask.payload.parameters.language_hints], ['my-asr', ['ja']]);
  for (let i = 0; i < 10; i++) asr.audio(1);
  asr.end(1);
  assert.deepEqual(asr.usage, [{ item: 'my-asr', amount: { seconds: 1 } }]);
});

test('百炼识别服务：模型在服务端不可用时，本次识别发布 failed，日志里是服务端给的原因，不重连', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,{ model: 'paraformer-realtime-v2', language: 'zh' }, EXPOSED);
  asr.begin(1);
  const ws = last();
  ws.readyState = FakeSocket.OPEN;
  ws.emit('open');
  ws.emit('message', { data: '{"header":{"event":"task-failed","error_code":"ModelNotFound","error_message":"Model not exist."}}' });
  t.mock.timers.tick(RECONNECT_MS);
  assert.deepEqual([asr.failed(), asr.logs, FakeSocket.all.length, asr.usage], [1, ['warn recognize: Model not exist.'], 1, []]);
  asr.end(1);
});

test('百炼识别服务：断线后等待重连期间说话结束，本次到期不再重连；下一次仅使用其自身的连接', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,CONFIG, EXPOSED);
  asr.begin(1);
  const first = last();
  first.begin();
  for (let i = 0; i < 3; i++) asr.audio(1);
  first.close();
  asr.end(1);
  asr.begin(2);
  const second = last();
  assert.equal(FakeSocket.all.length, 2);
  t.mock.timers.tick(RECONNECT_MS);
  assert.deepEqual([FakeSocket.all.length, last() === second], [2, true]);
  second.begin();
  second.emit('message', sentence('第二次的', true));
  assert.deepEqual(asr.results(), [[1, 2, '第二次的', true]]);
  asr.end(2);
});

test('百炼识别服务的用量：发送音频后断线、重连失败直至放弃——放弃时将已发送的时长记入用量并发布 failed', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,CONFIG, EXPOSED);
  asr.begin(1);
  last().begin();
  for (let i = 0; i < 20; i++) asr.audio(1);
  assert.deepEqual(asr.usage, []);
  // 当前连接断开，随后 5 次连接均失败
  assert.equal(failEveryConnection(t), 1 + 5);
  assert.deepEqual(asr.usage, [{ item: 'fun-asr-realtime', amount: { seconds: 2 }, cost: 2 * 0.00033 }]);
  assert.equal(asr.failed(), 1);
  // 之后说完、卸载都不补记
  asr.audio(1);
  asr.end(1);
  await asr.unload();
  assert.equal(asr.usage.length, 1);
});

test('百炼识别服务的用量：仅按发往百炼的音频记录；连接失败时不记录任何时长，发布 failed', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,CONFIG, EXPOSED);
  asr.begin(1);
  for (let i = 0; i < 20; i++) asr.audio(1);
  assert.equal(failEveryConnection(t), 5);
  assert.deepEqual(asr.states, [EMPTY, { ...EMPTY, failed: 1 }]);
  assert.deepEqual(asr.logs, ['warn recognize: 识别连接连续失败，已停止(请检查 API Key 和网络)']);
  assert.deepEqual(asr.usage, []);
  asr.audio(1);
  asr.end(1);
  assert.deepEqual([asr.usage, FakeSocket.all.length], [[], 5]);

  // 下一次照常
  asr.begin(2);
  last().begin();
  asr.audio(2);
  assert.equal(last().audioBytes, FRAME_BYTES);
  asr.end(2);
});

test('百炼识别服务的用量：说话结束时记录一次，累计满 10 秒时也记录一次，各次识别累计；缓存中补发的帧计入；取消、卸载时同样记录剩余时长', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,CONFIG, EXPOSED);
  asr.begin(1);
  // 1 秒的音频在 task-started 之前到，随后补发
  for (let i = 0; i < 10; i++) asr.audio(1);
  last().begin();
  assert.equal(last().audioBytes, 10 * FRAME_BYTES);
  // 视图仅计入其覆盖的区段
  asr.audio(1, new Uint8Array(new ArrayBuffer(FRAME_BYTES * 3), FRAME_BYTES, FRAME_BYTES));
  asr.audio(1, 'not audio');
  assert.equal(last().audioBytes, 11 * FRAME_BYTES);
  assert.deepEqual(asr.usage, []);
  asr.end(1);
  assert.equal(last().readyState, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(asr.usage)), [{ item: 'fun-asr-realtime', amount: { seconds: 1.1 }, cost: 1.1 * 0.00033 }]);
  asr.audio(1);
  assert.equal(asr.usage.length, 1);

  asr.begin(2);
  last().begin();
  for (let i = 0; i < 60; i++) asr.audio(2);
  asr.cancel(2);
  assert.equal(last().readyState, 3);
  assert.deepEqual(asr.usage[1], { item: 'fun-asr-realtime', amount: { seconds: 6 }, cost: 6 * 0.00033 });

  asr.begin(3);
  last().begin();
  for (let i = 0; i < 105; i++) asr.audio(3);
  assert.deepEqual(asr.usage[2], { item: 'fun-asr-realtime', amount: { seconds: 10 }, cost: 10 * 0.00033 });
  await asr.unload();
  assert.equal(last().readyState, 3);
  assert.deepEqual(asr.usage[3], { item: 'fun-asr-realtime', amount: { seconds: 0.5 }, cost: 0.5 * 0.00033 });
  assert.equal(asr.failed(), 0);
});

test('百炼识别服务：未发送 end 即开始下一次，前一次的连接断开、时长记入用量，其延迟到达的结果不发布', async t => {
  useFakes(t);
  const asr = await mountRecognizer(t, asrPlugin,CONFIG, EXPOSED);
  asr.begin(1);
  const first = last();
  first.begin();
  for (let i = 0; i < 10; i++) asr.audio(1);
  asr.begin(2);
  assert.equal(first.readyState, 3);
  assert.deepEqual(asr.usage, [{ item: 'fun-asr-realtime', amount: { seconds: 1 }, cost: 0.00033 }]);
  first.emit('message', sentence('前一次的', true));
  last().begin();
  last().emit('message', sentence('这一次的', true));
  assert.deepEqual(asr.results(), [[1, 2, '这一次的', true]]);
  asr.cancel(2);
});

test('百炼识别服务：未填写密钥(提供的值为空串)时照常登记，不建立连接，记录错误并发布 failed', async t => {
  useFakes(t);
  const noKey = await mountRecognizer(t, asrPlugin,CONFIG, { aliyun: { apiKey: '', domain: DOMAIN } });
  assert.deepEqual(noKey.states, [EMPTY]);
  noKey.begin(1);
  noKey.audio(1);
  noKey.end(1);
  noKey.begin(2);
  assert.deepEqual(noKey.states.slice(1), [{ ...EMPTY, failed: 1 }, { ...EMPTY, failed: 2 }]);
  assert.deepEqual(noKey.logs, ['error bailian api key not set', 'error bailian api key not set']);
  assert.deepEqual([FakeSocket.all.length, noKey.usage], [0, []]);
});

test('百炼识别服务：aliyun 服务没交出设置时加载失败', async t => {
  await assert.rejects(mountRecognizer(t, asrPlugin,CONFIG), { message: 'service "aliyun" exposes no settings' });
  // 别的服务交出的、组件自己设置里的同名项都不算
  await assert.rejects(mountRecognizer(t, asrPlugin,{ ...CONFIG, apiKey: 'sk-test', domain: '' }, { deepseek: { apiKey: 'sk-test' } }), { message: 'service "aliyun" exposes no settings' });
});

test('百炼识别服务：aliyun 服务交出的设置里没有 domain、没有 apiKey、不是文字、接入域名为空时加载失败', async t => {
  await assert.rejects(mountRecognizer(t, asrPlugin,CONFIG, { aliyun: { apiKey: 'sk-test' } }), { message: 'service "aliyun" does not expose "domain"' });
  await assert.rejects(mountRecognizer(t, asrPlugin,CONFIG, { aliyun: { domain: DOMAIN } }), { message: 'service "aliyun" does not expose "apiKey"' });
  await assert.rejects(mountRecognizer(t, asrPlugin,CONFIG, { aliyun: { apiKey: ['sk-test'], domain: DOMAIN } }), { message: 'service "aliyun" does not expose "apiKey"' });
  await assert.rejects(mountRecognizer(t, asrPlugin,CONFIG, { aliyun: { apiKey: 'sk-test', domain: '' } }), { message: 'bailian endpoint domain not set' });
});

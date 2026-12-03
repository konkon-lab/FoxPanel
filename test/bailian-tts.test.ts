import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, MainContext, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import ttsPlugin from '../components/tts-bailian/src/main.ts';

const CALLER: Caller = { component: 'yanuo.tts', where: 'process' };
const TTS_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
// 一次合成的 SSE：两块音频(ABC、DEF)，计费字符 4
const SSE = 'data:{"output":{"audio":{"data":"QUJD"}},"usage":{"characters":2}}\n\n'
  + 'data:{"output":{"audio":{"data":"REVG"},"finish_reason":"stop"},"usage":{"characters":4}}\n\n';

interface Sent {
  url: string;
  body: unknown;
}

// 换上假的 fetch：记下请求，每次用 reply 给的状态和内容回应
function fakeFetch(t: TestContext, reply: () => { status: number; body: string }): Sent[] {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit = {}) => {
    sent.push({ url, body: init.body });
    const { status, body } = reply();
    return Promise.resolve(new Response(body, { status }));
  });
  return sent;
}

// 百炼合成服务的主进程部分接在假的上下文上：它登记的服务名和发布的状态、总线上发的、记的用量、日志；
// synth 像宿主那样把一次调用交给它登记的实现
function mount(config: Record<string, unknown>) {
  let impl: Record<string, (caller: Caller, ...args: unknown[]) => unknown> = {};
  const m = {
    served: [] as [string, unknown][],
    bus: [] as [string, unknown][],
    usage: [] as unknown[],
    logs: [] as string[],
    synth: (text: unknown, caller: Caller = CALLER): Promise<SynthesizedAudio> => (
      Promise.resolve().then(() => impl['synthesize']?.(caller, text)) as Promise<SynthesizedAudio>
    ),
  };
  ttsPlugin.apply({
    id: 'yanuo.tts-bailian',
    config,
    bus: { send: (channel: string, data?: unknown) => { m.bus.push([channel, data]); } },
    relay: {
      serve: (name: string, served: typeof impl) => {
        impl = served;
        return { active: true, watch: () => () => undefined, publish: (state: unknown) => { m.served.push([name, state]); }, close: () => undefined };
      },
    },
    log: (text: string) => { m.logs.push(text); },
    get: (name: string) => (name === 'usage' ? { add: (e: unknown) => { m.usage.push(e); } } : undefined),
  } as unknown as MainContext);
  return m;
}

const CONFIG = { apiKey: 'sk-test', domain: '', model: 'cosyvoice-v3-flash', voice: 'longhua_v3', customVoices: [] };

test('百炼合成服务：登记成 synthesizer，把一句文字合成 mp3 交回去，按接口给的计费字符记用量；第一次合成成功记一行连上的地址', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: SSE }));
  const tts = mount(CONFIG);
  assert.deepEqual(tts.served, [['synthesizer', {}]]);
  const out = await tts.synth('你好');
  assert.deepEqual(sent, [{ url: TTS_URL, body: '{"model":"cosyvoice-v3-flash","input":{"text":"你好","voice":"longhua_v3","format":"mp3","sample_rate":24000}}' }]);
  // 交回去的是普通的 Uint8Array(不是 Buffer)，过进程之间的消息后还是它
  assert.equal(Object.getPrototypeOf(out.audio), Uint8Array.prototype);
  assert.deepEqual([out.mime, Buffer.from(out.audio).toString()], ['audio/mpeg', 'ABCDEF']);
  assert.deepEqual(structuredClone(out), { audio: new Uint8Array([65, 66, 67, 68, 69, 70]), mime: 'audio/mpeg' });
  assert.deepEqual(tts.usage, [{ item: 'cosyvoice-v3-flash', amount: { chars: 4 }, cost: 4 * 1 / 10000 }]);

  await tts.synth('再来');
  assert.deepEqual(tts.logs, ['connected to dashscope.aliyuncs.com']);
  assert.equal(tts.usage.length, 2);
  // 合成的结果不经总线，直接回给调用方
  assert.deepEqual(tts.bus, []);
});

test('百炼合成服务：当前音色是绑定了模型的自定义音色时用它的模型合成和记用量；价格表里没有的模型不算钱', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: SSE }));
  const tts = mount({ ...CONFIG, voice: 'my-voice', customVoices: [{ name: '我的', id: 'my-voice', model: 'my-model' }] });
  await tts.synth('你好');
  assert.match(String(sent[0]?.body), /^\{"model":"my-model","input":\{"text":"你好","voice":"my-voice",/);
  assert.deepEqual(tts.usage, [{ item: 'my-model', amount: { chars: 4 } }]);
});

test('百炼合成服务：接口拒绝、超过字数、不是文字、页面发来的调用、没填密钥时调用失败，不记用量', async t => {
  let status = 200;
  const sent = fakeFetch(t, () => ({ status, body: status === 200 ? SSE : 'busy' }));
  const tts = mount(CONFIG);
  status = 503;
  await assert.rejects(tts.synth('a'), /合成请求被拒绝 503：busy/);
  status = 200;
  await assert.rejects(tts.synth('x'.repeat(501)), /at most 500 chars per sentence/);
  await assert.rejects(tts.synth(5), /参数不对/);
  await assert.rejects(tts.synth('a', { component: 'yanuo.shell-classic', where: 'panel' }), /只收主进程组件的调用/);
  await assert.rejects(tts.synth('a', { component: '', where: 'media' }), /只收主进程组件的调用/);
  assert.deepEqual([sent.length, tts.usage, tts.logs], [1, [], []]);

  const noKey = mount({ ...CONFIG, apiKey: '' });
  await assert.rejects(noKey.synth('a'), /bailian api key not set/);
  assert.equal(sent.length, 1);
});

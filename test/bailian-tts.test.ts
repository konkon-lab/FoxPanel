import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, MainContext, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import ttsPlugin from '../components/bailian/tts/src/main.ts';

const CALLER: Caller = { component: 'yanuo.tts', where: 'process' };
const TTS_URL = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
// 一次合成的 SSE：两块音频(ABC、DEF)，计费字符 4
const SSE = 'data:{"output":{"audio":{"data":"QUJD"}},"usage":{"characters":2}}\n\n'
  + 'data:{"output":{"audio":{"data":"REVG"},"finish_reason":"stop"},"usage":{"characters":4}}\n\n';

interface Sent {
  url: string;
  auth: string | null;   // 请求头 Authorization
  body: unknown;
}

// 换上假的 fetch：记下请求，每次用 reply 给的状态和内容回应
function fakeFetch(t: TestContext, reply: () => { status: number; body: string }): Sent[] {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit = {}) => {
    sent.push({ url, auth: new Headers(init.headers).get('Authorization'), body: init.body });
    const { status, body } = reply();
    return Promise.resolve(new Response(body, { status }));
  });
  return sent;
}

type Exposed = Record<string, Record<string, unknown>>;

// 组件自己的设置
const CONFIG = { model: 'cosyvoice-v3-flash', voice: 'longhua_v3', customVoices: [] };
// 清单 requires 的 aliyun 服务交出的设置：密钥和接入域名
const DOMAIN = 'dashscope.aliyuncs.com';
const EXPOSED: Exposed = { aliyun: { apiKey: 'sk-test', domain: DOMAIN } };

// 百炼合成服务的主进程部分接在假的上下文上：它登记的服务名和发布的状态、总线上发的、记的用量、日志；
// synth 像宿主那样把一次调用交给它登记的实现
function mount(config: Record<string, unknown>, exposed: Exposed = EXPOSED) {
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
    exposed,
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

test('百炼合成服务：登记为 synthesizer，将一句文字合成为 mp3 返回，按接口给出的计费字符记录用量；首次合成成功时记录一行所连接的地址', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: SSE }));
  const tts = mount(CONFIG);
  assert.deepEqual(tts.served, [['synthesizer', {}]]);
  const out = await tts.synth('你好');
  // 密钥是 aliyun 服务交出的那一个
  assert.deepEqual(sent, [{
    url: TTS_URL,
    auth: 'Bearer sk-test',
    body: '{"model":"cosyvoice-v3-flash","input":{"text":"你好","voice":"longhua_v3","format":"mp3","sample_rate":24000}}',
  }]);
  // 返回的是普通 Uint8Array(而非 Buffer)，经进程间消息传递后类型不变
  assert.equal(Object.getPrototypeOf(out.audio), Uint8Array.prototype);
  assert.deepEqual([out.mime, Buffer.from(out.audio).toString()], ['audio/mpeg', 'ABCDEF']);
  assert.deepEqual(structuredClone(out), { audio: new Uint8Array([65, 66, 67, 68, 69, 70]), mime: 'audio/mpeg' });
  assert.deepEqual(tts.usage, [{ item: 'cosyvoice-v3-flash', amount: { chars: 4 }, cost: 4 * 1 / 10000 }]);

  await tts.synth('再来');
  assert.deepEqual(tts.logs, ['connected to dashscope.aliyuncs.com']);
  assert.equal(tts.usage.length, 2);
  // 合成结果不经总线，直接返回调用方
  assert.deepEqual(tts.bus, []);
});

test('百炼合成服务：当前音色为绑定了模型的自定义音色时使用其模型合成并记录用量；价格表中未列出的模型不计费', async t => {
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
  await assert.rejects(tts.synth(5), /参数无效/);
  await assert.rejects(tts.synth('a', { component: 'yanuo.shell-classic', where: 'panel' }), /仅接受主进程组件的调用/);
  await assert.rejects(tts.synth('a', { component: '', where: 'media' }), /仅接受主进程组件的调用/);
  assert.deepEqual([sent.length, tts.usage, tts.logs], [1, [], []]);

  // 未填写的密钥提供为空串：照常登记，调用时失败
  const noKey = mount(CONFIG, { aliyun: { apiKey: '', domain: DOMAIN } });
  assert.deepEqual(noKey.served, [['synthesizer', {}]]);
  await assert.rejects(noKey.synth('a'), /bailian api key not set/);
  assert.equal(sent.length, 1);
});

test('百炼合成服务：接入域名照 aliyun 服务交出的设置', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: SSE }));
  const tts = mount(CONFIG, { aliyun: { apiKey: 'sk-other', domain: 'dashscope-intl.aliyuncs.com' } });
  await tts.synth('你好');
  assert.deepEqual([sent[0]?.url, sent[0]?.auth], ['https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer', 'Bearer sk-other']);
  assert.deepEqual(tts.logs, ['connected to dashscope-intl.aliyuncs.com']);
});

test('百炼合成服务：aliyun 服务没交出设置时加载失败', () => {
  assert.throws(() => mount(CONFIG, {}), { message: 'service "aliyun" exposes no settings' });
  // 别的服务交出的、组件自己设置里的同名项都不算
  assert.throws(() => mount({ ...CONFIG, apiKey: 'sk-test', domain: '' }, { deepseek: { apiKey: 'sk-test' } }), { message: 'service "aliyun" exposes no settings' });
});

test('百炼合成服务：aliyun 服务交出的设置里没有 domain、没有 apiKey、不是文字、接入域名为空时加载失败', () => {
  assert.throws(() => mount(CONFIG, { aliyun: { apiKey: 'sk-test' } }), { message: 'service "aliyun" does not expose "domain"' });
  assert.throws(() => mount(CONFIG, { aliyun: { domain: DOMAIN } }), { message: 'service "aliyun" does not expose "apiKey"' });
  assert.throws(() => mount(CONFIG, { aliyun: { apiKey: 5, domain: DOMAIN } }), { message: 'service "aliyun" does not expose "apiKey"' });
  assert.throws(() => mount(CONFIG, { aliyun: { apiKey: 'sk-test', domain: '' } }), { message: 'bailian endpoint domain not set' });
});

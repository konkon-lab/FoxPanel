import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import mtPlugin from '../components/bailian/mt/src/main.ts';
import { needsOf, parseManifest } from '../src/shared/manifest.ts';

const CALLER: Caller = { component: 'yanuo.mt', where: 'process' };
const MT_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const REPLY = '{"choices":[{"message":{"content":" こんにちは "}}],"usage":{"prompt_tokens":12,"completion_tokens":7}}';
const COST = (12 * 0.7 + 7 * 1.95) / 1e6;   // qwen-mt-flash 的一次 REPLY

interface Sent {
  url: string;
  auth: string | null;   // 请求头 Authorization
  body: unknown;
}

// 替换为模拟的 fetch：记录请求，每次以 reply 给出的状态和内容响应
function fakeFetch(t: TestContext, reply: () => { status: number; body: string }): Sent[] {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit = {}) => {
    sent.push({ url, auth: new Headers(init.headers).get('Authorization'), body: init.body });
    const { status, body } = reply();
    return Promise.resolve(new Response(body, { status }));
  });
  return sent;
}

// 请求体里的目标语言
const targetOf = (sent: Sent): unknown => (JSON.parse(String(sent.body)) as { translation_options?: { target_lang?: unknown } }).translation_options?.target_lang;

type Exposed = Record<string, Record<string, unknown>>;

// 组件自己的设置
const CONFIG = { model: 'qwen-mt-flash' };
// 清单 requires 的 aliyun 服务交出的设置：密钥和接入域名
const DOMAIN = 'dashscope.aliyuncs.com';
const EXPOSED: Exposed = { aliyun: { apiKey: 'sk-test', domain: DOMAIN } };

// 读百炼组合包里一个组件的清单；name 是子文件夹名
const readManifest = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'bailian', name, 'component.json'), 'utf8'));

// 百炼翻译服务的主进程部分挂载于模拟上下文：它登记的服务名和发布的状态、记的用量、日志(不是 info 的带级别)；
// translate 像宿主那样把一次调用交给它登记的实现，prompt 是提示词
function mount(config: Record<string, unknown>, exposed: Exposed = EXPOSED) {
  let impl: Record<string, (caller: Caller, ...args: unknown[]) => unknown> = {};
  const m = {
    served: [] as [string, unknown][],
    usage: [] as unknown[],
    logs: [] as string[],
    translate: (text: unknown, target: unknown, prompt: unknown = '', caller: Caller = CALLER): Promise<unknown> => (
      Promise.resolve().then(() => impl['translate']?.(caller, text, target, prompt))
    ),
  };
  mtPlugin.apply({
    id: 'yanuo.mt-bailian',
    config,
    exposed,
    relay: {
      serve: (name: string, served: typeof impl) => {
        impl = served;
        return { active: true, watch: () => () => undefined, publish: (state: unknown) => { m.served.push([name, state]); }, close: () => undefined };
      },
    },
    log: (text: string, level = 'info') => { m.logs.push(level === 'info' ? text : `${level} ${text}`); },
    get: (name: string) => (name === 'usage' ? { add: (e: unknown) => { m.usage.push(e); } } : undefined),
  } as unknown as MainContext);
  return m;
}

test('百炼翻译服务的清单：提供 translator，设置只有模型，没有仪表盘卡片；名字和翻译组件的一样', () => {
  const r = parseManifest(readManifest('mt'));
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const m = r.manifest;
  assert.deepEqual([m.provides, m.requires, m.enabled], [{ translator: {} }, { aliyun: {}, usage: { optional: true } }, false]);
  assert.deepEqual([m.settings.map(d => d.key), Object.keys(m.contributes ?? {})], [['model'], ['usage']]);
  assert.deepEqual(m.name, { 'zh-Hans': '翻译', 'zh-Hant': '翻譯', ja: '翻訳', en: 'Translation', ko: '번역' });
});

test('阿里云组件的清单：提供 aliyun，密钥和接入域名写了 expose；三个百炼组件的清单 requires 里写着 aliyun，自己的设置里没有这两项', () => {
  const r = parseManifest(readManifest('account'));
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.provides, { aliyun: {} });
  assert.deepEqual(r.manifest.settings.map(d => [d.key, d.type, d.expose]), [['apiKey', 'secret', true], ['domain', 'text', true]]);
  for (const name of ['tts', 'asr', 'mt']) {
    const user = parseManifest(readManifest(name));
    assert.ok(user.ok, name);
    assert.deepEqual(needsOf(user.manifest), ['aliyun'], name);
    assert.deepEqual(user.manifest.settings.filter(d => d.key === 'apiKey' || d.key === 'domain' || d.expose), [], name);
  }
});

test('百炼翻译服务：登记成 translator，请求里的目标语言是标签对应的英文名，译文交回去，按输入、输出 Token 记用量；一次请求最多等 10 秒', async t => {
  const waits: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    waits.push(ms);
    return new AbortController().signal;
  });
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = mount(CONFIG);
  assert.deepEqual(mt.served, [['translator', { prompt: false }]]);
  assert.equal(await mt.translate('你好', 'ja'), 'こんにちは');
  // 密钥是 aliyun 服务交出的那一个
  assert.deepEqual(sent, [{
    url: MT_URL,
    auth: 'Bearer sk-test',
    body: '{"model":"qwen-mt-flash","messages":[{"role":"user","content":"你好"}],"translation_options":{"source_lang":"auto","target_lang":"Japanese"}}',
  }]);
  assert.deepEqual(mt.usage, [{ item: 'qwen-mt-flash', amount: { input: 12, output: 7 }, cost: COST }]);
  assert.deepEqual([mt.logs, waits], [['translated 2 chars to Japanese'], [10_000]]);

  // 同一句再次翻译时仍发送请求、记录用量；其他目标语言
  await mt.translate('你好', 'ja');
  await mt.translate('你好', 'zh-Hans');
  await mt.translate('你好', 'zh-Hant');
  await mt.translate('你好', 'YUE');
  assert.deepEqual(sent.map(targetOf), ['Japanese', 'Japanese', 'Chinese', 'Traditional Chinese', 'Cantonese']);
  assert.equal(mt.usage.length, 5);
});

test('百炼翻译服务：不看提示词，给了提示词的请求和没给的一样', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = mount(CONFIG);
  assert.equal(await mt.translate('你好', 'ja', 'be formal'), 'こんにちは');
  assert.equal(sent[0]?.body, '{"model":"qwen-mt-flash","messages":[{"role":"user","content":"你好"}],"translation_options":{"source_lang":"auto","target_lang":"Japanese"}}');
});

test('百炼翻译服务：价格表中未列出的模型不计费；接入域名依据 aliyun 服务提供的设置', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = mount({ ...CONFIG, model: 'my-model' }, { aliyun: { apiKey: 'sk-other', domain: 'dashscope-intl.aliyuncs.com' } });
  await mt.translate('你好', 'en');
  assert.deepEqual([sent[0]?.url, sent[0]?.auth], ['https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions', 'Bearer sk-other']);
  assert.deepEqual(mt.usage, [{ item: 'my-model', amount: { input: 12, output: 7 } }]);
});

test('百炼翻译服务：无法识别的目标语言、非文字参数、页面发来的调用、未填写密钥时调用失败，不发送请求、不记录用量', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = mount(CONFIG);
  await assert.rejects(mt.translate('你好', 'xx'), /unknown target language: xx/);
  await assert.rejects(mt.translate('你好', 'Japanese'), /unknown target language: Japanese/);
  await assert.rejects(mt.translate('你好', 'ja_JP'), /unknown target language: ja_JP/);
  await assert.rejects(mt.translate('你好', ''), /unknown target language: /);
  await assert.rejects(mt.translate(5, 'ja'), /参数无效/);
  await assert.rejects(mt.translate('你好', undefined), /参数无效/);
  await assert.rejects(mt.translate('你好', 'ja', 5), /参数无效/);
  await assert.rejects(mt.translate('你好', 'ja', '', { component: 'yanuo.shell-classic', where: 'panel' }), /仅接受主进程组件的调用/);
  await assert.rejects(mt.translate('你好', 'ja', '', { component: '', where: 'media' }), /仅接受主进程组件的调用/);
  assert.deepEqual([sent.length, mt.usage, mt.logs], [0, [], []]);

  // 未填写的密钥提供为空串：照常登记，调用时失败
  const noKey = mount(CONFIG, { aliyun: { apiKey: '', domain: DOMAIN } });
  assert.deepEqual(noKey.served, [['translator', { prompt: false }]]);
  await assert.rejects(noKey.translate('你好', 'ja'), /bailian api key not set/);
  assert.deepEqual([sent.length, noKey.usage, noKey.logs], [0, [], ['error bailian api key not set']]);
});

test('百炼翻译服务：aliyun 服务没交出设置时加载失败', () => {
  assert.throws(() => mount(CONFIG, {}), { message: 'service "aliyun" exposes no settings' });
  // 别的服务交出的、组件自己设置里的同名项都不算
  assert.throws(() => mount({ ...CONFIG, apiKey: 'sk-test', domain: '' }, { deepseek: { apiKey: 'sk-test' } }), { message: 'service "aliyun" exposes no settings' });
});

test('百炼翻译服务：aliyun 服务交出的设置里没有 domain、没有 apiKey、不是文字、接入域名为空时加载失败', () => {
  assert.throws(() => mount(CONFIG, { aliyun: { apiKey: 'sk-test' } }), { message: 'service "aliyun" does not expose "domain"' });
  assert.throws(() => mount(CONFIG, { aliyun: { domain: DOMAIN } }), { message: 'service "aliyun" does not expose "apiKey"' });
  assert.throws(() => mount(CONFIG, { aliyun: { apiKey: 'sk-test', domain: null } }), { message: 'service "aliyun" does not expose "domain"' });
  assert.throws(() => mount(CONFIG, { aliyun: { apiKey: 'sk-test', domain: '' } }), { message: 'bailian endpoint domain not set' });
});

test('百炼翻译服务：接口拒绝、没有译文时调用失败并记一行，不记用量', async t => {
  let reply = { status: 401, body: 'denied' };
  const sent = fakeFetch(t, () => reply);
  const mt = mount(CONFIG);
  await assert.rejects(mt.translate('你好', 'ja'), /翻译请求被拒绝 401：denied/);
  reply = { status: 200, body: '{"error":{"message":"Invalid API-key provided."}}' };
  await assert.rejects(mt.translate('你好', 'ja'), /翻译失败：Invalid API-key provided\./);
  assert.deepEqual([sent.length, mt.usage], [2, []]);
  assert.deepEqual(mt.logs, ['warn request failed: 翻译请求被拒绝 401：denied', 'warn request failed: 翻译失败：Invalid API-key provided.']);
});

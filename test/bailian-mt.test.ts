import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import mtPlugin from '../components/mt-bailian/src/main.ts';
import { parseManifest } from '../src/shared/manifest.ts';

const CALLER: Caller = { component: 'yanuo.mt', where: 'process' };
const MT_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const REPLY = '{"choices":[{"message":{"content":" こんにちは "}}],"usage":{"prompt_tokens":12,"completion_tokens":7}}';
const COST = (12 * 0.7 + 7 * 1.95) / 1e6;   // qwen-mt-flash 的一次 REPLY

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

// 请求体里的目标语言
const targetOf = (sent: Sent): unknown => (JSON.parse(String(sent.body)) as { translation_options?: { target_lang?: unknown } }).translation_options?.target_lang;

// 百炼翻译服务的主进程部分接在假的上下文上：它登记的服务名和发布的状态、记的用量、日志(不是 info 的带级别)；
// translate 像宿主那样把一次调用交给它登记的实现
function mount(config: Record<string, unknown>) {
  let impl: Record<string, (caller: Caller, ...args: unknown[]) => unknown> = {};
  const m = {
    served: [] as [string, unknown][],
    usage: [] as unknown[],
    logs: [] as string[],
    translate: (text: unknown, target: unknown, caller: Caller = CALLER): Promise<unknown> => (
      Promise.resolve().then(() => impl['translate']?.(caller, text, target))
    ),
  };
  mtPlugin.apply({
    id: 'yanuo.mt-bailian',
    config,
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

const CONFIG = { apiKey: 'sk-test', domain: '', model: 'qwen-mt-flash' };

test('百炼翻译服务的清单：提供 translator，设置只有模型，没有仪表盘卡片；名字带(百炼)', () => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'mt-bailian', 'component.json'), 'utf8'));
  const r = parseManifest(raw);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const m = r.manifest;
  assert.deepEqual([m.provides, m.requires, m.uses, m.enabled], [['translator'], ['aliyun'], ['usage'], false]);
  assert.deepEqual([m.settings.map(d => d.key), m.dashboard], [['model'], undefined]);
  assert.deepEqual(m.name, { 'zh-Hans': '翻译(百炼)', 'zh-Hant': '翻譯(百煉)', ja: '翻訳(Bailian)', en: 'Translation (Bailian)', ko: '번역(Bailian)' });
});

test('百炼翻译服务：登记成 translator，请求里的目标语言是标签对应的英文名，译文交回去，按输入、输出 Token 记用量；一次请求最多等 10 秒', async t => {
  const waits: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    waits.push(ms);
    return new AbortController().signal;
  });
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = mount(CONFIG);
  assert.deepEqual(mt.served, [['translator', {}]]);
  assert.equal(await mt.translate('你好', 'ja'), 'こんにちは');
  assert.deepEqual(sent, [{
    url: MT_URL,
    body: '{"model":"qwen-mt-flash","messages":[{"role":"user","content":"你好"}],"translation_options":{"source_lang":"auto","target_lang":"Japanese"}}',
  }]);
  assert.deepEqual(mt.usage, [{ item: 'qwen-mt-flash', amount: { input: 12, output: 7 }, cost: COST }]);
  assert.deepEqual([mt.logs, waits], [['translated 2 chars to Japanese'], [10_000]]);

  // 同一句再来一次照样发请求、记用量；别的目标语言
  await mt.translate('你好', 'ja');
  await mt.translate('你好', 'zh-Hans');
  await mt.translate('你好', 'zh-Hant');
  await mt.translate('你好', 'YUE');
  assert.deepEqual(sent.map(targetOf), ['Japanese', 'Japanese', 'Chinese', 'Traditional Chinese', 'Cantonese']);
  assert.equal(mt.usage.length, 5);
});

test('百炼翻译服务：价格表里没有的模型不算钱；接入域名照设置', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = mount({ ...CONFIG, domain: 'dashscope-intl.aliyuncs.com', model: 'my-model' });
  await mt.translate('你好', 'en');
  assert.equal(sent[0]?.url, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions');
  assert.deepEqual(mt.usage, [{ item: 'my-model', amount: { input: 12, output: 7 } }]);
});

test('百炼翻译服务：认不出的目标语言、不是文字的参数、页面发来的调用、没填密钥时调用失败，不发请求、不记用量', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = mount(CONFIG);
  await assert.rejects(mt.translate('你好', 'xx'), /unknown target language: xx/);
  await assert.rejects(mt.translate('你好', 'Japanese'), /unknown target language: Japanese/);
  await assert.rejects(mt.translate('你好', 'ja_JP'), /unknown target language: ja_JP/);
  await assert.rejects(mt.translate('你好', ''), /unknown target language: /);
  await assert.rejects(mt.translate(5, 'ja'), /参数不对/);
  await assert.rejects(mt.translate('你好', undefined), /参数不对/);
  await assert.rejects(mt.translate('你好', 'ja', { component: 'yanuo.shell-classic', where: 'panel' }), /只收主进程组件的调用/);
  await assert.rejects(mt.translate('你好', 'ja', { component: '', where: 'media' }), /只收主进程组件的调用/);
  assert.deepEqual([sent.length, mt.usage, mt.logs], [0, [], []]);

  const noKey = mount({ ...CONFIG, apiKey: '' });
  assert.deepEqual(noKey.served, [['translator', {}]]);
  await assert.rejects(noKey.translate('你好', 'ja'), /bailian api key not set/);
  assert.deepEqual([sent.length, noKey.usage, noKey.logs], [0, [], ['error bailian api key not set']]);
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

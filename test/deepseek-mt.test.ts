import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { systemPrompt } from '../components/deepseek/shared/translate.ts';
import mtPlugin from '../components/deepseek/mt/src/main.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { bailianExposed, deepseekExposed, fakeFetch, mountProvider, type Sent } from './cloud-service.ts';

const CHAT_URL = 'https://api.deepseek.com/chat/completions';
const REPLY = '{"choices":[{"message":{"content":" こんにちは \\n"}}],"usage":{"prompt_tokens":80,"prompt_cache_hit_tokens":64,"prompt_cache_miss_tokens":16,"completion_tokens":7}}';
const PEAK = new Date('2026-12-03T02:30:00Z');   // 北京时间周四 10:30，高峰时段
const IDLE = new Date('2026-12-03T04:30:00Z');   // 北京时间周四 12:30，空闲时段
const COST = (64 * 0.04 + 16 * 2 + 7 * 8) / 1e6;   // deepseek-flash 在高峰时段的一次 REPLY

// 请求体里的系统提示
const promptOf = (sent: Sent): unknown => (JSON.parse(String(sent.body)) as { messages?: { content?: unknown }[] }).messages?.[0]?.content;

// 组件自己的设置
const CONFIG = { model: 'deepseek-flash' };

const mount = (t: TestContext, config: Record<string, unknown>, exposed = deepseekExposed()) => mountProvider(t, mtPlugin, config, exposed);

test('DeepSeek 翻译服务的清单：提供 translator，设置只有模型，没有仪表盘卡片', () => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'deepseek', 'mt', 'component.json'), 'utf8'));
  const r = parseManifest(raw);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const m = r.manifest;
  assert.deepEqual([m.provides, m.requires, m.enabled], [{ translator: {} }, { deepseek: {}, usage: { optional: true } }, false]);
  assert.deepEqual([m.settings.map(d => d.key), Object.keys(m.contributes)], [['model'], ['usage']]);
});

test('DeepSeek 翻译服务：登记成 translator，系统提示里的目标语言是标签对应的英文名，返回译文；用量按输入、输出 Token，费用按高峰时段的价；一次请求最多等 10 秒', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: PEAK });
  const waits: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    waits.push(ms);
    return new AbortController().signal;
  });
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = await mount(t, CONFIG);
  assert.deepEqual(mt.served, [['translator', { prompt: true }]]);
  assert.equal(await mt.translate('你好', 'ja'), 'こんにちは');
  // 密钥为 deepseek 服务提供的密钥
  assert.deepEqual(sent, [{
    url: CHAT_URL,
    method: 'POST',
    headers: { Authorization: 'Bearer sk-test', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-flash',
      messages: [{ role: 'system', content: systemPrompt('Japanese', '') }, { role: 'user', content: '你好' }],
      thinking: { type: 'disabled' },
      max_tokens: 1024,
    }),
  }]);
  assert.deepEqual(mt.usage, [{ item: 'deepseek-flash', amount: { input: 80, output: 7 }, cost: COST }]);
  assert.deepEqual([mt.logs, waits], [['translated 2 chars to Japanese'], [10_000]]);

  // 同一句再次调用时仍发送请求、记用量；别的目标语言
  await mt.translate('你好', 'ja');
  await mt.translate('你好', 'zh-Hans');
  await mt.translate('你好', 'zh-Hant');
  await mt.translate('你好', 'KO');
  assert.deepEqual(sent.map(promptOf), ['Japanese', 'Japanese', 'Chinese', 'Traditional Chinese', 'Korean'].map(name => systemPrompt(name, '')));
  assert.equal(mt.usage.length, 5);

  const custom = await mount(t, { ...CONFIG, model: 'my-model' });
  await custom.translate('你好', 'en');
  assert.deepEqual(custom.usage, [{ item: 'my-model', amount: { input: 80, output: 7 } }]);
});

test('DeepSeek 翻译服务：提示词去掉首尾空白后写进系统提示，用量照记；空的、只有空白的提示词和没有一样', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: PEAK });
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = await mount(t, CONFIG);
  assert.equal(await mt.translate('你好', 'ja', '  Keep names in romaji. \n'), 'こんにちは');
  assert.equal(promptOf(sent[0] ?? assert.fail('没发请求')), systemPrompt('Japanese', 'Keep names in romaji.'));
  assert.deepEqual(mt.usage, [{ item: 'deepseek-flash', amount: { input: 80, output: 7 }, cost: COST }]);
  assert.deepEqual(mt.logs, ['translated 2 chars to Japanese']);

  await mt.translate('你好', 'ja', '');
  await mt.translate('你好', 'ja', ' \n ');
  const plain = JSON.stringify({
    model: 'deepseek-flash',
    messages: [{ role: 'system', content: systemPrompt('Japanese', '') }, { role: 'user', content: '你好' }],
    thinking: { type: 'disabled' },
    max_tokens: 1024,
  });
  assert.deepEqual([sent[1]?.body, sent[2]?.body], [plain, plain]);
});

test('DeepSeek 翻译服务：费用按发请求时的时段算，回应到的时候是另一个时段也一样', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: PEAK });
  // 回应之前把时钟拨到 answered
  let answered = IDLE;
  fakeFetch(t, () => {
    t.mock.timers.setTime(answered.getTime());
    return { status: 200, body: REPLY };
  });
  const mt = await mount(t, CONFIG);
  await mt.translate('你好', 'ja');
  assert.equal(Date.now(), IDLE.getTime());
  answered = PEAK;
  await mt.translate('你好', 'ja');
  assert.equal(Date.now(), PEAK.getTime());
  assert.deepEqual(mt.usage.map(u => (u as { cost?: unknown }).cost), [COST, COST / 2]);
});

test('DeepSeek 翻译服务：认不出的目标语言、不是文字的参数、页面发来的调用、没填密钥时调用失败，不发请求、不记用量', async t => {
  const sent = fakeFetch(t, () => ({ status: 200, body: REPLY }));
  const mt = await mount(t, CONFIG);
  await assert.rejects(mt.translate('你好', 'xx'), /unknown target language: xx/);
  await assert.rejects(mt.translate('你好', 'Japanese'), /unknown target language: Japanese/);
  await assert.rejects(mt.translate('你好', 'ja JP'), /unknown target language: ja JP/);
  await assert.rejects(mt.translate(['你好'], 'ja'), /参数无效/);
  await assert.rejects(mt.translate('你好', 5), /参数无效/);
  await assert.rejects(mt.translate('你好', 'ja', 5), /参数无效/);
  await assert.rejects(mt.translate('你好', 'ja', '', { component: 'yanuo.shell-classic', where: 'panel' }), /仅接受主进程组件的调用/);
  await assert.rejects(mt.translate('你好', 'ja', '', { component: '', where: 'media' }), /仅接受主进程组件的调用/);
  assert.deepEqual([sent.length, mt.usage, mt.logs], [0, [], []]);

  // 未填写的密钥以空串提供：正常登记，调用时失败
  const noKey = await mount(t, CONFIG, deepseekExposed(''));
  assert.deepEqual(noKey.served, [['translator', { prompt: true }]]);
  await assert.rejects(noKey.translate('你好', 'ja'), /deepseek api key not set/);
  assert.deepEqual([sent.length, noKey.usage, noKey.logs], [0, [], ['error deepseek api key not set']]);
});

test('DeepSeek 翻译服务：deepseek 服务没交出设置、交出的设置里没有 apiKey 时加载失败', async t => {
  await assert.rejects(mount(t, CONFIG, {}), { message: 'service "deepseek" exposes no settings' });
  // 别的服务交出的、组件自己设置里的同名项都不算
  await assert.rejects(mount(t, { ...CONFIG, apiKey: 'sk-test' }, bailianExposed()), { message: 'service "deepseek" exposes no settings' });
  await assert.rejects(mount(t, CONFIG, { deepseek: {} }), { message: 'service "deepseek" does not expose "apiKey"' });
  await assert.rejects(mount(t, CONFIG, { deepseek: { apiKey: 5 } }), { message: 'service "deepseek" does not expose "apiKey"' });
});

test('DeepSeek 翻译服务：接口拒绝、没有译文时调用失败并记一行，不记用量', async t => {
  let reply = { status: 429, body: 'busy' };
  const sent = fakeFetch(t, () => reply);
  const mt = await mount(t, CONFIG);
  await assert.rejects(mt.translate('你好', 'ja'), /翻译请求被拒绝 429：busy/);
  reply = { status: 200, body: '{"choices":[{"message":{"content":"  "}}]}' };
  await assert.rejects(mt.translate('你好', 'ja'), /翻译失败：/);
  assert.deepEqual([sent.length, mt.usage], [2, []]);
  assert.deepEqual(mt.logs, [
    'warn request failed: 翻译请求被拒绝 429：busy',
    'warn request failed: 翻译失败：{"choices":[{"message":{"content":"  "}}]}',
  ]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import { SETTLE_MS } from '../components/_shared/chosen.ts';
import mtPlugin from '../components/mt/src/main.ts';
import { parseManifest, shapeOf } from '../src/shared/manifest.ts';

const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const LOCALES = ['en', 'ja', 'ko', 'zh-Hans', 'zh-Hant'];

// 一个翻译服务：组件 id 和它发布的状态(null = 登记了还没发布)
interface Provider {
  component: string;
  state: object | null;
}

const A: Provider = { component: 'a.mt', state: { prompt: false } };
const B: Provider = { component: 'b.mt', state: { prompt: false } };

type Impl = Record<string, (caller: Caller, ...args: unknown[]) => unknown>;

// 翻译组件的主进程部分运行于模拟上下文：provider 是设置里选用的翻译服务，target 是目标语言；翻译服务列表通过 list 更新(与宿主相同地调用回调)，
// 对它们的调用记在 calls 里(提供方、方法名、原文、目标语言、提示词)、结果由 answer 给；组件对 translation 的登记记在 open(登记着的实现)、served(每次登记发布的状态)、closed(撤销登记的次数)里，
// translate 像宿主那样把一次调用交给登记着的实现；ctx.effect 的函数仅调用一次，不保留卸载时的清理函数
function mount(provider: string, target = 'ja') {
  const watchers = new Set<(list: readonly Provider[]) => void>();
  const m = {
    providers: [] as Provider[],
    options: undefined as unknown,         // 取全部提供方的把手时给的选项
    open: [] as Impl[],
    served: [] as [string, unknown][],
    closed: 0,
    logs: [] as string[],
    calls: [] as unknown[][],
    answer: (to: string, text: string, lang: string): unknown => `${to}:${text}>${lang}`,
    list: (providers: Provider[]): void => {
      m.providers = providers;
      for (const fn of [...watchers]) fn(providers);
    },
    translate: (text: string): Promise<unknown> => Promise.resolve().then(() => {
      const impl = m.open[0] ?? assert.fail('没登记成 translation');
      return impl['translate']?.(CALLER, text);
    }),
  };
  const ctx = {
    id: 'yanuo.mt',
    config: { provider, target },
    relay: {
      every: (name: string, options?: unknown) => {
        assert.equal(name, 'translator');
        m.options = options;
        return {
          get list() { return m.providers; },
          watch: (fn: (list: readonly Provider[]) => void) => {
            watchers.add(fn);
            return () => { watchers.delete(fn); };
          },
          call: (to: string, method: string, text: string, lang: string, prompt: string) => {
            m.calls.push([to, method, text, lang, prompt]);
            return Promise.resolve().then(() => m.answer(to, text, lang));
          },
          tell: () => assert.fail('翻译要等结果'),
        };
      },
      serve: (name: string, impl: Impl) => {
        assert.equal(name, 'translation');
        m.open.push(impl);
        return {
          active: true,
          watch: () => () => undefined,
          publish: (state: unknown) => { m.served.push([name, state]); },
          close: () => {
            const at = m.open.indexOf(impl);
            if (at < 0) return;
            m.open.splice(at, 1);
            m.closed++;
          },
        };
      },
    },
    log: (text: string) => { m.logs.push(text); },
    effect: (make: () => unknown) => { make(); },
  };
  mtPlugin.apply(ctx as unknown as MainContext);
  return m;
}

test('翻译的清单：所选翻译服务为一个 provider 设置项，服务为 translator；目标语言是十个语言标签，各有五种语言的说明；安装后默认停用', () => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'mt', 'component.json'), 'utf8'));
  const r = parseManifest(raw);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const m = r.manifest;
  assert.deepEqual([m.id, shapeOf(m).form, m.version, m.enabled, m.main, m.window, m.media], ['yanuo.mt', 'service', '1.0.3', false, 'main.js', undefined, undefined]);
  assert.deepEqual([m.provides, m.requires, m.uses], [['translation'], undefined, ['translator']]);
  assert.deepEqual(m.settings.map(d => d.key), ['provider', 'target']);
  const provider = m.settings.find(d => d.key === 'provider');
  assert.deepEqual([provider?.type, provider?.type === 'provider' && provider.service], ['provider', 'translator']);
  const target = m.settings.find(d => d.key === 'target');
  assert.ok(target?.type === 'select');
  assert.deepEqual([target.default, target.custom], ['ja', undefined]);
  assert.deepEqual(target.options.map(o => o.value), ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'yue', 'fr', 'de', 'es', 'ru']);
  for (const o of target.options) assert.deepEqual(typeof o.label === 'object' && Object.keys(o.label).sort(), LOCALES, o.value);
  assert.deepEqual([m.dashboard?.keys, m.dashboard?.area, m.dashboard?.order, typeof m.dashboard?.toggle], [['provider', 'target'], 'right', 10, 'object']);
});

test('翻译：未选翻译服务时不登记，仅记录一条日志；所选翻译服务已登记但未发布状态时也不登记，不改用其他服务，加载后超时仍未就绪时记录一条日志', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const none = mount('');
  assert.equal(none.options, undefined);
  none.list([A, B]);
  await settle();
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual([none.open.length, none.served, none.calls, none.logs], [0, [], [], ['no translator is selected']]);

  const mt = mount('b.mt');
  mt.list([A, { component: 'b.mt', state: null }]);
  assert.deepEqual([mt.open.length, mt.logs], [0, []]);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual([mt.open.length, mt.served, mt.calls, mt.logs], [0, [], [], ['b.mt is not running']]);
  // 所选服务发布状态后：完成登记；状态消失后：撤销登记
  mt.list([A, B]);
  assert.deepEqual([mt.open.length, mt.served, mt.closed], [1, [['translation', {}]], 0]);
  mt.list([A]);
  assert.deepEqual([mt.open.length, mt.closed, mt.logs], [0, 1, ['b.mt is not running', 'using b.mt', 'b.mt stopped']]);
});

test('翻译：将语句连同目标语言交给所选的翻译服务，原文和译文均移除首尾空白；空白内容不翻译', async () => {
  const mt = mount('b.mt', 'zh-Hant');
  mt.list([A, B]);
  assert.equal(await mt.translate(' 你好 \n'), 'b.mt:你好>zh-Hant');
  assert.deepEqual(mt.calls, [['b.mt', 'translate', '你好', 'zh-Hant', '']]);
  mt.answer = () => '  こんにちは \n';
  assert.equal(await mt.translate('hi'), 'こんにちは');
  assert.equal(await mt.translate(''), '');
  assert.equal(await mt.translate(' \n '), '');
  assert.equal(mt.calls.length, 2);
  assert.deepEqual(mt.logs, ['using b.mt']);
});

test('翻译：给翻译服务的提示词始终为空，与所选服务状态内容无关；状态为空的服务同样视为已就绪', async () => {
  for (const state of [{ prompt: true }, { prompt: false }, {}]) {
    const mt = mount('a.mt');
    mt.list([{ component: 'a.mt', state }]);
    assert.equal(await mt.translate('你好'), 'a.mt:你好>ja', JSON.stringify(state));
    assert.deepEqual(mt.calls, [['a.mt', 'translate', '你好', 'ja', '']]);
    assert.deepEqual(mt.logs, ['using a.mt']);
  }
});

test('翻译：翻译过的句子用缓存里的译文，不调翻译服务；同一语句翻译期间再次请求时仅调用一次，两次请求获得相同译文', async () => {
  const mt = mount('a.mt');
  mt.list([A]);
  assert.equal(await mt.translate('你好'), 'a.mt:你好>ja');
  assert.equal(await mt.translate('  你好 '), 'a.mt:你好>ja');
  assert.equal(await mt.translate('再见'), 'a.mt:再见>ja');
  assert.deepEqual(mt.calls.map(c => c[2]), ['你好', '再见']);

  const waiting: ((text: string) => void)[] = [];
  mt.answer = () => new Promise(resolve => { waiting.push(resolve); });
  const first = mt.translate('慢');
  const second = mt.translate(' 慢 ');
  await settle();
  assert.deepEqual([mt.calls.map(c => c[2]), waiting.length], [['你好', '再见', '慢'], 1]);
  waiting[0]?.('slow');
  assert.deepEqual([await first, await second, await mt.translate('慢')], ['slow', 'slow', 'slow']);
  assert.equal(mt.calls.length, 3);
});

test('翻译：仅保留最近 50 句，按写入先后淘汰最早的条目；命中缓存不视为重新写入', async () => {
  const mt = mount('a.mt');
  mt.list([A]);
  for (let i = 0; i <= 50; i++) await mt.translate(`s${i}`);
  assert.equal(mt.calls.length, 51);
  await mt.translate('s50');
  await mt.translate('s1');
  assert.equal(mt.calls.length, 51);
  await mt.translate('s0');
  assert.equal(mt.calls.length, 52);
  // 写入 s0 时淘汰的是刚使用过的 s1，s2 仍保留
  await mt.translate('s2');
  assert.equal(mt.calls.length, 52);
  await mt.translate('s1');
  assert.deepEqual(mt.calls.slice(51).map(c => c[2]), ['s0', 's1']);
});

test('翻译：翻译服务出错时调用失败，这一句不留在缓存里，下一次重新翻译', async () => {
  const mt = mount('a.mt');
  mt.list([A]);
  mt.answer = () => { throw new Error('api key not set'); };
  await assert.rejects(mt.translate('你好'), /api key not set/);
  await assert.rejects(mt.translate('你好'), /api key not set/);
  mt.answer = () => 'こんにちは';
  assert.equal(await mt.translate('你好'), 'こんにちは');
  assert.equal(await mt.translate('你好'), 'こんにちは');
  assert.equal(mt.calls.length, 3);
});

test('翻译：翻译服务返回的不是非空文字时视为失败，不写入缓存', async () => {
  const mt = mount('a.mt');
  mt.list([A]);
  const answers: unknown[] = [undefined, null, 5, '', ' \n ', { text: 'こんにちは' }, ['こんにちは']];
  for (const answer of answers) {
    mt.answer = () => answer;
    await assert.rejects(mt.translate('你好'), /a\.mt returned something other than text/, JSON.stringify(answer));
  }
  mt.answer = () => 'こんにちは';
  assert.equal(await mt.translate('你好'), 'こんにちは');
  assert.equal(mt.calls.length, answers.length + 1);
});

test('翻译：翻译服务 12 秒内未响应视为失败，不写入缓存；此后到达的结果和失败均忽略，也不产生未处理的 rejection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown): void => { unhandled.push(e); };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => { process.off('unhandledRejection', onUnhandled); });

  const mt = mount('a.mt');
  mt.list([A]);
  const late: { resolve(text: string): void; reject(e: Error): void }[] = [];
  mt.answer = () => new Promise((resolve, reject) => { late.push({ resolve, reject }); });
  let done = 0;
  const watch = (work: Promise<unknown>): Promise<unknown> => {
    void work.then(() => { done++; }, () => { done++; });
    return work;
  };
  const first = watch(mt.translate('慢'));
  const second = watch(mt.translate('也慢'));
  await settle();
  t.mock.timers.tick(11_999);
  await settle();
  assert.equal(done, 0);
  t.mock.timers.tick(1);
  await assert.rejects(first, /a\.mt did not answer in 12s/);
  await assert.rejects(second, /a\.mt did not answer in 12s/);

  // 通道延迟返回的失败和结果
  late[0]?.reject(new Error('调用 translator.translate 超时'));
  late[1]?.resolve('late');
  await settle();
  assert.deepEqual(unhandled, []);
  mt.answer = (_to, text) => `<${text}>`;
  assert.deepEqual([await mt.translate('慢'), await mt.translate('也慢')], ['<慢>', '<也慢>']);
  assert.equal(mt.calls.length, 4);
});

test('翻译：所选翻译服务停止时清空缓存，恢复后重新翻译相同语句；停止前仍在翻译的语句的译文不写入缓存', async () => {
  const mt = mount('a.mt');
  mt.list([A]);
  assert.equal(await mt.translate('你好'), 'a.mt:你好>ja');
  const waiting: ((text: string) => void)[] = [];
  mt.answer = () => new Promise(resolve => { waiting.push(resolve); });
  const pending = mt.translate('慢');
  await settle();

  mt.list([B]);
  assert.deepEqual([mt.open.length, mt.closed], [0, 1]);
  mt.list([A, B]);
  assert.deepEqual([mt.open.length, mt.served.length], [1, 2]);
  waiting[0]?.('old');
  assert.equal(await pending, 'old');

  mt.answer = (_to, text) => `new ${text}`;
  assert.deepEqual([await mt.translate('你好'), await mt.translate('慢')], ['new 你好', 'new 慢']);
  assert.deepEqual(mt.calls.map(c => c[2]), ['你好', '慢', '你好', '慢']);
  assert.deepEqual(mt.logs, ['using a.mt', 'a.mt stopped', 'using a.mt']);
});

test('翻译：停止前进行中的翻译此后才失败(翻译服务出错或等满 12 秒)时，仅该次调用失败，重新翻译的同一语句保留在缓存中', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mt = mount('a.mt');
  mt.list([A]);
  const asked: { resolve(text: string): void; reject(e: Error): void }[] = [];
  mt.answer = () => new Promise((resolve, reject) => { asked.push({ resolve, reject }); });
  const broken = mt.translate('坏');
  const slow = mt.translate('慢');
  await settle();
  t.mock.timers.tick(6000);

  // 所选翻译服务停止后恢复，两条语句各再请求一次：各发送第二个请求
  mt.list([B]);
  mt.list([A, B]);
  const brokenAgain = mt.translate('坏');
  const slowAgain = mt.translate('慢');
  await settle();
  assert.deepEqual(mt.calls.map(c => c[2]), ['坏', '慢', '坏', '慢']);

  // 第二次翻译好了之后，前一次才出错
  asked[2]?.resolve('fixed');
  assert.equal(await brokenAgain, 'fixed');
  asked[0]?.reject(new Error('late failure'));
  await assert.rejects(broken, /late failure/);

  // 第二次还在翻译时，前一次等满 12 秒
  t.mock.timers.tick(6000);
  await assert.rejects(slow, /a\.mt did not answer in 12s/);
  await settle();
  asked[3]?.resolve('slow');
  assert.equal(await slowAgain, 'slow');

  mt.answer = (_to, text) => `third ${text}`;
  assert.deepEqual([await mt.translate('坏'), await mt.translate('慢')], ['fixed', 'slow']);
  assert.equal(mt.calls.length, 4);
});

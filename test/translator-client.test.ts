import test from 'node:test';
import assert from 'node:assert/strict';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import { serveTranslator } from '../components/_shared/translation.ts';
import { ANSWER_MS, chosenTranslator, translatorClient, translatorState } from '../components/_shared/translator-client.ts';

const CALLER: Caller = { component: 'x.user', where: 'process' };
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

type Impl = Record<string, (caller: Caller, ...args: unknown[]) => unknown>;

// serveTranslator 运行在模拟上下文上：登记的服务名和发布的状态记录于 served，传给实现的参数记录于 got；
// call 按宿主的方式将一次调用转交给已登记的实现(args 为调用方传入的参数，个数与传入一致)
function serve(prompt: boolean) {
  let impl: Impl = {};
  const s = {
    served: [] as [string, unknown][],
    got: [] as unknown[][],
    call: (caller: Caller, ...args: unknown[]): Promise<unknown> => Promise.resolve().then(() => impl['translate']?.(caller, ...args)),
  };
  const ctx = {
    relay: {
      serve: (name: string, served: Impl) => {
        impl = served;
        return { active: true, watch: () => () => undefined, publish: (state: unknown) => { s.served.push([name, state]); }, close: () => undefined };
      },
    },
  };
  serveTranslator(ctx as unknown as MainContext, {
    prompt,
    translate: (text, target, asked) => {
      s.got.push([text, target, asked]);
      return `<${text}>`;
    },
  });
  return s;
}

test('翻译服务的提供侧：登记成 translator，发布的状态标明提示词是否可用', () => {
  assert.deepEqual(serve(true).served, [['translator', { prompt: true }]]);
  assert.deepEqual(serve(false).served, [['translator', { prompt: false }]]);
});

test('翻译服务的提供侧：提示词去掉首尾空白后交给实现；页面发的调用、不是文字的参数、未提供提示词的调用返回失败', async () => {
  const s = serve(true);
  assert.equal(await s.call(CALLER, ' 你好 ', 'ja', '  be brief \n'), '< 你好 >');
  assert.equal(await s.call(CALLER, '你好', 'ja', '  '), '<你好>');
  assert.equal(await s.call(CALLER, '你好', 'ja', ''), '<你好>');
  assert.deepEqual(s.got, [[' 你好 ', 'ja', 'be brief'], ['你好', 'ja', ''], ['你好', 'ja', '']]);

  await assert.rejects(s.call({ component: 'x.panel', where: 'panel' }, '你好', 'ja', ''), /仅接受主进程组件的调用/);
  await assert.rejects(s.call({ component: '', where: 'media' }, '你好', 'ja', ''), /仅接受主进程组件的调用/);
  await assert.rejects(s.call(CALLER, 5, 'ja', ''), /参数无效/);
  await assert.rejects(s.call(CALLER, '你好', null, ''), /参数无效/);
  await assert.rejects(s.call(CALLER, '你好', 'ja', 5), /参数无效/);
  await assert.rejects(s.call(CALLER, '你好', 'ja', ['be brief']), /参数无效/);
  await assert.rejects(s.call(CALLER, '你好', 'ja'), /参数无效/);
  assert.equal(s.got.length, 3);
});

// translatorClient 运行在模拟翻译服务上：发出的调用记录于 calls(原文、目标语言、提示词)，结果由 answer 提供
function client(size: number, id = 'a.mt') {
  const fake = {
    calls: [] as string[][],
    answer: (text: string, target: string, prompt: string): unknown => `${text}>${target}${prompt && `|${prompt}`}`,
  };
  const made = translatorClient({
    id: () => id,
    call: (text, target, prompt) => {
      fake.calls.push([text, target, prompt]);
      return Promise.resolve().then(() => fake.answer(text, target, prompt));
    },
  }, size);
  return Object.assign(fake, made);
}

test('翻译服务的使用侧：原文、提示词、译文都去掉首尾空白；空白原文不翻译，结果为空串', async () => {
  const c = client(10);
  assert.equal(await c.translate(' 你好 \n', 'ja', '  be brief \n'), '你好>ja|be brief');
  assert.deepEqual(c.calls, [['你好', 'ja', 'be brief']]);
  c.answer = () => '  こんにちは \n';
  assert.equal(await c.translate('hi', 'ja', ''), 'こんにちは');
  assert.equal(c.translate('', 'ja', 'be brief'), '');
  assert.equal(c.translate(' \n ', 'ja', ''), '');
  assert.equal(c.calls.length, 2);
});

test('翻译服务的使用侧：目标语言、提示词、原文都一样才用缓存里的译文；翻译进行中再次收到相同请求时仅调用一次', async () => {
  const c = client(10);
  assert.equal(await c.translate('你好', 'ja', ''), '你好>ja');
  assert.equal(await c.translate('你好', 'en', ''), '你好>en');
  assert.equal(await c.translate('你好', 'ja', 'be brief'), '你好>ja|be brief');
  assert.equal(await c.translate('你好', 'ja', 'be formal'), '你好>ja|be formal');
  assert.equal(c.calls.length, 4);
  assert.equal(await c.translate(' 你好 ', 'ja', ''), '你好>ja');
  assert.equal(await c.translate('你好', 'ja', ' be brief '), '你好>ja|be brief');
  assert.equal(c.calls.length, 4);

  const waiting: ((text: string) => void)[] = [];
  c.answer = () => new Promise(resolve => { waiting.push(resolve); });
  const first = c.translate('慢', 'ja', '');
  const second = c.translate(' 慢 ', 'ja', ' ');
  await settle();
  assert.equal(waiting.length, 1);
  waiting[0]?.('slow');
  assert.deepEqual([await first, await second, await c.translate('慢', 'ja', '')], ['slow', 'slow', 'slow']);
  assert.equal(c.calls.length, 5);
});

test('翻译服务的使用侧：提示词和原文里有换行时不会算成同一条', async () => {
  const c = client(10);
  assert.equal(await c.translate('b\nc', 'ja', 'a'), 'b\nc>ja|a');
  assert.equal(await c.translate('c', 'ja', 'a\nb'), 'c>ja|a\nb');
  assert.deepEqual(c.calls, [['b\nc', 'ja', 'a'], ['c', 'ja', 'a\nb']]);
});

test('翻译服务的使用侧：缓存仅保留指定条数，按写入先后淘汰最早的条目；命中缓存不视为重新写入', async () => {
  const c = client(3);
  for (const text of ['s0', 's1', 's2', 's3']) await c.translate(text, 'ja', '');
  assert.equal(c.calls.length, 4);
  await c.translate('s3', 'ja', '');
  await c.translate('s1', 'ja', '');
  assert.equal(c.calls.length, 4);
  await c.translate('s0', 'ja', '');
  // 写入 s0 时淘汰的是刚命中的 s1，s2 仍保留
  await c.translate('s2', 'ja', '');
  assert.equal(c.calls.length, 5);
  await c.translate('s1', 'ja', '');
  assert.deepEqual(c.calls.slice(4).map(call => call[0]), ['s0', 's1']);
});

test('翻译服务的使用侧：翻译服务出错或返回值不是非空文字时失败，该条目不写入缓存', async () => {
  const c = client(10);
  c.answer = () => { throw new Error('api key not set'); };
  await assert.rejects(Promise.resolve(c.translate('你好', 'ja', '')), /api key not set/);
  const answers: unknown[] = [undefined, null, 5, '', ' \n ', { text: 'こんにちは' }, ['こんにちは']];
  for (const answer of answers) {
    c.answer = () => answer;
    await assert.rejects(Promise.resolve(c.translate('你好', 'ja', '')), { message: 'a.mt returned something other than text' }, JSON.stringify(answer));
  }
  c.answer = () => 'こんにちは';
  assert.equal(await c.translate('你好', 'ja', ''), 'こんにちは');
  assert.equal(await c.translate('你好', 'ja', ''), 'こんにちは');
  assert.equal(c.calls.length, answers.length + 2);
});

test('翻译服务的使用侧：12 秒内未返回视为失败，不写入缓存；超时后到达的结果和错误均忽略，也不成未处理的 rejection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown): void => { unhandled.push(e); };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => { process.off('unhandledRejection', onUnhandled); });

  assert.equal(ANSWER_MS, 12_000);
  const c = client(10);
  const late: { resolve(text: string): void; reject(e: Error): void }[] = [];
  c.answer = () => new Promise((resolve, reject) => { late.push({ resolve, reject }); });
  const first = Promise.resolve(c.translate('慢', 'ja', ''));
  const second = Promise.resolve(c.translate('也慢', 'ja', ''));
  let done = 0;
  for (const work of [first, second]) void work.then(() => { done++; }, () => { done++; });
  await settle();
  t.mock.timers.tick(ANSWER_MS - 1);
  await settle();
  assert.equal(done, 0);
  t.mock.timers.tick(1);
  await assert.rejects(first, { message: 'a.mt did not answer in 12s' });
  await assert.rejects(second, { message: 'a.mt did not answer in 12s' });

  late[0]?.reject(new Error('调用 translator.translate 超时'));
  late[1]?.resolve('late');
  await settle();
  assert.deepEqual(unhandled, []);
  c.answer = text => `<${text}>`;
  assert.deepEqual([await c.translate('慢', 'ja', ''), await c.translate('也慢', 'ja', '')], ['<慢>', '<也慢>']);
  assert.equal(c.calls.length, 4);
});

test('翻译服务的使用侧：清空缓存之后同一段重新翻译；清空前已发起的翻译在清空后失败时，重新翻译得到的条目仍保留', async () => {
  const c = client(10);
  assert.equal(await c.translate('你好', 'ja', ''), '你好>ja');
  const asked: { resolve(text: string): void; reject(e: Error): void }[] = [];
  c.answer = () => new Promise((resolve, reject) => { asked.push({ resolve, reject }); });
  const broken = Promise.resolve(c.translate('坏', 'ja', ''));
  await settle();

  c.clear();
  const again = Promise.resolve(c.translate('坏', 'ja', ''));
  await settle();
  assert.equal(asked.length, 2);
  asked[1]?.resolve('fixed');
  assert.equal(await again, 'fixed');
  asked[0]?.reject(new Error('late failure'));
  await assert.rejects(broken, /late failure/);

  c.answer = text => `new ${text}`;
  assert.deepEqual([await c.translate('坏', 'ja', ''), await c.translate('你好', 'ja', '')], ['fixed', 'new 你好']);
  assert.deepEqual(c.calls.map(call => call[0]), ['你好', '坏', '坏', '你好']);
});

test('翻译服务状态的收窄：prompt 为布尔值时符合约定，其余键被舍弃', () => {
  assert.deepEqual(translatorState({ prompt: true }), { prompt: true });
  assert.deepEqual(translatorState({ prompt: false, extra: 1 }), { prompt: false });
  for (const raw of [{}, null, undefined, 'x', 5, [true], { prompt: 1 }, { prompt: 'true' }]) assert.equal(translatorState(raw), null, JSON.stringify(raw));
});

// chosenTranslator 运行在模拟通道上，设置里选用的是 chosen(默认 a.mt)：now 切换生效的提供方及其状态，并按宿主的方式调用回调，
// 发出的调用记录于 calls(方法名、原文、目标语言、提示词)，结果由 answer 提供，获取把手时的参数记录于 used
function using(chosen = 'a.mt', size = 10) {
  const watchers = new Set<(state: unknown) => void>();
  const a = {
    provider: null as string | null,
    state: null as unknown,
    used: [] as unknown[][],
    calls: [] as unknown[][],
    answer: (text: string, target: string, prompt: string): unknown => `${a.provider}:${text}>${target}${prompt && `|${prompt}`}`,
    now: (provider: string | null, state: unknown): void => {
      a.provider = provider;
      a.state = state;
      for (const fn of [...watchers]) fn(state);
    },
  };
  const ctx = {
    relay: {
      use: (...args: unknown[]) => {
        a.used.push(args);
        return {
          get state() { return a.state; },
          get provider() { return a.provider; },
          watch: (fn: (state: unknown) => void) => {
            watchers.add(fn);
            return () => { watchers.delete(fn); };
          },
          call: (method: string, text: string, target: string, prompt: string) => {
            a.calls.push([method, text, target, prompt]);
            return Promise.resolve().then(() => a.answer(text, target, prompt));
          },
          tell: () => assert.fail('翻译要等结果'),
        };
      },
    },
  };
  return { a, translator: chosenTranslator(ctx as unknown as MainContext, chosen, size) };
}

test('所选的翻译服务：订阅 translator、不带选项；它不是生效的提供方、没发布状态或状态不合约定时说明它未运行，翻译失败，不发调用', () => {
  const { a, translator } = using();
  assert.deepEqual(a.used, [['translator']]);
  const stopped = { kind: 'stopped', text: 'a.mt is not running' };
  // 停用或加载失败时没有生效的提供方；改选之后、以新设置重新加载之前，生效的是别的组件
  for (const [provider, state] of [[null, null], ['a.mt', null], ['a.mt', {}], ['b.mt', { prompt: true }]] as const) {
    a.now(provider, state);
    assert.deepEqual([translator.fault, translator.state], [stopped, null], String(provider));
    assert.throws(() => translator.translate('你好', 'ja', ''), { message: 'a.mt is not running' });
  }
  a.now('a.mt', { prompt: false });
  assert.deepEqual([translator.fault, translator.state], [null, { prompt: false }]);
  assert.deepEqual(a.calls, []);
});

test('所选的翻译服务：设置为空时说明未选用，有生效的提供方时也不使用', () => {
  const { a, translator } = using('');
  for (const [provider, state] of [[null, null], ['a.mt', { prompt: true }]] as const) {
    a.now(provider, state);
    assert.deepEqual([translator.fault, translator.state], [{ kind: 'unselected', text: 'no translator is selected' }, null]);
    assert.throws(() => translator.translate('你好', 'ja', ''), { message: 'no translator is selected' });
  }
  assert.deepEqual(a.calls, []);
});

test('所选的翻译服务：原文连同目标语言和提示词传给它，状态中可读取其是否使用提示词；翻译过的用缓存', async () => {
  const { a, translator } = using();
  a.now('a.mt', { prompt: true, extra: 1 });
  assert.deepEqual([translator.fault, translator.state], [null, { prompt: true }]);
  assert.equal(await translator.translate(' 你好 ', 'ja', ' be brief '), 'a.mt:你好>ja|be brief');
  assert.equal(await translator.translate('你好', 'ja', 'be brief'), 'a.mt:你好>ja|be brief');
  assert.deepEqual(a.calls, [['translate', '你好', 'ja', 'be brief']]);
  assert.equal(translator.translate('  ', 'ja', ''), '');

  a.answer = () => 5;
  await assert.rejects(Promise.resolve(translator.translate('再见', 'ja', '')), { message: 'a.mt returned something other than text' });
});

test('所选的翻译服务：它停止或状态变为 null 时清空缓存；再次发布符合约定的状态时不清空', async () => {
  const { a, translator } = using();
  a.now('a.mt', { prompt: false });
  assert.equal(await translator.translate('你好', 'ja', ''), 'a.mt:你好>ja');
  a.now('a.mt', { prompt: false });
  a.now('a.mt', { prompt: true });
  assert.equal(await translator.translate('你好', 'ja', ''), 'a.mt:你好>ja');
  assert.equal(a.calls.length, 1);

  a.now('a.mt', null);
  a.now('a.mt', { prompt: false });
  a.answer = () => 'again';
  assert.equal(await translator.translate('你好', 'ja', ''), 'again');
  assert.equal(a.calls.length, 2);

  a.now(null, null);
  a.now('a.mt', { prompt: false });
  a.answer = () => 'back';
  assert.equal(await translator.translate('你好', 'ja', ''), 'back');
  assert.equal(a.calls.length, 3);
});

test('所选的翻译服务：提供方或状态变化时调用回调，回调中读取到的是变化后的值；取消订阅后不再调用', () => {
  const { a, translator } = using();
  const seen: unknown[] = [];
  const off = translator.watch(() => { seen.push([translator.fault?.kind ?? null, translator.state]); });
  const other = translator.watch(() => { seen.push('other'); });
  a.now('a.mt', null);
  a.now('a.mt', { prompt: true });
  assert.deepEqual(seen, [['stopped', null], 'other', [null, { prompt: true }], 'other']);
  off();
  a.now(null, null);
  assert.deepEqual(seen.slice(4), ['other']);
  other();
  a.now('a.mt', { prompt: false });
  assert.equal(seen.length, 5);
});

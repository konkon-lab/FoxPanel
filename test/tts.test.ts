import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Caller, MainContext } from '@konkon-lab/foxpanel-sdk';
import { SETTLE_MS } from '../components/_shared/chosen.ts';
import { PLAY } from '../components/tts/src/channels.ts';
import ttsPlugin from '../components/tts/src/main.ts';
import { parseManifest } from '../src/shared/manifest.ts';

const CALLER: Caller = { component: 'yanuo.ime', where: 'process' };
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const NOT_SENDING = { live: false, typing: false, clear: false };   // 发送目标发布的状态：只收发送

// 一个合成服务：组件 id 和它发布的状态(null = 登记了还没发布)
interface Provider {
  component: string;
  state: object | null;
}

type Impl = Record<string, (caller: Caller, ...args: unknown[]) => unknown>;

// 语音合成组件的主进程部分接在假的上下文上：provider 是设置里选用的合成服务；合成服务列表通过 list 更新(按宿主的方式调用回调)，
// 对它们的调用记在 calls 里、结果由 synth 给；组件对 output 的登记记在 open(登记着的实现)、served(每次登记发布的状态)、closed(撤销登记的次数)里，
// 发送用 send 发给登记着的实现(没登记时返回 false)；ctx.effect 传入的函数仅调用一次，不保留卸载时的清理函数
function mount(provider: string) {
  const watchers = new Set<(list: readonly Provider[]) => void>();
  const m = {
    providers: [] as Provider[],
    options: undefined as unknown,         // 取全部提供方的把手时给的选项
    open: [] as Impl[],
    served: [] as [string, unknown][],
    closed: 0,
    bus: [] as [string, unknown][],
    logs: [] as string[],
    calls: [] as [string, string, unknown][],
    synth: (to: string, text: string): unknown => ({ audio: new Uint8Array([to.length, text.length]), mime: 'audio/mpeg' }),
    list: (providers: Provider[]): void => {
      m.providers = providers;
      for (const fn of [...watchers]) fn(providers);
    },
    send: (spoken: string): boolean => {
      for (const impl of m.open) impl['send']?.(CALLER, { text: 'x', spoken, notify: true });
      return m.open.length > 0;
    },
    played: (): unknown[] => m.bus.flatMap(([c, d]) => (c === PLAY ? [d] : [])),
  };
  const ctx = {
    id: 'yanuo.tts',
    config: { provider },
    bus: { send: (channel: string, data?: unknown) => { m.bus.push([channel, data]); } },
    relay: {
      every: (name: string, options?: unknown) => {
        assert.equal(name, 'synthesizer');
        m.options = options;
        return {
          get list() { return m.providers; },
          watch: (fn: (list: readonly Provider[]) => void) => {
            watchers.add(fn);
            return () => { watchers.delete(fn); };
          },
          call: (to: string, method: string, text: string) => {
            m.calls.push([to, method, text]);
            return Promise.resolve().then(() => m.synth(to, text));
          },
          tell: () => assert.fail('合成要等结果'),
        };
      },
      serve: (name: string, impl: Impl) => {
        assert.equal(name, 'output');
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
  ttsPlugin.apply(ctx as unknown as MainContext);
  return m;
}

// 将日志中的合成耗时替换为固定文本
const timeless = (logs: string[]): string[] => logs.map(l => l.replace(/in [\d.]+s$/, 'in Ns'));

test('语音合成的清单：选用哪个合成服务是一个 provider 设置项，指着 synthesizer；没有主窗口入口', () => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'tts', 'component.json'), 'utf8'));
  const r = parseManifest(raw);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const def = r.manifest.settings.find(d => d.key === 'provider');
  assert.deepEqual([def?.type, def?.type === 'provider' && def.service], ['provider', 'synthesizer']);
  assert.deepEqual([r.manifest.window, r.manifest.provides, r.manifest.requires], [undefined, ['output'], { synthesizer: { optional: true } }]);
  assert.deepEqual(r.manifest.dashboard?.keys, ['provider', 'output', 'outputDevice', 'monitor', 'monitorDevice']);
});

test('语音合成的清单：输出到哪里是分段按钮，默认播放设备；播放设备一项只在输出到播放设备时显示，本地监听和监听设备一直显示', () => {
  const raw: unknown = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'components', 'tts', 'component.json'), 'utf8'));
  const r = parseManifest(raw);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const settings = r.manifest.settings;
  assert.deepEqual(settings.map(d => d.key), ['provider', 'output', 'outputDevice', 'monitor', 'monitorDevice']);
  const output = settings.find(d => d.key === 'output');
  assert.deepEqual(
    output?.type === 'select' && [output.radio, output.default, output.options.map(o => o.value)],
    [true, 'device', ['device', 'virtualMic']],
  );
  assert.deepEqual(settings.map(d => d.visible), [undefined, undefined, { output: ['device'] }, undefined, undefined]);
});

test('语音合成：订阅合成服务的全部提供方，等结果最多 45 秒；选用的合成服务可用后才登记为仅接收发送的发送目标', async () => {
  const tts = mount('b.tts');
  assert.deepEqual(tts.options, { waitMs: 45_000 });
  // 宿主尚未提供列表或列表中仅有其他合成服务时不登记
  assert.deepEqual([tts.open.length, tts.served], [0, []]);
  tts.list([{ component: 'a.tts', state: {} }]);
  assert.equal(tts.open.length, 0);
  assert.equal(tts.send('早'), false);

  tts.list([{ component: 'a.tts', state: {} }, { component: 'b.tts', state: {} }]);
  assert.deepEqual([tts.open.length, tts.served], [1, [['output', NOT_SENDING]]]);
  // 发送的译文交由选用的合成服务合成，合成的音频按顺序传给媒体页；空文本不合成
  tts.send(' 你好 ');
  tts.send('   ');
  tts.send('hi');
  await settle();
  assert.deepEqual(tts.calls, [['b.tts', 'synthesize', '你好'], ['b.tts', 'synthesize', 'hi']]);
  assert.deepEqual(tts.played(), [
    { audio: new Uint8Array([5, 2]), mime: 'audio/mpeg' },
    { audio: new Uint8Array([5, 2]), mime: 'audio/mpeg' },
  ]);
  assert.deepEqual(timeless(tts.logs), ['using b.tts', 'b.tts synthesized 2 chars in Ns', 'b.tts synthesized 2 chars in Ns']);
});

test('语音合成：启动时列表中已有选用的合成服务则立即登记', () => {
  const watchers: unknown[] = [];
  const served: unknown[] = [];
  ttsPlugin.apply({
    config: { provider: 'a.tts' },
    relay: {
      every: () => ({ list: [{ component: 'a.tts', state: {} }], watch: (fn: unknown) => { watchers.push(fn); return () => undefined; } }),
      serve: () => ({ publish: (state: unknown) => { served.push(state); }, close: () => undefined }),
    },
    log: () => undefined,
  } as unknown as MainContext);
  assert.deepEqual([served, watchers.length], [[NOT_SENDING], 1]);
});

test('语音合成：没选合成服务时不登记，只记一行；选用的合成服务已登记但未发布状态时不登记，也不改用其他服务；加载后超时仍不可用时记录一行日志', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const none = mount('');
  none.list([{ component: 'a.tts', state: {} }]);
  none.list([{ component: 'a.tts', state: {} }, { component: 'b.tts', state: {} }]);
  assert.equal(none.send('hi'), false);
  await settle();
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual([none.open.length, none.served, none.calls, none.played(), none.logs], [0, [], [], [], ['no synthesizer is selected']]);

  const tts = mount('b.tts');
  tts.list([{ component: 'a.tts', state: {} }, { component: 'b.tts', state: null }]);
  assert.equal(tts.send('hi'), false);
  await settle();
  assert.deepEqual([tts.open.length, tts.calls, tts.logs], [0, [], []]);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual([tts.open.length, tts.calls, tts.logs], [0, [], ['b.tts is not running']]);
  // 该服务发布状态后完成登记并正常合成
  tts.list([{ component: 'a.tts', state: {} }, { component: 'b.tts', state: {} }]);
  assert.equal(tts.send('hi'), true);
  await settle();
  assert.deepEqual(tts.calls, [['b.tts', 'synthesize', 'hi']]);
});

test('语音合成：列表变化时相应登记或撤销——同一时刻仅一个登记，选用的服务仍在列表中时列表变化不触发重新登记', () => {
  const tts = mount('b.tts');
  const b = { component: 'b.tts', state: {} };
  tts.list([b]);
  tts.list([{ component: 'a.tts', state: {} }, b]);
  tts.list([b, { component: 'c.tts', state: null }]);
  tts.list([{ component: 'b.tts', state: {} }]);
  assert.deepEqual([tts.open.length, tts.served.length, tts.closed], [1, 1, 0]);

  // 选用的服务移出列表或重新登记后尚未发布状态时撤销登记
  tts.list([{ component: 'a.tts', state: {} }]);
  assert.deepEqual([tts.open.length, tts.served.length, tts.closed], [0, 1, 1]);
  tts.list([{ component: 'a.tts', state: {} }, { component: 'b.tts', state: null }]);
  tts.list([]);
  assert.deepEqual([tts.open.length, tts.served.length, tts.closed], [0, 1, 1]);
  assert.equal(tts.send('hi'), false);

  // 该服务恢复后重新登记一次
  tts.list([b]);
  tts.list([b]);
  assert.deepEqual([tts.open.length, tts.served, tts.closed], [1, [['output', NOT_SENDING], ['output', NOT_SENDING]], 1]);
  assert.deepEqual(tts.logs, ['using b.tts', 'b.tts stopped', 'using b.tts']);
});

test('语音合成：撤销登记后重新登记，排队语句按发送顺序合成；轮到时选用服务不可用的语句不合成', async () => {
  const tts = mount('b.tts');
  const b = { component: 'b.tts', state: {} };
  tts.list([b]);
  const waiting: (() => void)[] = [];
  tts.synth = (_to, text) => new Promise(resolve => { waiting.push(() => resolve({ audio: new Uint8Array([text.length]), mime: 'audio/wav' })); });
  tts.send('one');
  tts.send('two');
  await settle();
  assert.deepEqual(tts.calls.map(c => c[2]), ['one']);

  // 第一句合成期间选用的服务先移出后恢复，其间又发送了一句
  tts.list([]);
  tts.list([b]);
  tts.send('three!');
  await settle();
  assert.deepEqual(tts.calls.map(c => c[2]), ['one']);
  waiting.shift()?.();
  await settle();
  waiting.shift()?.();
  await settle();
  waiting.shift()?.();
  await settle();
  assert.deepEqual(tts.calls.map(c => c[2]), ['one', 'two', 'three!']);
  assert.deepEqual(tts.played(), [
    { audio: new Uint8Array([3]), mime: 'audio/wav' },
    { audio: new Uint8Array([3]), mime: 'audio/wav' },
    { audio: new Uint8Array([6]), mime: 'audio/wav' },
  ]);

  // 排队语句轮到时选用服务不可用：该句不合成并记录日志；服务恢复后的语句正常合成
  tts.synth = (_to, text) => ({ audio: new Uint8Array([text.length]), mime: 'audio/wav' });
  tts.logs.length = 0;
  tts.send('gone');
  tts.list([]);
  await settle();
  tts.list([b]);
  tts.send('back');
  await settle();
  assert.deepEqual(tts.calls.map(c => c[2]), ['one', 'two', 'three!', 'back']);
  assert.deepEqual(timeless(tts.logs), ['b.tts stopped', 'synthesize failed: b.tts is not running', 'using b.tts', 'b.tts synthesized 4 chars in Ns']);
});

test('语音合成：合成出错、调用超时或返回值不是音频时记录日志，后续语句正常合成', async () => {
  const tts = mount('a.tts');
  tts.list([{ component: 'a.tts', state: {} }]);
  const answers: Record<string, unknown> = {
    'no audio': { mime: 'audio/mpeg' },
    'text audio': { audio: 'mp3', mime: 'audio/mpeg' },
    'no mime': { audio: new Uint8Array(1) },
    'buffer': { audio: new ArrayBuffer(4), mime: 'audio/wav' },
    'nothing': undefined,
    'null': null,
    'string': 'mp3',
    'list': [new Uint8Array(1), 'audio/wav'],
  };
  tts.synth = (_to, text) => {
    if (text === 'boom') throw new Error('api key not set');
    if (text === 'slow') throw new Error('调用 synthesizer.synthesize 超时');
    return text in answers ? answers[text] : { audio: new Uint8Array(3), mime: 'audio/wav' };
  };
  tts.logs.length = 0;
  for (const text of ['boom', 'slow', ...Object.keys(answers), 'ok']) tts.send(text);
  await settle();
  assert.deepEqual(timeless(tts.logs), [
    'synthesize failed: api key not set',
    'synthesize failed: 调用 synthesizer.synthesize 超时',
    ...Object.keys(answers).map(() => 'synthesize failed: a.tts returned something other than audio'),
    'a.tts synthesized 2 chars in Ns',
  ]);
  assert.deepEqual(tts.played(), [{ audio: new Uint8Array(3), mime: 'audio/wav' }]);
});

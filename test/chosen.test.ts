import test from 'node:test';
import assert from 'node:assert/strict';
import type { MainContext, Serving } from '@konkon-lab/foxpanel-sdk';
import { followChosen, SETTLE_MS, type Chosen } from '../components/_shared/chosen.ts';

// 名单里的一个提供方：组件 id 和它发布的状态(null = 登记了还没发布)
interface Provider {
  component: string;
  state: unknown;
}

const A = { component: 'a.tts', state: {} };
const B = { component: 'b.tts', state: {} };
const B_SILENT = { component: 'b.tts', state: null };

// followChosen 挂载于模拟上下文和模拟的全部提供方把手：first 为加载时把手上已有的名单，之后由 list 更新(模拟宿主调用回调)；
// 日志(带级别)、登记(serve)、撤销(close)、stopped 按先后记录在 events 中；unload 执行组件卸载时的清理
function rig(provider: string, first: Provider[] = [], withStopped = true) {
  const watchers = new Set<() => void>();
  const cleanups: (() => void)[] = [];
  const events: string[] = [];
  let providers = first;
  const opened: Serving<object>[] = [];
  const serve = (): Serving<object> => {
    events.push('serve');
    const serving: Serving<object> = {
      active: true,
      watch: () => () => undefined,
      used: false,
      watchUsed: () => () => undefined,
      publish: () => undefined,
      close: () => { events.push('close'); },
    };
    opened.push(serving);
    return serving;
  };
  const ctx = {
    log: (text: string, level = 'info') => { events.push(`${level} ${text}`); },
    effect: (make: () => () => void) => { cleanups.push(make()); },
  } as unknown as MainContext;
  const chosen: Chosen<object> = followChosen(ctx, {
    service: 'synthesizer',
    every: {
      get list() { return providers; },
      watch: fn => {
        watchers.add(fn);
        return () => { watchers.delete(fn); };
      },
    },
    provider,
    serve,
    ...(withStopped ? { stopped: () => { events.push(`stopped ${chosen.serving() === null ? 'closed' : 'open'}`); } } : {}),
  });
  return {
    chosen, events, opened,
    list: (next: Provider[]): void => {
      providers = next;
      for (const fn of [...watchers]) fn();
    },
    unload: (): void => { for (const fn of cleanups.splice(0)) fn(); },
  };
}

test('所选提供方：加载时名单中已有它时立即登记，记录一行 using；之后不记录未运行', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('b.tts', [A, B]);
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [true, r.opened[0]]);
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
});

test('所选提供方：未选择时仅记录一条警告，无论名单内容均不登记', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('', [A]);
  r.list([A, B]);
  r.list([{ component: '', state: {} }]);
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['warn no synthesizer is selected']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [false, null]);
});

test('所选提供方：位于名单中且已发布状态才视为可用——不在名单中、已登记但未发布均不登记，不改用其他提供方', () => {
  const r = rig('b.tts');
  assert.deepEqual([r.events, r.chosen.running(), r.chosen.serving()], [[], false, null]);
  r.list([A]);
  r.list([A, B_SILENT]);
  assert.deepEqual([r.events, r.chosen.running()], [[], false]);
  // 发布的状态是什么都算，只有 null 不算
  r.list([A, { component: 'b.tts', state: 0 }]);
  assert.deepEqual([r.events, r.chosen.running(), r.chosen.serving()], [['serve', 'info using b.tts'], true, r.opened[0]]);
});

test('所选提供方：加载后 SETTLE_MS 内始终不可用时记录一条警告，仅记一次；此后可用时正常登记', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('b.tts');
  r.list([A, B_SILENT]);
  t.mock.timers.tick(SETTLE_MS - 1);
  assert.deepEqual(r.events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(r.events, ['warn b.tts is not running']);
  r.list([A]);
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['warn b.tts is not running']);
  r.list([B]);
  assert.deepEqual(r.events.slice(1), ['serve', 'info using b.tts']);
});

test('所选提供方：SETTLE_MS 内曾可用则不记录未运行，期间再次停止也仅记录 stopped；组件卸载后不记录', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('b.tts');
  t.mock.timers.tick(SETTLE_MS - 1);
  r.list([B]);
  r.list([]);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual(r.events, ['serve', 'info using b.tts', 'stopped open', 'close', 'warn b.tts stopped']);

  const gone = rig('b.tts');
  gone.unload();
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(gone.events, []);
});

test('所选提供方：由可用变为不可用时调用 stopped(登记仍保留)，随后撤销登记并记录一条警告；恢复后重新登记', () => {
  const r = rig('b.tts', [B]);
  r.events.length = 0;
  // 所选提供方重新登记但尚未发布
  r.list([A, B_SILENT]);
  assert.deepEqual(r.events, ['stopped open', 'close', 'warn b.tts stopped']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [false, null]);
  r.list([A, B]);
  assert.deepEqual(r.events.slice(3), ['serve', 'info using b.tts']);
  assert.deepEqual([r.opened.length, r.chosen.serving()], [2, r.opened[1]]);
  // 它不在名单里了
  r.list([A]);
  assert.deepEqual(r.events.slice(5), ['stopped open', 'close', 'warn b.tts stopped']);

  // 未提供 stopped 时同样撤销登记
  const plain = rig('b.tts', [B], false);
  plain.list([]);
  assert.deepEqual(plain.events, ['serve', 'info using b.tts', 'close', 'warn b.tts stopped']);
});

test('所选提供方：状态未变化时不作处理——可用期间名单变化不重新登记，不可用期间不重复撤销', () => {
  const r = rig('b.tts', [B]);
  r.list([A, B]);
  r.list([{ component: 'b.tts', state: { n: 1 } }, { component: 'c.tts', state: null }]);
  r.list([B]);
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
  r.list([]);
  r.list([A]);
  r.list([A, B_SILENT]);
  r.list([]);
  assert.deepEqual(r.events.slice(2), ['stopped open', 'close', 'warn b.tts stopped']);
  assert.equal(r.opened.length, 1);
});

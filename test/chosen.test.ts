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

// followChosen 接在假的上下文和假的全部提供方把手上：first 是加载时把手上已有的名单，之后用 list 换(像宿主那样叫回调)；
// 日志(带级别)、登记(serve)、撤掉(close)、stopped 按先后记在 events 里；unload 做组件卸载时的清理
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

test('选用的那一家：加载时名单里已经有它就马上登记，记一行 using；过一阵不记没接上', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('b.tts', [A, B]);
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [true, r.opened[0]]);
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
});

test('选用的那一家：没选时只记一行警告，名单里有谁都不登记', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('', [A]);
  r.list([A, B]);
  r.list([{ component: '', state: {} }]);
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['warn no synthesizer is selected']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [false, null]);
});

test('选用的那一家：在名单里、发布了状态才算接上——不在名单里、登记了还没发布都不登记，不换成别的', () => {
  const r = rig('b.tts');
  assert.deepEqual([r.events, r.chosen.running(), r.chosen.serving()], [[], false, null]);
  r.list([A]);
  r.list([A, B_SILENT]);
  assert.deepEqual([r.events, r.chosen.running()], [[], false]);
  // 发布的状态是什么都算，只有 null 不算
  r.list([A, { component: 'b.tts', state: 0 }]);
  assert.deepEqual([r.events, r.chosen.running(), r.chosen.serving()], [['serve', 'info using b.tts'], true, r.opened[0]]);
});

test('选用的那一家：加载之后 SETTLE_MS 里一直没接上记一行警告，只记一次；之后接上照常登记', t => {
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

test('选用的那一家：SETTLE_MS 里接上过就不记没接上，其间又停了也只记 stopped；组件卸载了不记', t => {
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

test('选用的那一家：由接上变成没接上时先调 stopped(登记还在)，再撤掉登记、记一行警告；回来了重新登记', () => {
  const r = rig('b.tts', [B]);
  r.events.length = 0;
  // 那一家再登记还没发布
  r.list([A, B_SILENT]);
  assert.deepEqual(r.events, ['stopped open', 'close', 'warn b.tts stopped']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [false, null]);
  r.list([A, B]);
  assert.deepEqual(r.events.slice(3), ['serve', 'info using b.tts']);
  assert.deepEqual([r.opened.length, r.chosen.serving()], [2, r.opened[1]]);
  // 它不在名单里了
  r.list([A]);
  assert.deepEqual(r.events.slice(5), ['stopped open', 'close', 'warn b.tts stopped']);

  // 没给 stopped 的照样撤掉
  const plain = rig('b.tts', [B], false);
  plain.list([]);
  assert.deepEqual(plain.events, ['serve', 'info using b.tts', 'close', 'warn b.tts stopped']);
});

test('选用的那一家：已经是那样时不动——接着的时候名单再怎么变都不重新登记，没接上的时候也不重复撤掉', () => {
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

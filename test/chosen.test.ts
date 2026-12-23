import test from 'node:test';
import assert from 'node:assert/strict';
import type { MainContext, Serving } from '@konkon-lab/foxpanel-sdk';
import { followChosen, SETTLE_MS, type Chosen } from '../components/_shared/chosen.ts';
import { fakeRemote } from './remote-helpers.ts';

// followChosen 挂载于模拟上下文和模拟的把手：first 为加载时已生效的提供方和它的状态，之后由 set 更新；
// 日志(带级别)、登记(serve)、撤销(close)、stopped 按先后记录在 events 中；unload 执行组件卸载时的清理
function rig(provider: string, first?: [string, unknown], withStopped = true) {
  const { remote, set } = fakeRemote();
  if (first) set(...first);
  const cleanups: (() => void)[] = [];
  const events: string[] = [];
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
    remote,
    provider,
    serve,
    ...(withStopped ? { stopped: () => { events.push(`stopped ${chosen.serving() === null ? 'closed' : 'open'}`); } } : {}),
  });
  return {
    chosen, events, opened, set,
    unload: (): void => { for (const fn of cleanups.splice(0)) fn(); },
  };
}

test('所选提供方：加载时已生效并已发布状态则立即登记，记录一行 using；之后不记录未运行', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('b.tts', ['b.tts', {}]);
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [true, r.opened[0]]);
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
});

test('所选提供方：未选择时仅记录一条警告，无论哪个提供方生效均不登记', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('', ['a.tts', {}]);
  r.set('b.tts', {});
  r.set('', {});
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['warn no synthesizer is selected']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [false, null]);
});

test('所选提供方：生效且已发布状态才视为可用——生效的是其他提供方、已登记但未发布均不登记', () => {
  const r = rig('b.tts');
  assert.deepEqual([r.events, r.chosen.running(), r.chosen.serving()], [[], false, null]);
  r.set('a.tts', {});
  r.set('b.tts', null);
  assert.deepEqual([r.events, r.chosen.running()], [[], false]);
  // 发布的状态是什么都算，只有 null 不算
  r.set('b.tts', 0);
  assert.deepEqual([r.events, r.chosen.running(), r.chosen.serving()], [['serve', 'info using b.tts'], true, r.opened[0]]);
});

test('所选提供方：加载后 SETTLE_MS 内始终不可用时记录一条警告，仅记一次；此后可用时正常登记', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('b.tts');
  r.set('b.tts', null);
  t.mock.timers.tick(SETTLE_MS - 1);
  assert.deepEqual(r.events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(r.events, ['warn b.tts is not running']);
  r.set('a.tts', {});
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(r.events, ['warn b.tts is not running']);
  r.set('b.tts', {});
  assert.deepEqual(r.events.slice(1), ['serve', 'info using b.tts']);
});

test('所选提供方：SETTLE_MS 内曾可用则不记录未运行，期间再次停止也仅记录 stopped；组件卸载后不记录', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = rig('b.tts');
  t.mock.timers.tick(SETTLE_MS - 1);
  r.set('b.tts', {});
  r.set(null);
  t.mock.timers.tick(SETTLE_MS);
  assert.deepEqual(r.events, ['serve', 'info using b.tts', 'stopped open', 'close', 'warn b.tts stopped']);

  const gone = rig('b.tts');
  gone.unload();
  t.mock.timers.tick(SETTLE_MS * 2);
  assert.deepEqual(gone.events, []);
});

test('所选提供方：由可用变为不可用时调用 stopped(登记仍保留)，随后撤销登记并记录一条警告；恢复后重新登记', () => {
  const r = rig('b.tts', ['b.tts', {}]);
  r.events.length = 0;
  // 所选提供方重新登记但尚未发布
  r.set('b.tts', null);
  assert.deepEqual(r.events, ['stopped open', 'close', 'warn b.tts stopped']);
  assert.deepEqual([r.chosen.running(), r.chosen.serving()], [false, null]);
  r.set('b.tts', {});
  assert.deepEqual(r.events.slice(3), ['serve', 'info using b.tts']);
  assert.deepEqual([r.opened.length, r.chosen.serving()], [2, r.opened[1]]);
  // 改选了其他提供方，本组件尚未以新设置重载
  r.set('a.tts', {});
  assert.deepEqual(r.events.slice(5), ['stopped open', 'close', 'warn b.tts stopped']);

  // 未提供 stopped 时同样撤销登记
  const plain = rig('b.tts', ['b.tts', {}], false);
  plain.set(null);
  assert.deepEqual(plain.events, ['serve', 'info using b.tts', 'close', 'warn b.tts stopped']);
});

test('所选提供方：可用与否未变化时不作处理——可用期间再次发布不重新登记，不可用期间不重复撤销', () => {
  const r = rig('b.tts', ['b.tts', {}]);
  r.set('b.tts', { n: 1 });
  r.set('b.tts', {});
  assert.deepEqual(r.events, ['serve', 'info using b.tts']);
  r.set(null);
  r.set('a.tts', {});
  r.set('b.tts', null);
  r.set(null);
  assert.deepEqual(r.events.slice(2), ['stopped open', 'close', 'warn b.tts stopped']);
  assert.equal(r.opened.length, 1);
});

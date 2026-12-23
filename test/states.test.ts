import test from 'node:test';
import assert from 'node:assert/strict';
import { BUS_MAX } from '../src/main/page-bus.ts';
import { ComponentStates } from '../src/main/states.ts';
import { stateRefs, type StateSource } from '../src/shared/state-refs.ts';

// 宿主一侧的状态表：发出去的记进 sent，警告记进 logged
function rig(): { states: ComponentStates; sent: [string, unknown][]; logged: string[]; tick(ms: number): void } {
  const sent: [string, unknown][] = [];
  const logged: string[] = [];
  let now = 0;
  const states = new ComponentStates({
    send: (id, value) => void sent.push([id, value]),
    log: (text, level = 'info', source = '') => void logged.push(`${level} ${source} ${text}`),
    now: () => now,
  });
  return { states, sent, logged, tick: ms => { now += ms; } };
}

test('组件的状态：发布的每一份都发出去，记着最新的；清空没发布过的组件不发', () => {
  const r = rig();
  r.states.set('a.x', { n: 1 });
  r.states.set('a.x', { n: 2 });
  r.states.set('a.y', 'y');
  r.states.set('a.z', null);
  assert.deepEqual(r.sent, [['a.x', { n: 1 }], ['a.x', { n: 2 }], ['a.y', 'y']]);
  assert.deepEqual(r.states.list(() => true), { 'a.x': { n: 2 }, 'a.y': 'y' });
  // 晚加载的页面按它读得到的取
  assert.deepEqual(r.states.list(id => id === 'a.y'), { 'a.y': 'y' });
  r.states.set('a.x', null);
  r.states.set('a.x', null);
  assert.deepEqual(r.sent.slice(3), [['a.x', null]]);
  assert.deepEqual(r.states.list(() => true), { 'a.y': 'y' });
});

test('组件的状态：进程发来的只收它正在运行的组件的，没有值的按清空处理；组件不再运行时清空，重新加载时保留到组件进程发来清空', () => {
  const r = rig();
  const host = { runs: (id: string) => id !== 'a.away' };
  r.states.message({ t: 'state', component: 'a.x', value: 1 }, host);
  r.states.message({ t: 'state', component: 'a.away', value: 1 }, host);
  r.states.message({ t: 'state', component: 'a.y', value: 2 }, host);
  r.states.message({ t: 'state', component: 'a.y' }, host);
  assert.deepEqual(r.sent, [['a.x', 1], ['a.y', 2], ['a.y', null]]);
  r.sent.length = 0;
  r.states.componentLeft('a.x', 'reloading');
  assert.deepEqual(r.sent, []);
  r.states.componentLeft('a.x', 'removed');
  assert.deepEqual(r.sent, [['a.x', null]]);
});

test('组件的状态：存成 JSON 超过 256 KB 的、不是普通数据的丢弃，记着的不变；同一个组件的同一种原因 10 秒内只写一行警告', () => {
  const r = rig();
  // 字符串存成 JSON 时两端多一对引号
  const full = 'x'.repeat(BUS_MAX - 2);
  r.states.set('a.x', full);
  r.states.set('a.x', `${full}x`);
  r.states.set('a.x', `${full}xx`);
  r.states.set('a.x', { m: new Map() });
  r.states.set('a.y', `${full}y`);
  assert.deepEqual(r.sent, [['a.x', full]]);
  assert.deepEqual(r.states.list(() => true), { 'a.x': full });
  assert.deepEqual(r.logged, [
    'warn a.x state dropped: it is over 256 KB',
    'warn a.x state dropped: it holds something other than plain data',
    'warn a.y state dropped: it is over 256 KB',
  ]);
  r.tick(10_000);
  r.states.set('a.x', `${full}x`);
  assert.equal(r.logged.length, 4);
});

// 页面一侧的接口：stateList 等到 answer 被调才返回
function source(): { api: StateSource; push(id: string, value: unknown): void; answer(list: unknown): void } {
  let fn: (id: string, value: unknown) => void = () => {};
  let answer: (list: unknown) => void = () => {};
  return {
    api: {
      stateList: () => new Promise(resolve => { answer = resolve; }),
      onState: f => { fn = f; },
    },
    push: (id, value) => fn(id, value),
    answer: list => answer(list),
  };
}

test('页面一侧：加载时取到当前的各份；取的期间推来的变化不被这一份盖掉；之后的变化和清空写进同一个值', async () => {
  const s = source();
  const refs = stateRefs(s.api);
  const x = refs.of('a.x');
  assert.equal(x.value, null);
  const started = refs.start();
  s.push('a.y', 'new');
  s.answer({ 'a.x': { n: 1 }, 'a.y': 'old' });
  await started;
  assert.deepEqual([x.value, refs.of('a.y').value, refs.of('a.z').value], [{ n: 1 }, 'new', null]);
  assert.equal(refs.of('a.x'), x);
  // 主进程部分重载：先清空，再发布新的
  s.push('a.x', null);
  assert.equal(x.value, null);
  s.push('a.x', { n: 2 });
  assert.deepEqual(x.value, { n: 2 });
  s.push('a.y', undefined);
  assert.equal(refs.of('a.y').value, null);
});

test('页面一侧：取到的不是对象时什么都不写', async () => {
  const s = source();
  const refs = stateRefs(s.api);
  const started = refs.start();
  s.answer(['a.x']);
  await started;
  assert.equal(refs.of('a.x').value, null);
  assert.equal(refs.of('0').value, null);
});

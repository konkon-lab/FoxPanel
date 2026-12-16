import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { nextTick, ref, watchEffect } from 'vue';
import { FAILED_CLASS, markFailed, mountParts, noSlotText, partClass, partSize, placeParts, type MarkElement, type PartMount } from '../src/panel/parts.ts';
import { WAIT_LOG_MS } from '../src/shared/component-services.ts';
import type { PageComponent } from '../src/shared/types.ts';

// 假的元素：只有「在哪个元素里」和「放进一个元素」
class El {
  parentElement: El | null = null;
  readonly children: El[] = [];
  append(el: El): void {
    if (el.parentElement) el.parentElement.children.splice(el.parentElement.children.indexOf(el), 1);
    el.parentElement = this;
    this.children.push(el);
  }
}

const part = (id: string): PageComponent => ({ id, name: id, config: {}, url: `fox://component/${id}/page.js` });
const mountOf = (slot: string, id: string): PartMount<El> => ({ slot, el: new El(), component: part(id), loaded: false });

// 模拟根组件：slots 为已有的插槽元素；change() 模拟根组件内容变化，调用一次监视回调
function rig(mounts: PartMount<El>[]) {
  const slots = new Map<string, El>();
  const loaded: string[] = [];
  const warned: string[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  let watcher: (() => void) | null = null;
  let stopped = 0;
  const deps = {
    find: (slot: string): El | null => slots.get(slot) ?? null,
    load: (c: PageComponent, el: El): void => { loaded.push(`${c.id}@${mounts.find(m => m.el === el)?.slot ?? '?'}`); },
    observe: (changed: () => void): (() => void) => {
      watcher = changed;
      return () => {
        stopped++;
        watcher = null;
      };
    },
    later: (fn: () => void, ms: number): void => { timers.push({ fn, ms }); },
    warn: (id: string, text: string): void => { warned.push(`${id}: ${text}`); },
  };
  return {
    slots, loaded, warned, timers, deps,
    get watching() { return watcher !== null; },
    get stopped() { return stopped; },
    change: (): void => watcher?.(),
  };
}

test('部件的元素的类名：fox-part 加 fox-<插槽名>，面板自己起的插槽名也一样', () => {
  assert.equal(partClass('sidepage'), 'fox-part fox-sidepage');
  assert.equal(partClass('widgets'), 'fox-part fox-widgets');
  // 宿主建部件的元素时用它
  const host = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'panel', 'main.ts'), 'utf8');
  assert.match(host, /el\.className = partClass\(slot\);/);
});

test('挂载部件：插槽元素初始即存在时全部挂入并各加载一次，停止监视根组件', () => {
  const mounts = [mountOf('candidates', 'a.bar'), mountOf('sidepage', 'a.one'), mountOf('sidepage', 'a.two')];
  const r = rig(mounts);
  const bar = new El();
  const side = new El();
  r.slots.set('candidates', bar);
  r.slots.set('sidepage', side);
  mountParts(mounts, r.deps);
  assert.deepEqual(r.loaded, ['a.bar@candidates', 'a.one@sidepage', 'a.two@sidepage']);
  assert.deepEqual([bar.children.length, side.children, mounts.map(m => m.loaded)], [1, [mounts[1]?.el, mounts[2]?.el], [true, true, true]]);
  assert.deepEqual([r.watching, r.stopped], [false, 1]);
  // 计时到期时无需记录
  assert.deepEqual(r.timers.map(t => t.ms), [WAIT_LOG_MS]);
  r.timers[0]?.fn();
  assert.deepEqual(r.warned, []);
});

test('挂载部件：插槽元素延迟出现(根组件在等待服务)时，出现后才挂入并加载，仅加载一次；全部挂入后停止监视', () => {
  const mounts = [mountOf('candidates', 'a.bar'), mountOf('layout', 'a.keys')];
  const r = rig(mounts);
  r.slots.set('candidates', new El());
  mountParts(mounts, r.deps);
  assert.deepEqual([r.loaded, mounts.map(m => m.loaded), r.watching], [['a.bar@candidates'], [true, false], true]);
  // 根组件内容变化但尚无该插槽：不执行任何操作
  r.change();
  r.change();
  assert.deepEqual([r.loaded.length, r.watching], [1, true]);
  const layout = new El();
  r.slots.set('layout', layout);
  r.change();
  assert.deepEqual([r.loaded, layout.children, r.watching, r.stopped], [['a.bar@candidates', 'a.keys@layout'], [mounts[1]?.el], false, 1]);
  // 之后根组件再变也不重复加载
  r.change();
  assert.equal(r.loaded.length, 2);
  r.timers[0]?.fn();
  assert.deepEqual(r.warned, []);
});

test('挂载部件：根组件重新渲染并替换插槽元素时，将部件元素移入新的插槽元素，不重新加载', () => {
  const mounts = [mountOf('sidepage', 'a.one'), mountOf('layout', 'a.keys')];
  const r = rig(mounts);
  const first = new El();
  r.slots.set('sidepage', first);
  assert.equal(placeParts(mounts, r.deps), false);
  assert.deepEqual(r.loaded, ['a.one@sidepage']);
  const second = new El();
  r.slots.set('sidepage', second);
  assert.equal(placeParts(mounts, r.deps), false);
  assert.deepEqual([r.loaded, first.children, second.children], [['a.one@sidepage'], [], [mounts[0]?.el]]);
  // 已经在插槽元素里的不动
  assert.equal(placeParts(mounts, r.deps), false);
  assert.deepEqual(second.children, [mounts[0]?.el]);
  r.slots.set('layout', new El());
  assert.equal(placeParts(mounts, r.deps), true);
  assert.deepEqual(r.loaded, ['a.one@sidepage', 'a.keys@layout']);
});

test('挂载部件：根组件中始终没有对应插槽元素的部件不加载，5 秒后各记录一条警告(来源为对应部件)；有插槽的不记录', () => {
  const mounts = [mountOf('candidates', 'a.bar'), mountOf('wrist', 'a.w1'), mountOf('wrist', 'a.w2')];
  const r = rig(mounts);
  r.slots.set('candidates', new El());
  mountParts(mounts, r.deps);
  assert.deepEqual([r.loaded, r.watching, r.warned], [['a.bar@candidates'], true, []]);
  assert.equal(WAIT_LOG_MS, 5000);
  assert.deepEqual(r.timers.map(t => t.ms), [5000]);
  r.timers[0]?.fn();
  assert.deepEqual(r.warned, [
    'a.w1: not loaded: the panel has no element for slot wrist',
    'a.w2: not loaded: the panel has no element for slot wrist',
  ]);
  assert.equal(noSlotText('wrist'), 'not loaded: the panel has no element for slot wrist');
  // 记录警告后插槽才出现：仍正常挂载
  r.slots.set('wrist', new El());
  r.change();
  assert.deepEqual([r.loaded.slice(1), r.watching], [['a.w1@wrist', 'a.w2@wrist'], false]);
});

test('挂载部件：无部件时不执行任何操作，立即停止监视', () => {
  const r = rig([]);
  mountParts([], r.deps);
  assert.deepEqual([r.loaded, r.watching, r.stopped], [[], false, 1]);
});

// 假的组件元素：记下里面的内容
class Box {
  children: MarkElement[] = [{ className: 'old', textContent: 'half drawn' }];
  replaceChildren(...nodes: MarkElement[]): void {
    this.children = nodes;
  }
}

test('加载失败的标记：换掉组件元素里原有的内容，只放一个带警示号和组件名字的标记', () => {
  const box = new Box();
  const made: MarkElement[] = [];
  markFailed(box, () => '常用语', {
    create: () => {
      const mark: MarkElement = { className: '', textContent: null };
      made.push(mark);
      return mark;
    },
    follow: fn => fn(),
  });
  assert.equal(made.length, 1);
  assert.deepEqual(box.children, [{ className: 'fox-notice fox-failed', textContent: '⚠ 常用语' }]);
  assert.equal(box.children[0], made[0]);
  assert.equal(FAILED_CLASS, 'fox-notice fox-failed');
});

test('加载失败的标记：界面语言变化时标记上的名称随之更新；各组件的标记相互独立', async () => {
  const locale = ref<'zh-Hans' | 'en'>('zh-Hans');
  const names = { 'a.one': { 'zh-Hans': '常用语', en: 'Phrases' }, 'a.two': { 'zh-Hans': '时钟', en: 'Clock' } } as const;
  const deps = { create: (): MarkElement => ({ className: '', textContent: null }), follow: (fn: () => void): void => { watchEffect(fn); } };
  const one = new Box();
  const two = new Box();
  markFailed(one, () => names['a.one'][locale.value], deps);
  markFailed(two, () => names['a.two'][locale.value], deps);
  assert.deepEqual([one.children.map(m => m.textContent), two.children.map(m => m.textContent)], [['⚠ 常用语'], ['⚠ 时钟']]);
  locale.value = 'en';
  await nextTick();
  assert.deepEqual([one.children.map(m => m.textContent), two.children.map(m => m.textContent)], [['⚠ Phrases'], ['⚠ Clock']]);
  assert.deepEqual([one.children.length, one.children[0]?.className], [1, FAILED_CLASS]);
});

test('部件上报的期望大小：宽高为有限正数时才保留并取整，仅提供一项时仅保留该项；非对象或无有效项时为 null', () => {
  assert.deepEqual(partSize({ width: 551.2 }), { width: 551 });
  assert.deepEqual(partSize({ width: 600, height: 329.5 }), { width: 600, height: 330 });
  assert.deepEqual(partSize({ width: -5, height: 200, depth: 3 }), { height: 200 });
  for (const raw of [null, undefined, 600, 'wide', [], {}, { width: 0 }, { width: NaN, height: Infinity }, { width: '600' }]) assert.equal(partSize(raw), null);
});

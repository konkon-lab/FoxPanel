import test from 'node:test';
import assert from 'node:assert/strict';
import { createLink } from '../src/component-host/link.ts';
import { Owned } from '../src/component-host/owned.ts';
import { pagesPart } from '../src/component-host/pages.ts';
import type { FromProcess } from '../src/shared/host-protocol.ts';

// 释放全部登记的项，返回释放的项数
function releaseAll(owned: Owned): number {
  let released = 0;
  owned.release(fn => {
    released++;
    fn();
  });
  return released;
}

test('组件占用的资源：卸载时按登记的逆序逐项释放后清空；已单独释放的项不重复释放', () => {
  const owned = new Owned();
  const done: string[] = [];
  owned.add(() => done.push('a'));
  const dropB = owned.add(() => done.push('b'));
  owned.add(() => done.push('c'));
  dropB();
  assert.deepEqual(done, ['b']);
  assert.equal(releaseAll(owned), 2);
  assert.deepEqual(done, ['b', 'c', 'a']);
  assert.equal(releaseAll(owned), 0);
  assert.equal(done.length, 3);
});

test('组件占用的资源：组件卸载后登记的项当即释放，不留在表里；卸载过程中 released 已为真', () => {
  const owned = new Owned();
  const done: string[] = [];
  owned.add(() => done.push(`kept ${owned.released}`));
  assert.equal(owned.released, false);
  assert.equal(releaseAll(owned), 1);
  owned.add(() => done.push('late add'));
  owned.hold(() => done.push('late hold')).forget();
  assert.deepEqual([done, owned.released], [['kept true', 'late add', 'late hold'], true]);
  assert.equal(releaseAll(owned), 0);
});

test('组件占用的资源：hold 登记的项在卸载时释放；forget 后不释放，卸载时要释放的项数不随反复登记、移除而增长', () => {
  const owned = new Owned();
  let closed = 0;
  for (let i = 0; i < 100; i++) owned.hold(() => closed++).forget();
  const kept = owned.hold(() => closed++);
  assert.deepEqual([releaseAll(owned), closed], [1, 1]);
  // 释放后再 forget：不做任何操作
  kept.forget();
  assert.deepEqual([releaseAll(owned), closed], [0, 1]);
});

test('组件占用的资源：反复打开并关闭面板页面、画布页面，关闭的不再登记；组件卸载时仍打开的页面各关闭一次，留在宿主处', () => {
  const posted: FromProcess[] = [];
  const pages = pagesPart(createLink(m => { posted.push(m); }), () => assert.fail('没有需关闭的句柄'));
  const owned = new Owned();
  const panels = pages.panelsFor('a.vr', owned);
  const canvas = pages.canvasFor('a.vr', owned);
  const open = [() => panels.open('a.clock'), () => canvas.open('sheet.js', { width: 100, height: 50, scale: 1, fps: 30 })];
  for (let i = 0; i < 20; i++) for (const page of open) page().close();
  const kept = open.map(page => page());
  posted.length = 0;
  assert.equal(releaseAll(owned), 2);
  for (const page of kept) page.close();
  assert.deepEqual(posted, ['a.vr/sheet.js', 'a.clock'].map(id => ({ t: 'pnClose', component: 'a.vr', id, linger: true })));
});

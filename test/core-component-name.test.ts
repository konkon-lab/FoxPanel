import test from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentRow } from '../src/shared/public/components.ts';

// store.ts 加载时读 window.fox：放一个空的假对象之后导入
Object.assign(globalThis, { window: { fox: {} } });
const { componentName, store } = await import('../src/renderer/store.ts');

test('componentName：重命名过的用重命名表里的名字，和组件页一致；没重命名的按界面语言取清单里的名字，没有这个组件时是 id', () => {
  store.comps.rows = [
    { id: 'a.one', name: { 'zh-Hans': '甲', en: 'One' } } as ComponentRow,
    { id: 'a.two', name: { 'zh-Hans': '乙', en: 'Two' } } as ComponentRow,
  ];
  store.settings.components.names = { 'a.one': '我的甲', 'gone': '不在' };
  assert.equal(componentName('a.one', 'en'), '我的甲');
  assert.equal(componentName('a.two', 'en'), 'Two');
  assert.equal(componentName('a.two', 'zh-Hans'), '乙');
  assert.equal(componentName('gone', 'en'), 'gone');
  // 重命名表里是空串时按清单里的名字
  store.settings.components.names = { 'a.one': '' };
  assert.equal(componentName('a.one', 'zh-Hans'), '甲');
});

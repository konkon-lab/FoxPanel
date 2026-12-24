// 组件页的选中项：由宿主保存的页内位置得出选中的组件或分组；改变选中项时不离开当前页面。
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { nav, openPage } from './window-a-stub.ts';

const { openComponent, openGroup, PAGE, select, selection } = await import('../components/window-components/src/selection.ts');
const { groupKey } = await import('../components/window-components/src/comp-tree.ts');
const { packKey } = await import('../components/_shared/window/packs.ts');
const { BROKEN_KEY } = await import('../components/_shared/window/unusable.ts');

const picked = (): [string | null, string | null] => [selection.component, selection.group];
beforeEach(() => openPage('other'));

test('选中项：组件 id 是组件，带冒号的是分组、组合包或「加载失败」；两者最多一个', () => {
  openComponent('yanuo.demo');
  assert.deepEqual([nav.page, nav.at], [PAGE, 'yanuo.demo']);
  assert.deepEqual(picked(), ['yanuo.demo', null]);
  for (const key of [groupKey('a1'), packKey('@scope/foxpanel-pack-demo'), BROKEN_KEY]) {
    openGroup(key);
    assert.deepEqual([nav.page, nav.at], [PAGE, key]);
    assert.deepEqual(picked(), [null, key]);
  }
  select(null);
  assert.deepEqual([nav.page, nav.at], [PAGE, null]);
  assert.deepEqual(picked(), [null, null]);
});

test('选中项：显示着别的页面时为空，该页的位置不当作选中项；select 不把用户带回组件页', () => {
  openPage('other', 'yanuo.demo');
  assert.deepEqual(picked(), [null, null]);
  select('yanuo.demo');
  assert.deepEqual([nav.page, nav.at], ['other', 'yanuo.demo']);
});

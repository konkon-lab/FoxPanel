// 组件从应用信息取自己的名字(components/_shared/own-name.ts)。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { ownName } from '../components/_shared/own-name.ts';

const contextOf = (id: string): Pick<MainContext, 'id' | 'app'> => {
  const components = [{ id: 'x.other', name: 'Other' }, { id: 'x.own', name: { 'zh-Hans': '组件名', en: 'Own' } }];
  return { id, app: { info: { components } } } as unknown as Pick<MainContext, 'id' | 'app'>;
};

test('自己的名字：按 id 从应用信息取，原样返回各语言的文字；应用信息里没有本组件时抛出', () => {
  assert.deepEqual(ownName(contextOf('x.own')), { 'zh-Hans': '组件名', en: 'Own' });
  assert.throws(() => ownName(contextOf('x.none')), { message: 'x.none is not in the app info' });
});

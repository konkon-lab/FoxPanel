// 组件从应用信息取自己的名字(components/_shared/own-name.ts)。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ownName } from '../components/_shared/own-name.ts';
import { loadMain } from './component-context.ts';

// id 组件加载时取得的名字；取不到时加载失败
async function nameOf(t: TestContext, id: string): Promise<unknown> {
  const entry = { active: true, manifest: { requires: {} } };
  const components = [{ ...entry, id: 'x.other', name: 'Other' }, { ...entry, id: 'x.own', name: { 'zh-Hans': '组件名', en: 'Own' } }];
  let name: unknown;
  await loadMain(t, { apply: ctx => { name = ownName(ctx); } }, { id, app: { info: { components } } });
  return name;
}

test('自己的名字：按 id 从应用信息取，原样返回各语言的文字；应用信息里没有本组件时抛出', async t => {
  assert.deepEqual(await nameOf(t, 'x.own'), { 'zh-Hans': '组件名', en: 'Own' });
  await assert.rejects(nameOf(t, 'x.none'), { message: 'x.none is not in the app info' });
});

// 组件详情里由宿主保存的设置一节(components/_shared/window/HostSettings.vue)：市场组件的组件来源和安装脚本。
// 宿主的接口是 window-a-stub.ts：文案显示为键，改动记在 patches。这个文件同时是组件代码里的 naive-ui，所以组件在各测试里用 load() 加载。
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h } from 'vue';
import { byTag, fire, flush, load, mount, textOf, type FakeNode } from './fake-nodes.ts';
import { patches, reply, store } from './window-a-stub.ts';
import { DEFAULT_MARKET } from '../src/shared/types.ts';

export const NDropdown = defineComponent({ inheritAttrs: false, setup: (_, { attrs, slots }) => () => h('dropdown', attrs, slots['default']?.()) });

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'naive-ui' ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

beforeEach(() => {
  patches.length = 0;
  reply.next = { ok: true };
  store.settings.components.market = { ...DEFAULT_MARKET };
});

// 各设置项的 [键, 值]
const shown = (root: FakeNode): unknown[][] => byTag(root, 'setting-control').map(n => [n.props['field'], n.props['value']]);
async function update(root: FakeNode, key: string, value: unknown): Promise<void> {
  fire(byTag(root, 'setting-control').find(n => n.props['field'] === key) ?? assert.fail(`没有设置项 ${key}`), 'onUpdate', value);
  await flush();
}
const source = (id: string): Promise<FakeNode> => load('../components/window-market/src/SourceSection.vue').then(c => mount(c, () => ({ id })));

test('组件来源和安装脚本：只显示在市场组件自己的详情里，值取自宿主保存的设置', async () => {
  assert.deepEqual(shown(await source('x.other')), []);
  const root = await source('yanuo.window-market');
  assert.deepEqual(shown(root), [['registry', DEFAULT_MARKET.registry], ['scripts', false]]);
  store.settings.components.market = { registry: 'https://example.com', scripts: true };
  await flush();
  assert.deepEqual(shown(root), [['registry', 'https://example.com'], ['scripts', true]]);
});

test('组件来源和安装脚本：改一项时立即交给宿主保存，另一项保持不变；「恢复默认值」保存默认的值', async () => {
  store.settings.components.market = { registry: 'https://example.com', scripts: true };
  const root = await source('yanuo.window-market');
  await update(root, 'registry', ' http://localhost:4873 ');
  await update(root, 'scripts', false);
  const [registry, scripts] = byTag(root, 'dropdown');
  for (const menu of [registry, scripts]) fire(menu ?? assert.fail('没有菜单'), 'onSelect', 'reset');
  await flush();
  assert.deepEqual(patches, [
    { kind: 'market', market: { registry: 'http://localhost:4873', scripts: true } }, { kind: 'market', market: { registry: 'https://example.com', scripts: false } },
    { kind: 'market', market: { registry: DEFAULT_MARKET.registry, scripts: true } }, { kind: 'market', market: { registry: 'https://example.com', scripts: false } },
  ]);
});

test('组件来源：不是 http(s) 地址时不保存，保存失败时原因显示在说明的位置，下一次保存成功后恢复说明', async () => {
  const root = await source('yanuo.window-market');
  for (const bad of ['', 'registry.npmjs.org', 'ftp://x', 'https://', 'https://a b']) await update(root, 'registry', bad);
  assert.deepEqual(patches, []);
  assert.match(textOf(root), /mk\.registryInvalid/);
  reply.next = { ok: false, error: 'disk full' };
  await update(root, 'registry', 'https://registry.npmjs.org');
  assert.match(textOf(root), /disk full/);
  assert.doesNotMatch(textOf(root), /mk\.registryInvalid/);
  const hint = '下载组件所用的 npm 仓库';
  assert.ok(!textOf(root).includes(hint));
  reply.next = { ok: true };
  await update(root, 'registry', 'https://registry.npmjs.org');
  assert.ok(textOf(root).includes(hint));
  assert.doesNotMatch(textOf(root), /disk full/);
});

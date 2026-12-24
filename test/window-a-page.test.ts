// 把组件页挂载到模拟渲染器上测试(fake-nodes.ts)，宿主的接口是 window-a-stub.ts：文案显示为键，改动记在 patches。
// 这个文件同时是组件页代码里的 naive-ui，所以组件在各测试里用 load() 加载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h } from 'vue';
import type { ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';
import { byTag, fire, flush, load, mount, type FakeNode } from './fake-nodes.ts';
import { nav, patches, store } from './window-a-stub.ts';

// 组件库的控件：画成同名的节点，属性和处理函数原样记在节点上；对话框打开时才画内容
const control = (tag: string) => defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs, slots }) => () => (tag === 'n-modal' && attrs['show'] !== true ? null : h(tag, attrs, slots['default']?.())),
});
export const NButton = control('n-button');
export const NDropdown = control('n-dropdown');
export const NInput = control('n-input');
export const NModal = control('n-modal');
export const NSwitch = control('n-switch');

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'naive-ui' ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

const toggle = (key: string): SettingDef => ({ key, type: 'toggle', label: key, default: false });
const row = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({
  id, form: 'service', name: id, version: '1.0.0', author: 'x', license: 'MIT', folder: id, active: true, on: true, code: false, dev: false,
  settings: [], sections: [{ keys: (more.settings ?? []).map(d => d.key) }], config: {}, secrets: {}, secretHints: {}, ...more,
});

// 打开组件页，选中 at 这个组件
async function open(rows: ComponentRow[], at: string): Promise<FakeNode> {
  Object.assign(store.comps, { rows, packs: [], broken: [] });
  store.settings.components.groups = rows.map(r => r.id);
  patches.length = 0;
  Object.assign(nav, { page: 'components', at });
  return mount(await load('../components/window-components/src/ComponentsPage.vue'));
}
const shown = (root: FakeNode): Record<string, unknown> => Object.fromEntries<unknown>(byTag(root, 'setting-control').map(n => [String(n.props['field']), n.props['value']]));
const field = (root: FakeNode, key: string): FakeNode => byTag(root, 'setting-control').find(n => n.props['field'] === key) ?? assert.fail(`没有设置项 ${key}`);
const button = (root: FakeNode, title: string): FakeNode => byTag(root, 'button').find(n => n.props['title'] === title) ?? assert.fail(`没有按钮 ${title}`);

test('组件详情：设置在别处改了时，未编辑的项显示新值，已编辑的项保留；保存只提交编辑过的项', async () => {
  const settings = [toggle('sound'), toggle('dark')];
  const root = await open([row('x.demo', { settings, config: { sound: false, dark: false } })], 'x.demo');
  assert.deepEqual(shown(root), { sound: false, dark: false });
  assert.equal(button(root, 'cp.save').props['disabled'], true);

  // 只有别处的改动：显示新值，没有未保存的改动
  store.comps.rows = [row('x.demo', { settings, config: { sound: false, dark: true } })];
  await flush();
  assert.deepEqual(shown(root), { sound: false, dark: true });
  assert.equal(button(root, 'cp.save').props['disabled'], true);

  fire(field(root, 'sound'), 'onUpdate', true);
  store.comps.rows = [row('x.demo', { settings, config: { sound: false, dark: false } })];
  await flush();
  assert.deepEqual(shown(root), { sound: true, dark: false });
  fire(button(root, 'cp.save(cp.unsaved)'), 'onClick');
  await flush();
  assert.deepEqual(patches, [{ kind: 'configs', id: 'x.demo', values: { sound: true } }]);
});

// 设置页：登记的配置项和组件自行读写的设置项的显示、搜索和保存。
// 这个文件同时是组件代码里的 @konkon-lab/foxpanel-window 和 naive-ui，所以组件在各测试里用 load() 加载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h, reactive, ref } from 'vue';
import type { WindowSettingRow } from '@konkon-lab/foxpanel-sdk';
import { byTag, flush, load, mount, textOf as shownText, type FakeNode } from './fake-nodes.ts';
import { isVisible, textOf } from '../src/shared/manifest.ts';
import { defineMessages } from '../src/shared/messages.ts';
import type { Locale } from '../src/shared/public/base.ts';
import type { ComponentRow } from '../src/shared/public/components.ts';
import type { SettingDef } from '../src/shared/public/manifest.ts';

export { defineMessages, isVisible, textOf };
export const locale = ref<Locale>('zh-Hans');
export const t = (key: string): string => key;
export const store = reactive({ comps: { rows: [] as ComponentRow[] } });
// 设置页的登记
interface Registered {
  id: string;
  title: string;
  owner: string;
  keys: string[] | null;
  rows: WindowSettingRow[];
  component: unknown;
}
export const windows = reactive({ settings: [] as Registered[] });
// 保存到组件配置的改动：[组件 id, 键, 值]
const saved: unknown[][] = [];
export const setConfig = (id: string, key: string, value: unknown): void => { saved.push([id, key, value]); };
export const NButton = defineComponent({ render: () => h('button') });
// 搜索框和文字框画成 input 节点，控件画成 control 节点，属性是设置的键、值和发 update 的处理函数
export const NInput = defineComponent({ inheritAttrs: false, setup: (_, { attrs }) => () => h('input', { value: attrs['value'], onUpdate: attrs['onUpdate:value'] }) });
export const SettingControl = defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs }) => () => h('control', { field: (attrs['def'] as SettingDef).key, value: attrs['value'], onUpdate: attrs['onUpdate'] }),
});

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@konkon-lab/foxpanel-window') return { url: import.meta.url, shortCircuit: true };
    if (specifier === 'naive-ui' && context.parentURL?.includes('/window-settings/src/')) return { url: import.meta.url, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const toggle = (key: string, label: string, description: string): SettingDef => ({ type: 'toggle', key, label, description, default: false });

// 组件 a.comp 登记的一节：配置项 sound，和由它读写的 dark；dark 为 true 时保存失败
const own = reactive({ dark: false });
const darkRow: WindowSettingRow = {
  def: toggle('dark', '深色', '面板的外观'),
  get: () => own.dark,
  set: v => {
    if (own.dark) return Promise.reject(new Error('disk full'));
    own.dark = v === true;
    return Promise.resolve();
  },
};
store.comps.rows = [{ id: 'a.comp', active: true, config: { sound: true }, settings: [toggle('sound', '按键音', '按下时播放')] } as unknown as ComponentRow];
windows.settings = [{ id: 'look', title: '外观', owner: 'a.comp', keys: null, rows: [darkRow], component: null }];

// 页面上各控件的 [键, 值]
const shown = (root: FakeNode): unknown[][] => byTag(root, 'control').map(n => [n.props['field'], n.props['value']]);
const update = async (node: FakeNode | undefined, value: unknown): Promise<void> => {
  (node?.props['onUpdate'] as (v: unknown) => void)(value);
  await flush();
};

test('设置页：组件自行读写的设置项排在配置项之后，经登记的 set 保存，显示 get 给出的值；配置项仍保存到组件的配置', async () => {
  own.dark = false;
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  assert.deepEqual(shown(root), [['sound', true], ['dark', false]]);
  await update(byTag(root, 'control')[1], true);
  assert.deepEqual(shown(root), [['sound', true], ['dark', true]]);
  assert.deepEqual(saved.splice(0), []);
  await update(byTag(root, 'control')[0], false);
  assert.deepEqual(saved.splice(0), [['a.comp', 'sound', false]]);
});

test('设置页：组件自行读写的设置项保存失败时，原因显示在说明的位置，下一次保存成功后恢复说明', async () => {
  own.dark = true;
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  await update(byTag(root, 'control')[1], false);
  assert.match(shownText(root), /disk full/);
  assert.doesNotMatch(shownText(root), /面板的外观/);
  own.dark = false;
  await update(byTag(root, 'control')[1], true);
  assert.match(shownText(root), /面板的外观/);
  assert.doesNotMatch(shownText(root), /disk full/);
});

test('设置页：搜索按名字和说明逐行过滤组件自行读写的设置项，匹配节标题时整节显示', async () => {
  own.dark = false;
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  const search = async (text: string): Promise<unknown[]> => {
    await update(byTag(root, 'input')[0], text);
    return shown(root).map(([key]) => key);
  };
  assert.deepEqual(await search('深色'), ['dark']);
  assert.deepEqual(await search('面板的'), ['dark']);
  assert.deepEqual(await search('按键音'), ['sound']);
  assert.deepEqual(await search('外观'), ['sound', 'dark']);
  assert.deepEqual(await search('没有这一项'), []);
});

// 设置页：登记的配置项和组件自行读写的设置项的显示、搜索和保存；设置组件登记的各节、应用设置各行，关闭询问的「记住」。
// 这个文件同时是组件代码里的 @konkon-lab/foxpanel-window 和 naive-ui，所以组件在各测试里用 load()、import() 加载。
import test, { beforeEach, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h, reactive, ref, watch } from 'vue';
import type { WindowSettingRow, WindowSettings, WindowSlot } from '@konkon-lab/foxpanel-sdk';
import { loadWindow } from './component-context.ts';
import { byTag, fire, flush, load, mount, textOf as shownText, type FakeNode } from './fake-nodes.ts';
import { storedParts } from './window-context.ts';
import { textOf } from '../src/shared/manifest.ts';
import { isVisible } from '../src/shared/schema.ts';
import { defineMessages } from '../src/shared/messages.ts';
import type { Locale } from '../src/shared/public/base.ts';
import type { ComponentPatch, ComponentResult, ComponentRow } from '../src/shared/public/components.ts';
import type { AppSettings, Settings } from '../src/shared/public/fox.ts';
import type { SettingDef } from '../src/shared/public/manifest.ts';
import { DEFAULT_APP } from '../src/shared/types.ts';
import { compareVersions } from '../src/shared/version.ts';

export { compareVersions, defineMessages, isVisible, textOf };
export const locale = ref<Locale>('zh-Hans');
export const t = (key: string): string => key;
export const store = reactive({
  comps: { rows: [] as ComponentRow[] },
  settings: { language: 'system', app: { ...DEFAULT_APP } } as Pick<Settings, 'language' | 'app'>,
  version: '1.0.0', dataDir: 'C:\\data', update: { state: 'idle' },
});
// 设置页的登记
export const windows = reactive({ settings: [] as Required<WindowSettings & { owner: string }>[] });
// 保存到组件配置的改动
const saved: ComponentPatch[] = [];
// 交给宿主的调用：[接口, 参数]；应用设置和界面语言保存后推回 store
const calls: unknown[][] = [];
let diskFull = false;   // 为真时应用设置和组件配置保存失败
export const fox = {
  compSet(patch: ComponentPatch): Promise<ComponentResult> {
    if (diskFull) return Promise.resolve({ ok: false, error: 'disk full' });
    saved.push(patch);
    return Promise.resolve({ ok: true });
  },
  setApp(patch: Partial<AppSettings>): Promise<void> {
    calls.push(['setApp', patch]);
    if (diskFull) return Promise.reject(new Error('disk full'));
    store.settings.app = { ...store.settings.app, ...patch };
    return Promise.resolve();
  },
  setLanguage(lang: Settings['language']): Promise<void> {
    calls.push(['setLanguage', lang]);
    store.settings.language = lang;
    return Promise.resolve();
  },
  closeAnswer(action: string | null): void { calls.push(['closeAnswer', action]); },
  logWrite(...args: unknown[]): void { calls.push(['logWrite', ...args]); },
  onCloseAsk(): void { /* 测试直接修改 asking */ },
  onVirtualMic(): void { /* 不推送 */ },
  virtualMic: (): Promise<never> => new Promise(() => { /* 不应答 */ }),
};
export const NButton = defineComponent({ inheritAttrs: false, setup: (_, { attrs, slots }) => () => h('button', { onClick: attrs['onClick'] }, slots['default']?.()) });
// 搜索框、文字框、复选框画成 input 节点
const field = (event: string) => defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs }) => () => h('input', { value: attrs['value'] ?? attrs['checked'], onUpdate: attrs[event], onBlur: attrs['onBlur'] }),
});
export const NInput = field('onUpdate:value');
export const NCheckbox = field('onUpdate:checked');
export const NSelect = field('onUpdate:value');
export const useThemeVars = (): { errorColor: string } => ({ errorColor: '' });
export const NModal = defineComponent({ props: { show: Boolean }, setup: (props, { slots }) => () => (props.show ? h('modal', slots['default']?.()) : null) });
// 控件画成 control 节点，属性是设置的键、显示的值和发 update 的处理函数；同步进器、滑块一样，保留自己发出的值，直到 value 变化
export const SettingControl = defineComponent((props: { def: SettingDef; value: unknown }, { emit }) => {
  const own = ref(props.value);
  watch(() => props.value, v => { own.value = v; });
  const update = (v: unknown): void => {
    own.value = v;
    emit('update', v);
  };
  return () => h('control', { field: props.def.key, value: own.value, onUpdate: update });
}, { props: ['def', 'value'], emits: ['update'], inheritAttrs: false });

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@konkon-lab/foxpanel-window') return { url: import.meta.url, shortCircuit: true };
    if (specifier === 'naive-ui' && context.parentURL?.includes('/components/')) return { url: import.meta.url, shortCircuit: true };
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
const component = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({ id, active: true, config: {}, settings: [], ...more }) as unknown as ComponentRow;

beforeEach(() => {
  own.dark = false;
  diskFull = false;
  saved.length = 0;
  calls.length = 0;
  store.settings = { language: 'system', app: { ...DEFAULT_APP } };
  store.comps.rows = [component('a.comp', { config: { sound: true }, settings: [toggle('sound', '按键音', '按下时播放')] })];
  windows.settings = [{ id: 'look', title: '外观', order: 0, owner: 'a.comp', keys: ['sound'], rows: [darkRow], component: null }];
});

// 页面上各控件的 [键, 值]
const shown = (root: FakeNode): unknown[][] => byTag(root, 'control').map(n => [n.props['field'], n.props['value']]);
const update = async (node: FakeNode | undefined, value: unknown): Promise<void> => {
  (node?.props['onUpdate'] as (v: unknown) => void)(value);
  await flush();
};
// 在搜索框里输入文字后，页面上各控件的键
const search = async (root: FakeNode, text: string): Promise<unknown[]> => {
  await update(byTag(root, 'input')[0], text);
  return shown(root).map(([key]) => key);
};

test('设置页：组件自行读写的设置项排在配置项之后，经登记的 set 保存，显示 get 给出的值；配置项仍保存到组件的配置', async () => {
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  assert.deepEqual(shown(root), [['sound', true], ['dark', false]]);
  await update(byTag(root, 'control')[1], true);
  assert.deepEqual(shown(root), [['sound', true], ['dark', true]]);
  assert.deepEqual(saved, []);
  await update(byTag(root, 'control')[0], false);
  assert.deepEqual(saved, [{ kind: 'configs', id: 'a.comp', values: { sound: false } }]);
});

test('设置页：配置项保存失败时，控件和文字框回到保存着的值，控件不重建(焦点保留)，原因显示在说明的位置；再次修改仍交给宿主保存', async () => {
  store.comps.rows = [component('a.comp', {
    config: { volume: 0.5, name: '甲' },
    settings: [{ type: 'number', key: 'volume', label: '音量', default: 1 }, { type: 'text', key: 'name', label: '名字', default: '' }],
  })];
  windows.settings = [{ id: 'look', title: '外观', order: 0, owner: 'a.comp', keys: ['volume', 'name'], rows: [], component: null }];
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  const name = (): FakeNode => byTag(root, 'input')[1] ?? assert.fail('没有文字框');
  // 在文字框里输入后离开
  const rename = async (text: string): Promise<void> => {
    await update(name(), text);
    fire(name(), 'onBlur');
    await flush();
  };
  const volume = byTag(root, 'control')[0];
  diskFull = true;
  await update(volume, 0.9);
  assert.deepEqual(shown(root), [['volume', 0.5]]);
  assert.ok(byTag(root, 'control')[0] === volume, '控件重建了');
  assert.match(shownText(root), /disk full/);
  await rename('乙');
  assert.equal(name().props['value'], '甲');
  diskFull = false;
  await update(volume, 0.9);
  await rename('乙');
  assert.deepEqual(saved, [{ kind: 'configs', id: 'a.comp', values: { volume: 0.9 } }, { kind: 'configs', id: 'a.comp', values: { name: '乙' } }]);
  assert.doesNotMatch(shownText(root), /disk full/);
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
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  assert.deepEqual(await search(root, '深色'), ['dark']);
  assert.deepEqual(await search(root, '面板的'), ['dark']);
  assert.deepEqual(await search(root, '按键音'), ['sound']);
  assert.deepEqual(await search(root, '外观'), ['sound', 'dark']);
  assert.deepEqual(await search(root, '没有这一项'), []);
});

// 加载设置组件，它登记的各节按顺序放进登记表；自定义内容不放进去。slots 是它登记的插槽内容
const SETTINGS = 'a.settings';
const slots: WindowSlot[] = [];
async function register(t: TestContext): Promise<WindowSettings[]> {
  const sections: WindowSettings[] = [];
  slots.length = 0;
  const off = (): void => undefined;
  const { default: plugin } = await import('../components/window-settings/src/window.ts');
  await loadWindow(t, plugin, {
    ...storedParts().parts, i18n: { define: () => undefined },
    window: { page: () => off, slot: s => { slots.push(s); return off; }, settings: s => { sections.push(s); return off; } },
  });
  sections.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  store.comps.rows = [component(SETTINGS)];
  windows.settings = sections.map(s => ({ order: 0, keys: [], rows: [], ...s, owner: SETTINGS, component: null }));
  return sections;
}

test('设置组件：登记的各节依次为常规、显卡、虚拟麦克风、外观、更新与关于，显卡和虚拟麦克风两节只有自定义内容', async t => {
  const sections = await register(t);
  assert.deepEqual(sections.map(s => [s.id, s.component !== undefined, s.rows?.map(r => r.def.key) ?? []]), [
    ['general', false, ['language', 'closeAction', 'admin']], ['graphics', true, []], ['virtual-mic', true, []], ['look', false, ['theme', 'zoom']],
    ['about', true, ['autoCheck', 'autoDownload', 'prerelease']], ['about', true, []],
  ]);
});

test('设置组件：关闭询问和新版本弹窗登记在整个窗口上', async t => {
  await register(t);
  const dialogs = await Promise.all(['CloseDialog', 'UpdateDialog'].map(name => load(`../components/window-settings/src/${name}.vue`)));
  assert.deepEqual(slots.map(s => [s.type, dialogs.findIndex(d => d === s.component)]), [['app', 0], ['app', 1]]);
});

test('设置组件：应用设置各行显示宿主保存的值，改动只交给宿主，不写入组件的配置；加载时不修改宿主的值', async t => {
  store.settings = { language: 'ja', app: { ...DEFAULT_APP, theme: 'dark', zoom: 1.25, admin: true } };
  await register(t);
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  assert.deepEqual(calls, []);
  assert.deepEqual(shown(root), [
    ['language', 'ja'], ['closeAction', 'ask'], ['admin', true], ['theme', 'dark'], ['zoom', 1.25],
    ['autoCheck', true], ['autoDownload', true], ['prerelease', true],
  ]);
  const controls = byTag(root, 'control');
  for (const [i, value] of ['en', 'quit', false, 'light', 0.9, false, false, false].entries()) await update(controls[i], value);
  assert.deepEqual(calls, [
    ['setLanguage', 'en'], ['setApp', { closeAction: 'quit' }], ['setApp', { admin: false }], ['setApp', { theme: 'light' }], ['setApp', { zoom: 0.9 }],
    ['setApp', { autoCheck: false }], ['setApp', { autoDownload: false }], ['setApp', { prerelease: false }],
  ]);
  assert.deepEqual(shown(root).map(([, value]) => value), ['en', 'quit', false, 'light', 0.9, false, false, false]);
  assert.deepEqual(saved, []);
});

test('设置组件：按名字和说明能搜索到应用设置的各行', async t => {
  await register(t);
  const root = mount(await load('../components/window-settings/src/SettingsPage.vue'));
  assert.deepEqual(await search(root, '主题'), ['theme']);
  assert.deepEqual(await search(root, '缩放'), ['zoom']);
  assert.deepEqual(await search(root, 'UAC'), ['admin']);
  assert.deepEqual(await search(root, '测试版'), ['prerelease']);
});

test('关闭询问：勾选「记住」时在回答之前把选择保存到应用设置，保存失败时记一行警告后仍回答；未勾选或取消时不保存', async () => {
  const { asking } = await import('../components/window-settings/src/ask.ts');
  const root = mount(await load('../components/window-settings/src/CloseDialog.vue'));
  // 打开对话框，按需勾选「记住」，点击文案为 key 的按钮
  const answer = async (key: string, remember: boolean): Promise<unknown[][]> => {
    asking.value = true;
    await flush();
    if (remember) await update(byTag(root, 'input')[0], true);
    const button = byTag(root, 'button').find(b => shownText(b) === key);
    assert.ok(button, key);
    fire(button, 'onClick');
    await flush();
    return calls.splice(0);
  };
  assert.deepEqual(await answer('tray.quit', true), [['setApp', { closeAction: 'quit' }], ['closeAnswer', 'quit']]);
  assert.deepEqual(await answer('tray.minimizeToTray', false), [['closeAnswer', 'tray']]);
  assert.deepEqual(await answer('tray.cancel', true), [['closeAnswer', null]]);
  diskFull = true;
  assert.deepEqual(await answer('tray.quit', true), [
    ['setApp', { closeAction: 'quit' }], ['logWrite', 'yanuo.window-settings', 'close action save failed: disk full', 'warn'], ['closeAnswer', 'quit'],
  ]);
});

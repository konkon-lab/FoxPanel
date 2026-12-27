// 把组件页挂载到模拟渲染器上测试(fake-nodes.ts)，宿主的接口是 window-a-stub.ts：文案显示为键，改动记在 patches。
// 组件页代码里的 naive-ui 是 naive-stub.ts，所以组件在各测试里用 load() 加载。
import test from 'node:test';
import assert from 'node:assert/strict';
import { defineComponent, h, reactive } from 'vue';
import type {
  ComponentResult, ComponentRow, MarketItem, PendingInstall, SettingDef, WindowComponentsService, WindowPage, WindowServices, WindowSettings, WindowSettingsService,
} from '@konkon-lab/foxpanel-sdk';
import { loadWindow, type LoadedComponent, type Parts } from './component-context.ts';
import { componentRow as row, offer } from './component-row.ts';
import { byClass, byTag, fire, flush, load, mount, textOf, type, undo, type FakeNode } from './fake-nodes.ts';
import './naive-stub.ts';
import { addTo } from '../src/renderer/table.ts';
import { market, nav, npmOps, openPage, patches, reply, store, verified } from './window-a-stub.ts';

const toggle = (key: string): SettingDef => ({ key, type: 'toggle', label: key, default: false });
const off = (): void => undefined;   // 不起作用的撤销函数

// 打开组件页，选中 at 这个组件
async function open(rows: ComponentRow[], at: string): Promise<FakeNode> {
  Object.assign(store.comps, { rows, packs: [], unusable: [] });
  store.settings.components.groups = rows.map(r => r.id);
  patches.length = 0;
  Object.assign(nav, { page: 'components', at });
  return mount(await load('../components/window-components/src/ComponentsPage.vue'));
}
const shown = (root: FakeNode): Record<string, unknown> => Object.fromEntries<unknown>(byTag(root, 'setting-control').map(n => [String(n.props['field']), n.props['value']]));
const field = (root: FakeNode, key: string): FakeNode => byTag(root, 'setting-control').find(n => n.props['field'] === key) ?? assert.fail(`没有设置项 ${key}`);
const button = (root: FakeNode, title: string): FakeNode => byTag(root, 'button').find(n => n.props['title'] === title) ?? assert.fail(`没有按钮 ${title}`);

test('组件管理：开发者模式由宿主保存，没有设置组件时显示在自己的详情里，有设置组件时登记到设置页「常规」', async t => {
  const SELF = 'yanuo.window-components';
  const { default: plugin } = await import('../components/window-components/src/window.ts');
  const registered: WindowSettings[] = [];   // 登记到设置页的各节
  let remove = off;                          // 撤销组件详情里的一节
  undo.push(() => { remove(); });
  // 加载组件管理；provided 是设置组件给出的服务
  const start = (provided: Parts<WindowServices>): Promise<LoadedComponent> => loadWindow(t, plugin, {
    i18n: { define: off },
    window: {
      page: () => off,
      settings: s => { registered.push(s); return off; },
      add: (table, e) => remove = addTo(table, { owner: SELF, component: e.component, order: e.order ?? 0, index: 0, area: '' }) ?? assert.fail('登记表不存在'),
    },
  }, { provided });
  store.settings.components.devMode = true;
  const alone = await start({});

  const root = await open([row(SELF), row('x.demo')], SELF);
  assert.deepEqual(patches, []);
  assert.deepEqual(shown(root), { devMode: true });
  fire(field(root, 'devMode'), 'onUpdate', false);
  await flush();
  assert.deepEqual(patches, [{ kind: 'devMode', on: false }]);
  nav.at = 'x.demo';
  await flush();
  assert.deepEqual(shown(root), {});

  nav.at = SELF;
  await flush();
  assert.deepEqual([shown(root), registered], [{ devMode: true }, []]);
  await alone.unload();
  remove();
  const section = (id: string): WindowSettingsService['sections']['general'] => ({ id, title: '', order: 0 });
  await start({ settings: { sections: { general: section('general'), look: section('look'), about: section('about') }, edits: () => false } });
  await flush();
  assert.deepEqual(shown(root), {});
  assert.deepEqual(registered.map(s => [s.id, s.order, s.rows?.map(r => [r.def.key, r.get()])]), [['general', 3, [['devMode', true]]]]);
});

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

test('组件详情：切换组件后，上一个组件的控件迟到的提交不进入当前组件的草稿，两个组件选用同一个组件时也一样', async () => {
  const pick: SettingDef = { key: 'provider', type: 'provider', label: 'provider', service: 'synth', default: '' };
  const settings = [toggle('sound'), pick];
  const config = { sound: false, provider: 'x.synth' };
  const rows = [row('x.a', { settings, config }), row('x.b', { settings, config }), row('x.synth', { provides: [offer('synth')], settings: [toggle('fast')], config: { fast: false } })];
  const root = await open(rows, 'x.a');
  const [own, chosen] = [field(root, 'sound'), field(root, 'fast')];
  nav.at = 'x.b';
  await flush();
  fire(own, 'onUpdate', true);
  fire(chosen, 'onUpdate', true);
  await flush();
  assert.deepEqual(shown(root), { sound: false, provider: 'x.synth', fast: false });
  assert.equal(button(root, 'cp.save').props['disabled'], true);
});

test('组件详情的设置行：说明、控件、「⋯」菜单和下方的表格各在行内的位置，已编辑的行带改动标记；密钥验证失败的原因显示在说明的位置，再次操作时恢复说明', async () => {
  const settings: SettingDef[] = [
    { key: 'words', type: 'list', label: 'words', description: 'about words', fields: [{ key: 'text', label: 'text' }], default: [] },
    { key: 'key', type: 'secret', label: 'key', description: 'about key' },
  ];
  const root = await open([row('x.demo', { settings, config: { words: [] }, secrets: { key: true } })], 'x.demo');
  const rows = byClass(root, 'cfg');
  const [words, key] = rows;
  assert.ok(words && key && rows.length === 2);
  const about = (n: FakeNode): string[] => byTag(n, 'p').map(textOf);
  assert.deepEqual([words, key].map(n => [textOf(byTag(n, 'h3')[0]!), about(n), byTag(n, 'n-dropdown').length, String(n.props['class'])]), [
    ['words', ['about words'], 1, 'cfg inset'], ['key', ['about key'], 1, 'cfg inset'],
  ]);

  // 添加一行：表格在该行下方，该行带改动标记
  assert.deepEqual(byClass(words, 'below'), []);
  fire(byClass(words, 'add')[0]!, 'onClick');
  await flush();
  assert.equal(byTag(byClass(words, 'below')[0]!, 'table').length, 1);
  assert.deepEqual([words, key].map(n => n.props['class']), ['cfg inset dirty', 'cfg inset']);

  fire(button(key, 'cp.reveal'), 'onClick');
  await flush();
  assert.deepEqual([about(key), byClass(key, 'error').length], [['cp.verify.canceled'], 1]);
  verified.next = { ok: true, value: 'plain' };
  undo.push(() => { verified.next = { ok: false, error: 'canceled' }; });
  fire(button(key, 'cp.reveal'), 'onClick');
  await flush();
  assert.deepEqual(about(key), ['about key']);
});

test('组件详情：有未保存的设置时跳转，询问是否离开：留下时保留草稿，放弃时不保存，保存完成后离开；保存期间按钮不可点击，按 Esc 和点击遮罩不关闭', async () => {
  const root = await open([row('x.demo', { settings: [toggle('sound')], config: { sound: false } }), row('x.other')], 'x.demo');
  const dialog = (): FakeNode | undefined => byTag(root, 'n-modal')[0];
  const answers = (): FakeNode[] => byTag(dialog() ?? assert.fail('没有询问'), 'n-button');
  const leave = async (): Promise<void> => {
    openPage('components', 'x.other');
    await flush();
  };
  fire(field(root, 'sound'), 'onUpdate', true);
  await leave();
  const [asked, card] = [dialog()!, byTag(dialog()!, 'div')[0]!];
  assert.deepEqual([card.props['role'], card.props['aria-label'], answers().map(textOf)], ['dialog', 'cp.leaveTitle', ['cp.stay', 'cp.discard', 'cp.saveAndLeave']]);
  assert.equal(textOf(byTag(asked, 'p').find(n => n.props['id'] === asked.props['aria-describedby'])!), 'cp.leaveBody');
  assert.deepEqual([asked.props['close-on-esc'], asked.props['mask-closable']], [true, true]);

  fire(answers()[0]!, 'onClick');
  await flush();
  assert.deepEqual([dialog(), nav.at, shown(root)], [undefined, 'x.demo', { sound: true }]);

  // 保存未得到答复时
  let answer = (_r: ComponentResult): void => undefined;
  reply.next = new Promise(r => { answer = r; });
  undo.push(() => { reply.next = { ok: true }; });
  await leave();
  fire(answers()[2]!, 'onClick');
  await flush();
  assert.deepEqual([dialog()!.props['close-on-esc'], dialog()!.props['mask-closable'], answers().map(n => n.props['disabled'])], [false, false, [true, true, true]]);
  assert.equal(nav.at, 'x.demo');
  answer({ ok: true });
  await flush();
  assert.deepEqual([dialog(), nav.at, patches], [undefined, 'x.other', [{ kind: 'configs', id: 'x.demo', values: { sound: true } }]]);

  // 放弃
  nav.at = 'x.demo';
  await flush();
  fire(field(root, 'sound'), 'onUpdate', true);
  await leave();
  fire(answers()[1]!, 'onClick');
  await flush();
  assert.deepEqual([dialog(), nav.at, patches.length], [undefined, 'x.other', 1]);
});

test('组件详情：启用前确认草稿，取消或保存失败时保留改动，保存成功后才启用', async () => {
  const id = 'x.demo';
  const root = await open([row(id, { on: false, active: false, settings: [toggle('sound')], config: { sound: false } })], id);
  const enable = async (answer: string): Promise<void> => {
    fire(button(root, 'cp.enable'), 'onClick');
    await flush();
    const dialog = byTag(root, 'n-modal')[0] ?? assert.fail('没有询问');
    fire(byTag(dialog, 'n-button').find(n => textOf(n) === answer) ?? assert.fail(answer), 'onClick');
    await flush();
  };
  fire(field(root, 'sound'), 'onUpdate', true);
  await enable('cp.stay');
  assert.deepEqual([patches, shown(root)], [[], { sound: true }]);

  const save = { kind: 'configs', id, values: { sound: true } };
  reply.next = { ok: false, error: '保存失败' };
  undo.push(() => { reply.next = { ok: true }; });
  await enable('cp.saveAndLeave');
  assert.deepEqual([patches, shown(root)], [[save], { sound: true }]);
  reply.next = { ok: true };
  await enable('cp.saveAndLeave');
  assert.deepEqual(patches, [save, save, { kind: 'on', id, on: true }]);
});

test('组件详情：停用组合包子组件前确认主组件草稿，放弃修改时恢复已保存的值', async () => {
  const root = await open([
    row('x.main', { pack: 'pack', settings: [toggle('sound')], config: { sound: false } }),
    row('x.child', { pack: 'pack' }),
  ], 'x.main');
  store.comps.packs = [{ name: 'pack', title: 'pack', version: '1.0.0', main: 'x.main', ids: ['x.main', 'x.child'], lead: 'x.main' }];
  fire(field(root, 'sound'), 'onUpdate', true);
  await flush();
  fire(byTag(root, 'n-switch')[0]!, 'onUpdate:value', false);
  await flush();
  assert.deepEqual(patches, []);
  const dialog = byTag(root, 'n-modal')[0] ?? assert.fail('没有询问');
  fire(byTag(dialog, 'n-button')[1]!, 'onClick');
  await flush();
  assert.deepEqual([patches, shown(root)], [[{ kind: 'on', id: 'x.child', on: false }], { sound: false }]);
});

test('共用的对话框：标题同时是对话框的名称，宽度默认 440px，按钮排在正文之后；其余的属性和关闭完成的通知均交给弹窗', async () => {
  const seen: unknown[] = [];
  const DialogBox = await load('../components/_shared/window/DialogBox.vue');
  const dialogOf = (more: Record<string, unknown>): FakeNode => byTag(mount(defineComponent({
    setup: () => () => h(DialogBox, { show: true, title: '标题', ...more }, { default: () => h('p', '正文'), actions: () => h('n-button', '确定') }),
  })), 'n-modal')[0]!;
  const card = (modal: FakeNode): unknown[] => ['role', 'aria-modal', 'aria-label', 'style'].map(k => byTag(modal, 'div')[0]!.props[k]);

  assert.deepEqual(card(dialogOf({})), ['dialog', 'true', '标题', { width: '440px' }]);
  const modal = dialogOf({ width: '480px', 'auto-focus': false, 'onUpdate:show': (v: boolean) => seen.push(v), onAfterLeave: () => seen.push('closed') });
  assert.deepEqual([card(modal)[3], modal.props['auto-focus'], textOf(modal)], [{ width: '480px' }, false, '标题正文确定']);
  fire(modal, 'onUpdate:show', false);
  fire(modal, 'onAfterLeave');
  assert.deepEqual(seen, [false, 'closed']);
});

test('组件详情：在用的面板、部件、皮肤、数据各有一条写明所提供功能的提示，主窗口页面、服务和不在用的组件没有', async () => {
  const forms: [ComponentRow['form'], string[]][] = [
    ['panel', ['cp.feature.panel']], ['part', ['cp.feature.named']], ['skin', ['cp.feature.named']], ['data', ['cp.feature.named']], ['window', []], ['service', []],
  ];
  const rows = forms.flatMap(([form]) => [row(`x.${form}`, { form }), row(`x.${form}-off`, { form, active: false })]);
  const root = await open(rows, 'x.panel');
  for (const [form, texts] of forms) {
    for (const [at, expected] of [[`x.${form}`, texts], [`x.${form}-off`, []]] as const) {
      nav.at = at;
      await flush();
      assert.deepEqual(byClass(root, 'notice').map(textOf), expected, at);
    }
  }
});

test('组件树：组件放到组合包上时排在整个包旁边，搜索后领头的组件未显示时也一样；包放到自己上时位置不变', async () => {
  const rows = [row('x.lead'), row('x.tool'), row('x.demo')];
  const root = await open(rows, 'x.demo');
  store.comps.packs = [{ name: 'pack', title: 'pack', version: '1.0.0', main: null, ids: ['x.lead', 'x.tool'], lead: 'x.lead' }];
  // 领头的 x.lead 不含 o，搜索后包里只显示 x.tool
  const [search] = byTag(root, 'input');
  assert.ok(search);
  type(search, 'o');
  undo.push(() => { type(search, ''); });
  await flush();
  const [pack] = byClass(root, 'pack');
  assert.ok(pack);
  assert.deepEqual(byClass(pack, 'child').map(textOf), ['x.tool']);

  const event = { preventDefault: () => undefined, stopPropagation: () => undefined, currentTarget: {} };
  const dropFrom = (from: FakeNode | undefined): void => {
    assert.ok(from);
    fire(from, 'onDragstart', event);
    fire(pack, 'onDrop', event);
  };
  dropFrom(byClass(pack, 'head')[0]);
  assert.deepEqual(patches, []);
  dropFrom(byClass(root, 'node').find(n => textOf(n) === 'x.demo'));
  assert.deepEqual(patches, [{ kind: 'groups', groups: ['x.demo', 'x.lead', 'x.tool'] }]);
});

test('组件页：侧栏的标题与页内标题在每种语言下相同', async t => {
  const { default: plugin } = await import('../components/window-components/src/window.ts');
  const { default: texts } = await import('../components/window-components/src/locales.ts');
  const pages: WindowPage[] = [];
  await loadWindow(t, plugin, {
    i18n: { define: () => undefined },
    window: { page: page => { pages.push(page); return off; }, add: () => off },
  });
  assert.deepEqual(pages.map(p => p.title), [Object.fromEntries(Object.entries(texts).map(([lang, own]) => [lang, own['comp.title']]))]);
  const root = await open([], '');
  assert.equal(textOf(byTag(root, 'h1')[0]!), 'comp.title');
});

test('安装确认框：组件页和依赖管理页的内容相同(名字、形式 · 作者 · 许可证、替换的版本、提醒)，出错提示悬停可看全文；按钮和提示各自发出操作', async () => {
  const waiting: PendingInstall = {
    manifest: {
      id: 'x.new', name: 'new', version: '2.0.0', author: 'someone', license: 'MIT', main: 'main.js',
      settings: [], sections: [], enabled: true, provides: {}, requires: {}, contributes: {},
    },
    code: true, replaces: '1.0.0',
  };
  const { pending } = await import('../components/window-components/src/install.ts');
  const { lastError } = await import('../components/window-components/src/ops.ts');
  const { comps } = await import('../components/_shared/window/components-service.ts');
  const answers: boolean[] = [];
  const service = reactive({ pending: waiting, error: 'bad zip', installMenu: [], confirm: (ok: boolean) => { answers.push(ok); return Promise.resolve(); } });
  undo.push(() => { [pending.value, lastError.value, comps.value] = [null, '', null]; });
  const own = await open([], '');
  [pending.value, lastError.value, comps.value] = [waiting, 'bad zip', service as unknown as WindowComponentsService];
  const packages = mount(await load('../components/window-packages/src/PackagesPage.vue'));
  await flush();

  const content = (root: FakeNode): unknown[] => [
    byTag(byClass(root, 'install')[0]!, 'b').map(textOf), byClass(byClass(root, 'install')[0]!, 'meta').map(textOf), byClass(root, 'warn').map(textOf),
    byClass(root, 'error').map(n => [textOf(n), n.props['title']]),
  ];
  const expected = [['comp.installTitle'], ['comp.form.service · someone · MIT', 'comp.replaces'], ['comp.codeWarn'], [['bad zip', 'bad zip']]];
  assert.deepEqual(content(own), expected);
  assert.deepEqual(content(packages), expected);

  for (const n of byTag(byClass(packages, 'install')[0]!, 'n-button')) fire(n, 'onClick');
  fire(byClass(packages, 'error')[0]!, 'onClick');
  assert.deepEqual([answers, service.error], [[false, true], '']);
});

test('市场页的安装确认框：标题、替换的版本、含代码的提醒和两个按钮与 zip 安装的确认框使用同一套文案；点「安装」后安装该版本', async () => {
  const content: MarketItem['content'] = { kind: 'component', component: { id: 'x.new', form: 'service', name: 'new', code: true } };
  const item: MarketItem = { name: 'foxpanel-component-new', version: '2.0.0', reason: null, description: '', date: '', publisher: 'someone', downloads: 0, content };
  Object.assign(store.comps, { rows: [row('x.new', { npm: item.name })], packs: [], unusable: [] });
  Object.assign(market, { items: [item], info: () => ({ name: item.name, version: '2.0.0', blocked: null, versions: [], content, license: 'MIT' }) });
  npmOps.length = 0;
  const root = mount(await load('../components/window-market/src/MarketPage.vue'));
  await flush();
  fire(byTag(root, 'n-button').find(n => textOf(n) === 'mk.updateShort') ?? assert.fail('没有更新按钮'), 'onClick');
  await flush();
  const dialog = byTag(root, 'n-modal')[0] ?? assert.fail('没有确认框');
  const buttons = byTag(dialog, 'n-button');
  assert.deepEqual([byTag(dialog, 'h2').map(textOf), byClass(dialog, 'meta').map(textOf), byClass(dialog, 'warn').map(textOf), buttons.map(textOf)],
    [['mk.installTitle'], ['mk.from', 'comp.replaces'], ['comp.codeWarn'], ['comp.cancel', 'comp.confirmInstall']]);
  fire(buttons[1]!, 'onClick');
  await flush();
  assert.deepEqual([byTag(root, 'n-modal').length, npmOps], [0, [{ op: 'add', name: item.name, version: '2.0.0' }]]);
});

test('依赖管理页：选了别的目标版本或「移除」的行，版本下拉的边线和文字为强调色，选回当前版本后恢复', async () => {
  Object.assign(store.comps, { rows: [row('x.demo'), row('x.other')], packs: [], unusable: [] });
  const { REMOVE } = await import('../components/window-packages/src/targets.ts');
  const root = mount(await load('../components/window-packages/src/PackagesPage.vue'));
  const looks = (): unknown[] => byTag(root, 'n-select').map(n => n.props['theme-overrides']);
  const accent = { peers: { InternalSelection: { border: '1px solid var(--accent)', textColor: 'var(--accent)' } } };
  assert.deepEqual(looks(), [{}, {}]);
  for (const [target, expected] of [[REMOVE, [accent, {}]], ['1.0.0', [{}, {}]]] as const) {
    fire(byTag(root, 'n-select')[0]!, 'onUpdate:value', target);
    await flush();
    assert.deepEqual(looks(), expected);
  }
  // 选回当前版本后装上另一版本的 zip：目标是装着的版本，不算更改
  store.comps.rows = [row('x.demo', { version: '2.0.0' }), row('x.other')];
  await flush();
  assert.deepEqual(looks(), [{}, {}]);
  assert.equal(byTag(root, 'n-select')[0]!.props['value'], '2.0.0');
  assert.deepEqual(byTag(root, 'n-button').map(n => n.props['disabled']), [true, true]);
});

test('分组页的成员列表：同类只用一个的组件在用时开关不可点击，未在用时点了发选用；保护名单里的组件不可点击', async () => {
  const rows = [
    row('x.skin', { form: 'skin', single: 'skin:' }), row('x.dark', { form: 'skin', single: 'skin:', active: false }),
    row('x.demo'), row('yanuo.window-shell'),
  ];
  const root = await open(rows, 'x.demo');
  store.settings.components.groups = [{ id: 'g', name: '甲', items: rows.map(r => r.id) }];
  nav.at = 'u:g';
  await flush();
  const switches = byTag(root, 'n-switch').filter(n => n.props['aria-label'] !== 'cp.groupFold');
  assert.deepEqual(switches.map(n => [n.props['aria-label'], n.props['value'], n.props['disabled']]), [
    ['x.skin', true, true], ['x.dark', false, false], ['x.demo', true, false], ['yanuo.window-shell', true, true],
  ]);
  fire(switches[1]!, 'onUpdate:value', true);
  fire(switches[2]!, 'onUpdate:value', false);
  assert.deepEqual(patches, [{ kind: 'choose', key: 'skin:', id: 'x.dark' }, { kind: 'on', id: 'x.demo', on: false }]);
});

test('组件详情：同类只用一个的组件，在用时「停用」发该类均不使用，未在用时是「选用」；其余的组件是开和关', async () => {
  const rows = [row('x.skin', { form: 'skin', single: 'skin:' }), row('x.dark', { form: 'skin', single: 'skin:', active: false }), row('x.demo'), row('x.off', { on: false, active: false })];
  const root = await open(rows, 'x.skin');
  for (const [at, title] of [['x.skin', 'cp.disable'], ['x.dark', 'cp.select'], ['x.demo', 'cp.disable'], ['x.off', 'cp.enable']] as const) {
    nav.at = at;
    await flush();
    fire(button(root, title), 'onClick');
  }
  assert.deepEqual(patches, [{ kind: 'none', key: 'skin:' }, { kind: 'choose', key: 'skin:', id: 'x.dark' }, { kind: 'on', id: 'x.demo', on: false }, { kind: 'on', id: 'x.off', on: true }]);
});

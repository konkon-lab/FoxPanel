// 不能使用的包在组件页、市场页、依赖管理页的显示和操作，组件详情里服务版本不符的提示：页面挂载到模拟渲染器上(fake-nodes.ts)，宿主的接口是 window-a-stub.ts，文案为简体中文，程序版本为 0.5.0。
// 这个文件同时是页面代码里的 naive-ui，所以页面在各测试里用 load() 加载。
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { defineComponent, h } from 'vue';
import type { MarketItem, MarketPackage, MarketVersion, Messages, ServiceMismatch, UnusableInstalled } from '@konkon-lab/foxpanel-sdk';
import { componentRow as row } from './component-row.ts';
import { byClass, byTag, fire, flush, load, mount, textOf, type, undo, type FakeNode } from './fake-nodes.ts';
import { define, market, nav, npmOps, patches, removedFolders, store } from './window-a-stub.ts';

// 组件库的控件：画成同名的节点，属性和处理函数原样记在节点上；对话框打开时才画内容
const control = (tag: string) => defineComponent({
  inheritAttrs: false,
  setup: (_, { attrs, slots }) => () => (tag === 'n-modal' && attrs['show'] !== true ? null : h(tag, attrs, slots['default']?.())),
});
export const NButton = control('n-button');
export const NDropdown = control('n-dropdown');
export const NInput = control('n-input');
export const NModal = control('n-modal');
export const NSelect = control('n-select');
export const NSwitch = control('n-switch');

registerHooks({
  resolve: (specifier, context, nextResolve) => (specifier === 'naive-ui' ? { url: import.meta.url, shortCircuit: true } : nextResolve(specifier, context)),
});

// 各页面注册的文案合成一份
const texts: Record<string, string> = {};
const pages = [
  await import('../components/window-components/src/i18n.ts'), await import('../components/window-market/src/i18n.ts'), await import('../components/window-packages/src/i18n.ts'),
];
for (const { messages } of pages) {
  for (const bundle of messages) Object.assign(texts, bundle['zh-Hans']);
}
define({ 'zh-Hans': texts } as Messages);

beforeEach(() => {
  Object.assign(store.comps, { rows: [], packs: [], unusable: [] });
  store.settings.components.groups = [];
  Object.assign(market, { items: [], info: undefined });
  patches.length = 0;
  removedFolders.length = 0;
  npmOps.length = 0;
});

const itemOf = (name: string, more: Partial<MarketItem> = {}): MarketItem => ({
  name: `foxpanel-component-${name}`, version: '2.0.0', reason: null, description: '', date: '', publisher: 'alice', downloads: 0, repository: '',
  content: { kind: 'component', component: { id: `x.${name}`, form: 'service', name, code: false } }, ...more,
});
// 装着而不能使用的包，从 npm 装的；npm 为 null 时不是
const brokenOf = (name: string, reason: UnusableInstalled['reason'], more: Partial<Omit<UnusableInstalled, 'npm'>> & { npm?: null } = {}): UnusableInstalled => {
  const { npm, ...rest } = more;
  return { name, version: '1.0.0', ids: [`x.${name}`], reason, folder: `C:/data/${name}`, dev: false, ...(npm === null ? {} : { npm: `foxpanel-component-${name}` }), ...rest };
};
const click = async (n: FakeNode | undefined): Promise<void> => {
  fire(n ?? assert.fail('没有按钮'), 'onClick');
  await flush();
};
const link = (n: FakeNode | undefined, text: string): FakeNode | undefined => byClass(n ?? assert.fail('没有提示'), 'link').find(x => textOf(x) === text);

// 打开组件页，at 是页面里的位置
async function openComponents(at: string | null): Promise<FakeNode> {
  Object.assign(nav, { page: 'components', at });
  const root = mount(await load('../components/window-components/src/ComponentsPage.vue'));
  await flush();
  return root;
}

test('组件页左栏：有不能使用的包时最上面是「不能使用」和包的数量，不受搜索影响，点了在右栏逐条列出；没有时不显示', async () => {
  store.comps.rows = [row('x.demo')];
  store.settings.components.groups = ['x.demo'];
  const root = await openComponents('x.demo');
  const lines = (): string[] => byTag(root, 'div').filter(n => n.props['role'] === 'treeitem').map(textOf);
  assert.deepEqual(lines(), ['x.demo']);

  store.comps.unusable = [brokenOf('a', { kind: 'missing' }), brokenOf('b', { kind: 'missing' })];
  await flush();
  assert.deepEqual(lines(), ['不能使用2', 'x.demo']);
  const search = byTag(root, 'input')[0] ?? assert.fail('没有搜索框');
  type(search, 'zzz');
  await flush();
  assert.deepEqual(lines(), ['不能使用2']);
  type(search, '');

  const [line] = byClass(root, 'line');
  await click(line);
  assert.deepEqual([nav.at, line?.props['class'], textOf(byTag(root, 'h1')[0]!)], ['d:broken', 'line on', '不能使用']);
  assert.equal(byClass(root, 'notice').length, 2);
  assert.match(textOf(byClass(root, 'lead')[0]!), /设置、密钥、数据和分组位置都保留/);
  store.comps.unusable = [];
  await flush();
  assert.deepEqual([lines(), byClass(root, 'lead').map(textOf)], [['x.demo'], ['没有不能使用的组件。']]);
});

test('「不能使用」页：每个包写明名称、版本、原因和处理办法，处理办法按原因和来源不同', async () => {
  const appNew = { kind: 'appNew', range: '^0.4.0' } as const;
  store.comps.unusable = [
    brokenOf('歌词源', appNew), brokenOf('节拍器', { kind: 'appOld', needs: '0.7.0' }), brokenOf('旧皮肤', { kind: 'missing' }), brokenOf('坏包', { kind: 'invalid', errors: ['缺少 id'] }),
    brokenOf('时钟', appNew, { npm: null }), brokenOf('坏时钟', { kind: 'invalid', errors: ['缺少 id'] }, { npm: null }),
    brokenOf('my-panel', { kind: 'invalid', errors: ['缺少 id', '缺少 name'] }, { npm: null, dev: true, version: null }), brokenOf('my-skin', { kind: 'missing' }, { npm: null, dev: true }),
  ];
  const root = await openComponents('d:broken');
  const market = '请在市场中更新；没有新版本时，需等待作者更新。';
  const zip = '请安装适用的新版本；没有新版本时，需等待作者更新。';
  assert.deepEqual(byClass(root, 'text').map(textOf), [
    `歌词源 1.0.0 不适用于当前的程序 0.5.0(适用范围：^0.4.0)。${market}`,
    '节拍器 1.0.0 至少需要程序 0.7.0，当前为 0.5.0。请先更新程序。',
    `旧皮肤 1.0.0 没有写明适用的程序版本，不能使用。${market}`,
    `坏包 1.0.0 清单有误，无法加载：缺少 id。${market}`,
    `时钟 1.0.0 不适用于当前的程序 0.5.0(适用范围：^0.4.0)。${zip}`,
    `坏时钟 1.0.0 清单有误，无法加载：缺少 id。${zip}`,
    'my-panel 清单有误，无法加载：缺少 id；缺少 name。',
    'my-skin 1.0.0 没有写明适用的程序版本，不能使用。请在清单的 sdk 中写明适用的程序版本。',
  ]);
});

test('「不能使用」页：从 npm 装的包在市场启用着时可到市场查看；卸载 npm 包和 zip 组件先确认，写明设置、密钥和数据一并删除；开发文件夹直接移除登记', async () => {
  const { market: service } = await import('../components/window-components/src/install.ts');
  const missing = { kind: 'missing' } as const;
  store.comps.unusable = [
    brokenOf('歌词源', missing), brokenOf('套装', missing, { ids: ['x.a', 'x.b'] }), brokenOf('时钟', missing, { npm: null }), brokenOf('mine', missing, { npm: null, dev: true }),
  ];
  const root = await openComponents('d:broken');
  const notices = (): FakeNode[] => byClass(root, 'notice');
  const buttons = (): string[][] => notices().map(n => byClass(n, 'link').map(textOf));
  assert.deepEqual(buttons(), [['卸载'], ['卸载'], ['卸载'], ['移除文件夹']]);
  const opened: (string | undefined)[] = [];
  service.value = { open: name => { opened.push(name); } };
  undo.push(() => { service.value = null; });
  await flush();
  assert.deepEqual(buttons(), [['在市场中查看', '卸载'], ['在市场中查看', '卸载'], ['卸载'], ['移除文件夹']]);
  await click(link(notices()[0], '在市场中查看'));
  assert.deepEqual(opened, ['foxpanel-component-歌词源']);

  const dialog = (): FakeNode | undefined => byTag(root, 'n-modal')[0];
  const answer = (at: number): FakeNode | undefined => byTag(dialog() ?? assert.fail('没有确认框'), 'n-button')[at];
  await click(link(notices()[0], '卸载'));
  assert.deepEqual([textOf(byTag(dialog()!, 'h2')[0]!), byTag(dialog()!, 'p').map(textOf), byTag(dialog()!, 'n-button').map(textOf)], [
    '卸载「歌词源」？', ['它的设置、密钥和数据会一并删除，重新安装后不能恢复。只是等待新版本时，无需卸载。'], ['取消', '卸载'],
  ]);
  await click(answer(0));
  assert.deepEqual([dialog(), removedFolders], [undefined, []]);
  await click(link(notices()[1], '卸载'));
  assert.match(textOf(dialog()!), /「套装」.*其中 2 个组件的设置、密钥和数据会一并删除/);
  await click(answer(1));
  await click(link(notices()[2], '卸载'));
  await click(answer(1));
  assert.deepEqual([dialog(), removedFolders], [undefined, ['C:/data/套装', 'C:/data/时钟']]);

  await click(link(notices()[3], '移除文件夹'));
  assert.deepEqual([dialog(), removedFolders.at(-1)], [undefined, 'C:/data/mine']);
});

test('「不能使用」页：卸载的确认文字只计入数据随之删除的组件；同 id 的另一份还装着(不论能否使用)的不计入，均不删除时写明保留', async () => {
  const missing = { kind: 'missing' } as const;
  store.comps.rows = [row('x.used'), row('x.a')];
  store.comps.unusable = [
    brokenOf('used', missing), brokenOf('twice', missing), brokenOf('套装', missing, { ids: ['x.a', 'x.b', 'x.c'] }), brokenOf('全部', missing, { ids: ['x.a', 'x.used'] }),
    brokenOf('two', missing, { npm: null, ids: ['x.twice'] }), brokenOf('one', missing),
  ];
  const root = await openComponents('d:broken');
  const bodies: (string | undefined)[] = [];
  for (const n of byClass(root, 'notice')) {
    await click(link(n, '卸载'));
    const dialog = byTag(root, 'n-modal')[0] ?? assert.fail('没有确认框');
    bodies.push(byTag(dialog, 'p').map(textOf)[0]);
    await click(byTag(dialog, 'n-button')[0]);
  }
  const keeps = '设置、密钥和数据会保留。只是等待新版本时，无需卸载。';
  assert.deepEqual(bodies, [
    keeps, keeps, '其中 2 个组件的设置、密钥和数据会一并删除，重新安装后不能恢复。只是等待新版本时，无需卸载。', keeps,
    keeps, '它的设置、密钥和数据会一并删除，重新安装后不能恢复。只是等待新版本时，无需卸载。',
  ]);
});

test('「不能使用」页：标题行只有新建分组和安装组件，新建后打开该分组', async () => {
  store.comps.unusable = [brokenOf('a', { kind: 'missing' })];
  const root = await openComponents('d:broken');
  const heads = byTag(root, 'button').filter(n => n.props['title'] !== undefined);
  assert.deepEqual(heads.map(n => n.props['title']), ['新建分组', '安装组件']);
  await click(heads[0]);
  const last = patches.at(-1);
  assert.ok(last?.kind === 'groups');
  const added = last.groups.at(-1);
  assert.ok(typeof added === 'object');
  assert.deepEqual([added.name, nav.at], ['新分组', `u:${added.id}`]);
});

test('组件详情：服务版本不符时写明原因和应更新哪个组件；可选的服务写明停用提供者也能运行，装着另一个符合的提供者时带「改用」', async () => {
  const from = { service: 'lyrics', provider: 'x.source', range: '^1.2.0', optional: false, other: null } as const;
  const old = { ...from, reason: { kind: 'old', version: '1.0.0', needs: '1.2.0' } } as const;
  const library = { id: 'x.library', version: '1.3.0' };
  const cases: [ServiceMismatch, string, boolean][] = [
    [old, '没有加载：至少需要 1.2.0 版的 lyrics 服务，「歌词源」提供的是 1.0.0 版。请更新「歌词源」。', false],
    [{ ...from, reason: { kind: 'new', version: '2.0.0' } }, '没有加载：它不支持「歌词源」提供的 2.0.0 版 lyrics 服务(支持的范围：^1.2.0)。请更新「卡拉 OK」。', false],
    [{ ...from, reason: { kind: 'unversioned' } }, '没有加载：需要 ^1.2.0 版的 lyrics 服务，「歌词源」没有写明版本。请更新「歌词源」。', false],
    [{ ...old, optional: true }, '没有加载：至少需要 1.2.0 版的 lyrics 服务，「歌词源」提供的是 1.0.0 版。请更新「歌词源」。也可以停用「歌词源」，「卡拉 OK」不依赖它也能运行。', false],
    [{ ...old, other: library }, '没有加载：至少需要 1.2.0 版的 lyrics 服务，「歌词源」提供的是 1.0.0 版。请更新「歌词源」。「歌词库」提供的是 1.3.0 版，可以使用。', true],
  ];
  const others = [row('x.source', { name: '歌词源' }), row('x.library', { name: '歌词库' })];
  const show = (mismatches: ServiceMismatch[]): void => { store.comps.rows = [row('x.karaoke', { name: '卡拉 OK', active: mismatches.length === 0, mismatches }), ...others]; };
  show([]);
  const root = await openComponents('x.karaoke');
  assert.deepEqual(byClass(root, 'notice'), []);
  for (const [mismatch, text, use] of cases) {
    show([mismatch]);
    await flush();
    const [notice, ...rest] = byClass(root, 'notice');
    assert.ok(notice && rest.length === 0);
    assert.deepEqual([textOf(byTag(notice, 'span')[0]!), byClass(notice, 'link').map(textOf)], [text, use ? ['改用「歌词库」'] : []]);
  }
  await click(byClass(root, 'link').find(n => textOf(n) === '改用「歌词库」'));
  assert.deepEqual(patches, [{ kind: 'choose', key: 'lyrics', id: 'x.library' }]);
  // 几个服务版本不符时各一条，按清单里的次序；必需的服务版本不符时不再列为已加载
  store.comps.rows = [row('x.karaoke', {
    name: '卡拉 OK', active: false, mismatches: [old, { ...old, service: 'score' }],
    requires: [{ name: 'lyrics', id: 'x.source', on: true }, { name: 'timer', id: 'x.library', on: true }],
  }), ...others];
  await flush();
  assert.deepEqual(byClass(root, 'notice').map(n => /版的 (\w+) 服务|(必需服务：.*)/.exec(textOf(n))?.slice(1).join('')), ['lyrics', 'score', '必需服务：timer (已加载)']);
  // 提供者是组合包的子组件时：更新的是整个包，写主组件的名字；停用的是子组件，写明是包里的哪一个
  store.comps.packs = [{ name: 'foxpanel-pack-singing', title: '演唱', version: '1.0.0', main: 'x.main', ids: ['x.main', 'x.source'], lead: 'x.main' }];
  store.comps.rows = [
    row('x.karaoke', { name: '卡拉 OK', active: false, mismatches: [{ ...old, optional: true }] }),
    row('x.main', { name: '演唱', pack: 'foxpanel-pack-singing' }), row('x.source', { name: '歌词源', pack: 'foxpanel-pack-singing' }),
  ];
  await flush();
  assert.match(textOf(byClass(root, 'notice')[0]!), /请更新「演唱」。也可以停用「演唱 · 歌词源」，「卡拉 OK」/);
});

test('市场页：带包名打开时搜索框填入包名、只列出该包，不带包名时列出全部；搜索文字随输入记为页面里的位置', async () => {
  const { service } = await import('../components/window-market/src/place.ts');
  market.items = [itemOf('lyrics'), itemOf('clock')];
  // 打开市场页后的搜索框和列出的包
  const view = async (): Promise<{ search: FakeNode; names: () => string[] }> => {
    const root = mount(await load('../components/window-market/src/MarketPage.vue'));
    await flush();
    return { search: byTag(root, 'input')[0] ?? assert.fail('没有搜索框'), names: () => byClass(root, 'card').map(n => textOf(byTag(n, 'h2')[0]!)) };
  };
  service.open('foxpanel-component-lyrics');
  assert.equal(nav.page, 'market');
  const { search, names } = await view();
  assert.deepEqual([search.value, names()], ['foxpanel-component-lyrics', ['lyrics']]);
  for (const [text, at, listed] of [['clock', 'clock', ['clock']], ['', null, ['lyrics', 'clock']], ['clock', 'clock', ['clock']]] as const) {
    type(search, text);
    await flush();
    assert.deepEqual([nav.at, names()], [at, listed]);
  }
  // 切到别的页面再回来
  undo.pop()?.();
  assert.equal((await view()).search.value, 'clock');
  undo.pop()?.();
  service.open();
  const all = await view();
  assert.deepEqual([all.search.value, all.names()], ['', ['lyrics', 'clock']]);
});

// 打开市场页，搜索框为空
async function openMarket(): Promise<FakeNode> {
  Object.assign(nav, { page: 'market', at: null });
  const root = mount(await load('../components/window-market/src/MarketPage.vue'));
  await flush();
  return root;
}

test('市场页：没有适用版本的包在卡片上写明原因、不能安装；装着而不能使用的包标「不能使用」，能更新时按钮是「更新」，否则写明原因并可打开', async () => {
  const { comps } = await import('../components/_shared/window/components-service.ts');
  comps.value = {} as NonNullable<typeof comps.value>;
  undo.push(() => { comps.value = null; });
  const appOld = { kind: 'appOld', needs: '0.7.0' } as const;
  const appNew = { kind: 'appNew', range: '^0.4.0' } as const;
  store.comps.rows = [row('x.clock', { npm: 'foxpanel-component-clock', version: '1.0.0' })];
  store.comps.unusable = [brokenOf('lyrics', appNew), brokenOf('beat', appNew)];
  market.items = [itemOf('fresh'), itemOf('old', { reason: { kind: 'missing' } }), itemOf('lyrics'), itemOf('beat', { reason: appOld }), itemOf('clock', { reason: appOld })];
  const root = await openMarket();
  const seen = byClass(root, 'card').map(card => {
    const [button] = byTag(card, 'n-button');
    return [textOf(byTag(card, 'h2')[0]!), byClass(card, 'warn').map(textOf).join(), textOf(button!), button!.props['disabled'] === true];
  });
  assert.deepEqual(seen, [
    ['fresh', '', '安装', false],
    ['old', '没有写明适用的程序版本，不能使用。', '安装', true],
    ['lyrics不能使用', '', '更新', false],
    ['beat不能使用', '至少需要程序 0.7.0，当前为 0.5.0。', '打开', false],
    ['clock已安装', '', '打开', false],
  ]);
  assert.match(textOf(byClass(root, 'card')[2]!), /alice · 1\.0\.0 → 2\.0\.0 · /);
});

test('安装确认框：列出仓库的各版本，不适用的附原因、不能选；改选后按该版本重新取详情，读取期间不能安装，前一次的结果不用', async () => {
  const appOld = { kind: 'appOld', needs: '0.7.0' } as const;
  const versions: MarketVersion[] = [{ version: '4.0.0', reason: appOld }, { version: '3.4.0', reason: null }, { version: '3.3.0', reason: null }, { version: '3.2.0', reason: null }];
  const item = itemOf('lyrics', { version: '3.4.0' });
  market.items = [item];
  const asked: unknown[] = [];
  const answers: ((pkg: MarketPackage) => void)[] = [];
  const pkgAt = (version: string, license: string): MarketPackage => ({ name: item.name, version, versions, license, readme: '', content: item.content, blocked: null });
  market.info = (name, version) => {
    asked.push([name, version]);
    return new Promise(r => { answers.push(r); });
  };
  const root = await openMarket();
  await click(byTag(byClass(root, 'card')[0]!, 'n-button')[0]);
  answers[0]?.(pkgAt('3.4.0', 'MIT'));
  await flush();
  const dialog = (): FakeNode => byTag(root, 'n-modal')[0] ?? assert.fail('没有确认框');
  const select = (): FakeNode => byTag(dialog(), 'n-select')[0] ?? assert.fail('没有版本下拉');
  const ok = (): FakeNode => byTag(dialog(), 'n-button')[1]!;
  const seen = (): unknown[] => [select().props['value'], ok().props['disabled'], /许可证 (\S+)/.exec(textOf(dialog()))?.[1], byClass(dialog(), 'warn').map(textOf)];
  const earlier = (v: string): string => `最新的 4.0.0 至少需要程序 0.7.0，当前为 0.5.0。已选择适用的 ${v}。`;
  assert.equal(textOf(byTag(dialog(), 'h2')[0]!), '安装 lyrics');
  assert.deepEqual(select().props['options'], [
    { value: '4.0.0', label: '4.0.0 · 至少需要程序 0.7.0，当前为 0.5.0。', disabled: true },
    ...['3.4.0', '3.3.0', '3.2.0'].map(v => ({ value: v, label: v, disabled: false })),
  ]);
  assert.deepEqual(seen(), ['3.4.0', false, 'MIT', [earlier('3.4.0')]]);

  const pick = async (version: string): Promise<void> => {
    fire(select(), 'onUpdate:value', version);
    await flush();
  };
  await pick('3.3.0');
  await pick('3.2.0');
  assert.deepEqual(seen(), ['3.2.0', true, 'MIT', [earlier('3.4.0')]]);
  answers[1]?.(pkgAt('3.3.0', 'ISC'));
  await flush();
  assert.deepEqual(seen(), ['3.2.0', true, 'MIT', [earlier('3.4.0')]]);
  answers[2]?.(pkgAt('3.2.0', 'GPL'));
  await flush();
  assert.deepEqual(seen(), ['3.2.0', false, 'GPL', [earlier('3.2.0')]]);
  assert.deepEqual(asked, ['3.4.0', '3.3.0', '3.2.0'].map(v => [item.name, v]));

  // 无法读取改选的版本：显示错误，仍为此前的版本
  market.info = undefined;
  await pick('3.3.0');
  assert.deepEqual(seen(), ['3.2.0', false, 'GPL', ['not found', earlier('3.2.0')]]);
  await click(ok());
  assert.deepEqual(npmOps, [{ op: 'add', name: item.name, version: '3.2.0' }]);
});

test('依赖管理页：不能使用的包占一行，版本旁标「不能使用」并带原因；目标版本里不适用于当前程序的附原因、不能选，选了适用的版本后更换', async () => {
  const appOld = { kind: 'appOld', needs: '0.7.0' } as const;
  const appNew = { kind: 'appNew', range: '^0.4.0' } as const;
  store.comps.unusable = [brokenOf('lyrics', appNew), brokenOf('mine', { kind: 'missing' }, { npm: null, dev: true, version: null })];
  const versions: MarketVersion[] = [{ version: '3.0.0', reason: appOld }, { version: '2.0.0', reason: null }, { version: '1.0.0', reason: appNew }];
  market.info = name => ({ name, version: '2.0.0', versions, license: '', readme: '', content: null, blocked: { kind: 'unusable', reason: appOld } });
  const root = mount(await load('../components/window-packages/src/PackagesPage.vue'));
  await flush();
  const rows = byClass(root, 'pkg').map(n => [textOf(byTag(n, 'td')[1]!).replace(/\s+/g, ' ').trim(), byClass(n, 'bad')[0]?.props['title']]);
  assert.deepEqual(rows, [
    ['1.0.0 (不能使用) (可更新)', '不适用于当前的程序 0.5.0(适用范围：^0.4.0)。'],
    ['— (不能使用) (开发文件夹)', '没有写明适用的程序版本，不能使用。'],
  ]);
  const [select, ...others] = byTag(root, 'n-select');
  assert.ok(select && others.length === 0);
  assert.deepEqual(select.props['options'], [
    { value: '3.0.0', label: '3.0.0 · 至少需要程序 0.7.0，当前为 0.5.0。', disabled: true },
    { value: '2.0.0', label: '2.0.0', disabled: false }, { value: '1.0.0', label: '1.0.0 (当前)', disabled: false }, { value: '__remove', label: '移除', disabled: false },
  ]);
  fire(select, 'onUpdate:value', '2.0.0');
  await flush();
  await click(byTag(root, 'n-button')[0]);
  assert.deepEqual(npmOps, [{ op: 'add', name: 'foxpanel-component-lyrics', version: '2.0.0' }]);
});

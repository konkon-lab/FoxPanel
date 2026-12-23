import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { hasCode, missingFiles, readManifest, TAR } from '../src/main/components/package.ts';
import { ComponentStore } from '../src/main/components/store.ts';
import { insideDir } from '../src/main/paths.ts';
import { applyPatch, checkValue, dependencyOwner, openDependencies, readComponents, readPreinstalled, withoutComponents } from '../src/main/components/settings.ts';
import type { ComponentPatch, ComponentRow, ComponentSettings } from '../src/shared/types.ts';
import { parseManifest, type SettingDef } from '../src/shared/manifest.ts';
import { active, kept, providers, servingId, singleOf, sole, viewOf, withoutEvery } from './store-views.ts';

const EMPTY: ComponentSettings = { order: [], off: [], config: {}, chosen: {}, dev: [], devMode: false, groups: [], folded: [], names: {}, market: { registry: 'https://registry.npmmirror.com', scripts: false } };

// 设置项的简写 { key, type, label, … } → config 里的 Schema 节点
type Field = { key: string; type: string; label: string; [k: string]: unknown };
type Opt = { value: string; label: string };
function node(f: Field): object {
  const { key: _key, type, label, ...rest } = f;
  const meta: Record<string, unknown> = { description: label, ...rest };
  switch (type) {
    case 'toggle': return { type: 'boolean', meta };
    case 'number': return { type: 'number', meta };
    case 'text': return { type: 'string', meta };
    case 'secret': return { type: 'string', meta: { ...meta, role: 'secret' } };
    case 'provider': return { type: 'string', meta: { ...meta, role: 'provider' } };
    case 'select': {
      const { options, ...m } = meta;
      return { type: 'union', list: (options as Opt[]).map(o => ({ type: 'const', value: o.value, meta: { description: o.label } })), meta: m };
    }
    case 'list': {
      const { fields, ...m } = meta;
      return { type: 'array', inner: { type: 'object', dict: Object.fromEntries((fields as { key: string; label: string }[]).map(x => [x.key, { type: 'string', meta: { description: x.label } }])) }, meta: m };
    }
    default: throw new Error(type);
  }
}

// 写一个组件文件夹 root/<id>：清单(默认是带 page 入口、挂进 sidepage 插槽的侧栏页；extra 写了 slot、provides 或 page 是 undefined 时不带默认的 slot)和 page.js
function component(root: string, id: string, extra: Record<string, unknown> = {}): void {
  const slot = 'slot' in extra || 'provides' in extra || ('page' in extra && extra['page'] === undefined) ? {} : { slot: 'sidepage' };
  const fields = extra['fields'] as Field[] | undefined;
  if (fields) {
    delete extra['fields'];
    extra['config'] = { type: 'object', dict: Object.fromEntries(fields.map(f => [f.key, node(f)])) };
  }
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'component.json'), JSON.stringify({
    id, ...slot, name: id, version: '1.0.0', author: 'test', license: 'MIT', page: 'page.js', ...extra,
  }));
  fs.writeFileSync(path.join(dir, 'page.js'), `// ${id}`);
}

// extra = 只在这次运行加载的组件文件夹(相对 root)
function setup(extra: string[] = []): { root: string; pre: string; store: ComponentStore; logs: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-comp-'));
  const pre = path.join(root, 'pre');
  const logs: string[] = [];
  const store = new ComponentStore({ dir: path.join(root, 'installed'), preinstalled: pre, log: t => logs.push(t), extra: extra.map(x => path.join(root, x)) });
  return { root, pre, store, logs };
}

test('预装组件列表：顶层的 id 和分组里的 id 都算，按写的顺序；分组树的顶层照写的顺序，id 不合格的分组不要', () => {
  const { root, pre, store } = setup();
  fs.mkdirSync(pre, { recursive: true });
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify(['yanuo.b', 'yanuo.a']));
  assert.deepEqual(store.preinstalledIds(), ['yanuo.b', 'yanuo.a']);
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify([{ group: 'basic', ids: ['yanuo.b'] }, 'yanuo.a', { group: 'BAD!', ids: [] }]));
  assert.deepEqual(readPreinstalled(pre), { ids: ['yanuo.b', 'yanuo.a'], groups: [{ id: 'basic', name: 'basic', items: ['yanuo.b'] }, 'yanuo.a'] });
  fs.rmSync(root, { recursive: true, force: true });
});

test('预装组件列表：分组里能再写分组，子分组里的 id 按写的先后算进默认顺序', () => {
  const { root, pre } = setup();
  fs.mkdirSync(pre, { recursive: true });
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify([
    { group: 'keyboard', ids: ['yanuo.a', { group: 'lang', ids: ['yanuo.b', 'yanuo.c'] }, 'yanuo.d'] },
    'yanuo.e',
  ]));
  assert.deepEqual(readPreinstalled(pre), {
    ids: ['yanuo.a', 'yanuo.b', 'yanuo.c', 'yanuo.d', 'yanuo.e'],
    groups: [{ id: 'keyboard', name: 'keyboard', items: ['yanuo.a', { id: 'lang', name: 'lang', items: ['yanuo.b', 'yanuo.c'] }, 'yanuo.d'] }, 'yanuo.e'],
  });
  fs.rmSync(root, { recursive: true, force: true });
});

test('扫描：清单有误或文件夹名和 id 不一致的跳过', () => {
  const { root, store, logs } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'yanuo.ok');
  component(dir, 'yanuo.bad', { version: 'x' });
  fs.mkdirSync(path.join(dir, 'other'));
  fs.cpSync(path.join(dir, 'yanuo.ok', 'component.json'), path.join(dir, 'other', 'component.json'));
  store.scan([]);
  assert.deepEqual(store.all.map(c => c.manifest.id), ['yanuo.ok']);
  assert.equal(logs.length, 2);
  fs.rmSync(root, { recursive: true, force: true });
});

test('扫描：算带不带代码时子文件夹无法读取的组件列入 broken，别的组件照常加载', t => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'yanuo.ok');
  // 没有入口的皮肤：是否带代码取决于包内是否有 Lua 脚本
  component(dir, 'yanuo.locked', { page: undefined, skin: 'skin.css' });
  const locked = path.join(dir, 'yanuo.locked', 'sub');
  fs.mkdirSync(locked);
  const readdir = fs.readdirSync.bind(fs) as (...args: unknown[]) => unknown;
  const mock = t.mock.method(fs, 'readdirSync', (...args: unknown[]) => {
    if (args[0] === locked) throw new Error(`EPERM: operation not permitted, scandir '${locked}'`);
    return readdir(...args);
  });
  store.scan([]);
  mock.mock.restore();
  assert.deepEqual(store.all.map(c => c.manifest.id), ['yanuo.ok']);
  assert.deepEqual(store.broken.map(b => b.name), ['yanuo.locked']);
  assert.match(store.broken[0]?.errors.join() ?? '', /^无法读取组件文件夹：EPERM/);
  // 子文件夹能读时照常加载
  store.scan([]);
  assert.deepEqual([store.get('yanuo.locked')?.code, store.broken.length], [false, 0]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('开关和顺序：关掉的不加载；单选插槽的部件有选用记录时只算记录里的那个，没有记录时仅当启用的恰为一个时才计入；可同时启用多块面板', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'yanuo.cand-a', { slot: 'candidates' });
  component(dir, 'yanuo.cand-b', { slot: 'candidates' });
  component(dir, 'yanuo.quick');
  component(dir, 'yanuo.numpad');
  component(dir, 'yanuo.kb-a', { page: undefined, panel: { page: 'page.js', width: 1400, height: 490, slots: { candidates: { single: true }, sidepage: {} } } });
  component(dir, 'yanuo.kb-b', { page: undefined, panel: { page: 'page.js', width: 800, height: 300 } });
  store.scan([]);
  const ids = (x: ComponentSettings): string[] => active(store, x).map(c => c.manifest.id);
  const rest = ['yanuo.quick', 'yanuo.numpad', 'yanuo.kb-b', 'yanuo.kb-a'];
  const s = { ...EMPTY, order: ['yanuo.cand-b', 'yanuo.cand-a', ...rest] };
  // 两个都开着、没有选用记录：都不在用；侧栏页的插槽不是单选的，两个都在用
  assert.deepEqual(ids(s), rest);
  // 启用的恰为一个：即为该组件，排序靠后亦然
  const off = { ...s, off: ['yanuo.cand-b', 'yanuo.quick', 'yanuo.kb-b'] };
  assert.deepEqual(ids(off), ['yanuo.cand-a', 'yanuo.numpad', 'yanuo.kb-a']);
  assert.deepEqual(ids({ ...s, off: ['yanuo.cand-a', 'yanuo.cand-b'] }), rest);
  // 有选用记录：仅记录中的组件在用；该组件停用时这个插槽没有在用的部件
  const chosen = { ...s, chosen: { 'slot:candidates': 'yanuo.cand-a' } };
  assert.deepEqual(ids(chosen), ['yanuo.cand-a', ...rest]);
  assert.deepEqual(ids({ ...chosen, off: ['yanuo.cand-a'] }), rest);
  // 只用一个的组件在选用记录里的键
  const keyOf = (id: string): string | null => singleOf(store, store.get(id)?.manifest ?? assert.fail(id));
  assert.deepEqual(['yanuo.cand-a', 'yanuo.quick', 'yanuo.kb-a'].map(keyOf), ['slot:candidates', null, null]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('动作声明的名单：装着的组件里包中有 vr/actions.json 的，不管开关，按组件顺序', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  for (const id of ['yanuo.a', 'yanuo.b', 'yanuo.c']) component(dir, id);
  for (const id of ['yanuo.a', 'yanuo.c']) {
    fs.mkdirSync(path.join(dir, id, 'vr'));
    fs.writeFileSync(path.join(dir, id, 'vr', 'actions.json'), '{}');
  }
  fs.mkdirSync(path.join(dir, 'yanuo.b', 'vr'));
  store.scan([]);
  const s = { ...EMPTY, order: ['yanuo.c', 'yanuo.b', 'yanuo.a'], off: ['yanuo.c'] };
  assert.deepEqual(store.xrFragments(s), [
    { component: 'yanuo.c', dir: path.join(dir, 'yanuo.c') },
    { component: 'yanuo.a', dir: path.join(dir, 'yanuo.a') },
  ]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('文件路径不越出组件目录', () => {
  const { root, store } = setup();
  component(path.join(root, 'installed'), 'yanuo.x');
  store.scan([]);
  assert.ok(store.resolve('yanuo.x', 'page.js')?.endsWith('page.js'));
  assert.equal(store.resolve('yanuo.x', '../yanuo.y/page.js'), null);
  assert.equal(store.resolve('yanuo.x', '../../secret.txt'), null);
  assert.equal(store.resolve('yanuo.none', 'page.js'), null);
  assert.equal(insideDir(root, 'a/b.js'), path.join(root, 'a', 'b.js'));
  assert.equal(insideDir(root, '../x.js'), null);
  assert.equal(insideDir(root, ''), null);
  fs.rmSync(root, { recursive: true, force: true });
});

// 把 dir 打成 zip；inner = 包里多套一层文件夹
function zip(dir: string, out: string, inner = false): string {
  execFileSync(TAR, ['-a', '-cf', out, '-C', inner ? path.dirname(dir) : dir, inner ? path.basename(dir) : '.'], { windowsHide: true });
  return out;
}

test('安装 zip：清单在最外层或唯一子文件夹；同 id 替换；入口文件要在包里；带代码标记', () => {
  const { root, store } = setup();
  const src = path.join(root, 'src');
  component(src, 'test.a');
  const r1 = store.stage(zip(path.join(src, 'test.a'), path.join(root, 'a.zip')));
  assert.ok(r1.ok);
  assert.equal(r1.code, true);
  assert.equal(r1.replaces, null);
  store.install();
  component(src, 'test.a', { version: '1.2.0' });
  const r2 = store.stage(zip(path.join(src, 'test.a'), path.join(root, 'a2.zip'), true));
  assert.ok(r2.ok && r2.replaces === '1.0.0');
  store.install();
  store.scan([]);
  assert.equal(store.all[0]?.manifest.version, '1.2.0');
  fs.rmSync(path.join(src, 'test.a', 'page.js'));
  const r3 = store.stage(zip(path.join(src, 'test.a'), path.join(root, 'a3.zip')));
  assert.ok(!r3.ok && 'error' in r3 && r3.error.includes('page.js'));
  assert.ok(!fs.existsSync(path.join(root, 'installed', '.staging')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('带代码：page / window / main 入口或包里的 Lua 脚本；只有主窗口入口的也算，入口文件要在包里', () => {
  const { root, store } = setup();
  const src = path.join(root, 'src');
  const skin = { skin: 'skin.css', page: undefined };
  component(src, 'test.data', skin);
  component(src, 'test.win', { ...skin, window: 'window.js' });
  for (const id of ['test.data', 'test.win']) fs.writeFileSync(path.join(src, id, 'skin.css'), '');
  const data = readManifest(path.join(src, 'test.data'));
  const win = readManifest(path.join(src, 'test.win'));
  assert.ok(data.ok && win.ok);
  assert.equal(hasCode(data.manifest, path.join(src, 'test.data')), false);
  assert.equal(hasCode(win.manifest, path.join(src, 'test.win')), true);
  // Lua 脚本：only 给了时最外层只看这些名字
  fs.mkdirSync(path.join(src, 'test.data', 'src'));
  fs.writeFileSync(path.join(src, 'test.data', 'src', 'x.lua'), '');
  assert.equal(hasCode(data.manifest, path.join(src, 'test.data')), true);
  assert.equal(hasCode(data.manifest, path.join(src, 'test.data'), ['component.json', 'skin.css']), false);
  assert.equal(hasCode(data.manifest, path.join(src, 'test.data'), ['src']), true);
  // 扫描时计算，列表直接使用该结果
  store.scan([path.join(src, 'test.data'), path.join(src, 'test.win')]);
  assert.deepEqual(store.rows(EMPTY, () => false).map(r => [r.id, r.code]), [['test.data', true], ['test.win', true]]);
  fs.rmSync(path.join(src, 'test.data', 'src'), { recursive: true });
  store.scan([path.join(src, 'test.data')]);
  assert.equal(store.get('test.data')?.code, false);
  // 主窗口入口文件不在包里：安装预览报错；在包里时标成带代码
  const missing = store.stage(zip(path.join(src, 'test.win'), path.join(root, 'w.zip')));
  assert.ok(!missing.ok && 'error' in missing && missing.error.includes('window.js'));
  fs.writeFileSync(path.join(src, 'test.win', 'window.js'), '');
  const ok = store.stage(zip(path.join(src, 'test.win'), path.join(root, 'w2.zip')));
  assert.ok(ok.ok && ok.code);
  store.discard();
  fs.rmSync(root, { recursive: true, force: true });
});

test('清单指向的文件：各入口、图标、皮肤、数据里不在文件夹下的各报一句，都在时为空', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-missing-'));
  const r = parseManifest({
    id: 'a.part', name: 'a', version: '1.0.0', author: 'a', license: 'MIT', slot: 'layout', data: 'layout.json', renderer: 'keys', requires: { keys: {} },
    icon: 'icon.svg', main: 'main.js', window: 'window.js',
  });
  if (!r.ok) assert.fail(r.errors.join('；'));
  fs.writeFileSync(path.join(dir, 'main.js'), '');
  assert.deepEqual(missingFiles(r.manifest, dir), ['window 指向的 window.js 不在包里', 'icon 指向的 icon.svg 不在包里', 'data 指向的 layout.json 不在包里']);
  for (const name of ['window.js', 'icon.svg', 'layout.json']) fs.writeFileSync(path.join(dir, name), '');
  assert.deepEqual(missingFiles(r.manifest, dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('卸载：id 不是「作者.名字」格式的不拼成路径，组件目录外和 node_modules 里的文件夹不动', () => {
  const { root, store } = setup();
  const installed = path.join(root, 'installed');
  component(installed, 'test.x');
  component(root, 'outside');
  component(path.join(installed, 'node_modules'), 'foxpanel-component-x', { id: 'test.pkg' });
  store.scan([], { 'foxpanel-component-x': '1.0.0' });
  assert.equal(store.get('test.x')?.manifest.id, 'test.x');
  assert.equal(store.get('test.none'), undefined);
  for (const id of ['../outside', 'node_modules/foxpanel-component-x', 'node_modules\foxpanel-component-x', '.', '']) {
    assert.throws(() => store.remove(id), /组件不存在/, id);
  }
  assert.ok(fs.existsSync(path.join(root, 'outside', 'component.json')));
  assert.ok(fs.existsSync(path.join(installed, 'node_modules', 'foxpanel-component-x', 'component.json')));
  assert.throws(() => store.remove('test.none'), /组件不存在/);
  store.remove('test.x');
  assert.ok(!fs.existsSync(path.join(installed, 'test.x')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('开发文件夹：同 id 优先于已装的，文件指向开发文件夹；坏清单列进 broken', () => {
  const { root, store } = setup();
  component(path.join(root, 'installed'), 'test.x');
  component(path.join(root, 'work'), 'test.x', { version: '2.0.0' });
  component(path.join(root, 'work'), 'bad', { version: 'x' });
  store.scan([path.join(root, 'work', 'test.x'), path.join(root, 'work', 'bad')]);
  assert.equal(store.all.length, 1);
  assert.equal(store.all[0]?.dev, true);
  assert.equal(store.all[0]?.manifest.version, '2.0.0');
  assert.ok(store.resolve('test.x', 'page.js')?.startsWith(path.join(root, 'work')));
  assert.equal(store.broken[0]?.dev, true);
  store.scan([]);
  assert.equal(store.all[0]?.dev, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('npm 装的组件：读 node_modules/<包名>，同 id 时优先于文件夹；node_modules 本身不当组件；坏清单列进 broken', () => {
  const { root, store } = setup();
  const installed = path.join(root, 'installed');
  component(installed, 'test.x');
  component(path.join(installed, 'node_modules', '@me'), 'foxpanel-component-x', { id: 'test.x', version: '3.0.0' });
  component(path.join(installed, 'node_modules'), 'foxpanel-component-bad', { id: 'test.bad', version: 'x' });
  store.scan([], { '@me/foxpanel-component-x': '3.0.0', 'foxpanel-component-bad': '1.0.0' });
  assert.deepEqual(store.all.map(c => [c.manifest.id, c.manifest.version, c.npm]), [['test.x', '3.0.0', '@me/foxpanel-component-x']]);
  assert.deepEqual(store.broken.map(b => b.name), ['foxpanel-component-bad']);
  store.scan([]);
  assert.deepEqual(store.all.map(c => [c.manifest.version, c.npm]), [['1.0.0', undefined]]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('改动：选用单选插槽的部件(记进选用记录并打开，顺序不动)、同类排序、设置值校验和夹紧', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'yanuo.cand-a', { slot: 'candidates' });
  component(dir, 'yanuo.cand-b', { slot: 'candidates' });
  component(dir, 'yanuo.p1', { fields: [{ key: 'n', type: 'number', label: 'n', default: 1, min: 0, max: 10 }, { key: 'k', type: 'secret', label: 'k' }] });
  component(dir, 'yanuo.p2');
  component(dir, 'yanuo.kb', { page: undefined, panel: { page: 'page.js', width: 480, height: 200, slots: { candidates: { single: true }, sidepage: {} } } });
  store.scan([]);
  const order = ['yanuo.cand-a', 'yanuo.p1', 'yanuo.cand-b', 'yanuo.p2', 'yanuo.kb'];
  let s: ComponentSettings = { ...EMPTY, order, off: ['yanuo.cand-b'] };
  s = applyPatch(s, { kind: 'use', id: 'yanuo.cand-b' }, store.all);
  assert.deepEqual([s.chosen, s.off, s.order], [{ 'slot:candidates': 'yanuo.cand-b' }, [], order]);
  assert.deepEqual(active(store, s).filter(c => c.manifest.slot === 'candidates').map(c => c.manifest.id), ['yanuo.cand-b']);
  s = applyPatch(s, { kind: 'order', ids: ['yanuo.p2', 'yanuo.p1'] }, store.all);
  assert.deepEqual(s.order, ['yanuo.cand-a', 'yanuo.p2', 'yanuo.cand-b', 'yanuo.p1', 'yanuo.kb']);
  s = applyPatch(s, { kind: 'configs', id: 'yanuo.p1', values: { n: 99 } }, store.all);
  assert.equal(store.rows(s, () => false).find(r => r.id === 'yanuo.p1')?.config['n'], 10);
  assert.throws(() => applyPatch(s, { kind: 'configs', id: 'yanuo.p1', values: { n: 'x' } }, store.all));
  assert.throws(() => applyPatch(s, { kind: 'configs', id: 'yanuo.p1', values: { k: 'secret' } }, store.all));
  // 侧栏页的插槽不是单选的，面板也不是
  for (const id of ['yanuo.p1', 'yanuo.kb']) assert.throws(() => applyPatch(s, { kind: 'use', id }, store.all), /该组件可与同类组件同时启用/, id);
  const row = store.rows(s, (id, key) => id === 'yanuo.p1' && key === 'k').find(r => r.id === 'yanuo.p1');
  assert.deepEqual(row?.secrets, { k: true });
  assert.equal(row?.active, true);
  assert.equal(store.rows(s, () => false).find(r => r.id === 'yanuo.cand-a')?.active, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('数据组件：data 的 JSON 读进来、连同 renderer 给有 layout 插槽的面板，不是 JSON 的列进 broken；皮肤仅使用选定的一个，也可全部不用；语言可全部停用', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  const data = (id: string, extra: Record<string, unknown>, files: Record<string, string> = {}): void => {
    fs.mkdirSync(path.join(dir, id), { recursive: true });
    fs.writeFileSync(path.join(dir, id, 'component.json'), JSON.stringify({ id, name: id, version: '1.0.0', author: 'a', license: 'MIT', ...extra }));
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, id, f), text);
  };
  const keys = { slot: 'layout', provides: ['full-keys'], requires: { keys: {} }, data: 'layout.json', renderer: 'keys' };
  data('t.ru', keys, { 'layout.json': JSON.stringify({ rows: [[{ id: 'a', text: ['й', 'Й'] }]] }) });
  data('t.bad', keys, { 'layout.json': '{ rows: ' });
  data('t.keys', { provides: ['keys'] });
  data('t.ime', { provides: ['keyboard'] });
  data('t.skin', { skin: 'skin.css' }, { 'skin.css': '' });
  data('t.warm', { skin: 'skin.css' }, { 'skin.css': '' });
  data('t.zh', { requires: { keyboard: {} }, contributes: { keyboard: { schema: 'clover' } } });
  data('t.en', { requires: { keyboard: {} }, contributes: { keyboard: { schema: 'easy_en' } } });
  data('t.kb', { panel: { page: 'panel.js', width: 100, height: 100, slots: { layout: {} } } }, { 'panel.js': '' });
  store.scan([]);
  let s: ComponentSettings = { ...EMPTY, off: ['t.warm'] };
  assert.deepEqual(store.panelPlans(s)[0]?.parts, { layout: [{ id: 't.ru', name: 't.ru', config: {}, data: { rows: [[{ id: 'a', text: ['й', 'Й'] }]] }, renderer: 'keys' }] });
  assert.deepEqual(store.all.find(c => c.manifest.id === 't.ru')?.data, { rows: [[{ id: 'a', text: ['й', 'Й'] }]] });
  assert.equal(store.broken[0]?.name, 't.bad');
  // 画数据的服务没有在用的提供者：这个部件不算在用，不进面板
  assert.deepEqual(store.panelPlans(applyPatch(s, { kind: 'on', id: 't.keys', on: false }, store.all))[0]?.parts, { layout: [] });
  // 皮肤：启用的恰为一个时即为该组件；两个都开着、没有选用记录时都不在用
  const skinOf = (x: ComponentSettings): string | null | undefined => store.panelPlans(x)[0]?.skin;
  assert.match(skinOf(s) ?? '', /^fox:\/\/component\/t\.skin\/skin\.css\?t=\d+$/);
  assert.equal(skinOf({ ...s, off: [] }), null);
  assert.deepEqual(active(store, { ...s, off: [] }).filter(c => c.manifest.skin !== undefined), []);
  assert.deepEqual([singleOf(store, store.get('t.skin')?.manifest ?? assert.fail('t.skin')), singleOf(store, store.get('t.ru')?.manifest ?? assert.fail('t.ru'))], ['skin:', null]);
  // 选用一个：记进选用记录并打开，顺序不动，只有它在用；它关着时没有在用的皮肤
  const order = ['t.skin', 't.warm'];
  const warm = applyPatch({ ...s, order }, { kind: 'use', id: 't.warm' }, store.all);
  assert.deepEqual([warm.chosen, warm.off, warm.order], [{ 'skin:': 't.warm' }, [], order]);
  assert.match(skinOf(warm) ?? '', /^fox:\/\/component\/t\.warm\/skin\.css\?t=\d+$/);
  assert.equal(skinOf(applyPatch(warm, { kind: 'on', id: 't.warm', on: false }, store.all)), null);
  // 都不用：全部停用并删除选用记录；卸载选用的皮肤时同步删除记录
  const none = applyPatch(warm, { kind: 'none', key: 'skin:' }, store.all);
  assert.deepEqual([none.chosen, [...none.off].sort()], [{}, ['t.skin', 't.warm']]);
  assert.deepEqual(withoutComponents(warm, ['t.warm']).chosen, {});
  s = applyPatch(s, { kind: 'none', key: 'skin:' }, store.all);
  assert.equal(skinOf(s), null);
  // 布局的插槽没写 single：不能选用，选用记录里没有它的键
  assert.throws(() => applyPatch(s, { kind: 'use', id: 't.ru' }, store.all), /该组件可与同类组件同时启用/);
  for (const key of ['slot:layout', 'layout', 'skin', '']) assert.throws(() => applyPatch(s, { kind: 'none', key }, store.all), /没有这一类组件/, key);
  assert.ok(active(store, applyPatch(s, { kind: 'on', id: 't.ru', on: false }, store.all)).every(c => c.manifest.slot !== 'layout'));
  s = applyPatch(s, { kind: 'on', id: 't.zh', on: false }, store.all);
  s = applyPatch(s, { kind: 'on', id: 't.en', on: false }, store.all);
  assert.ok(s.off.includes('t.zh') && s.off.includes('t.en'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('单选插槽的部件：可全部不用，选用记录随之删除；共用 secret 存在 share 下；新设置项的值检查', async () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 't.mt', { slot: 'candidates', main: 'main.js', fields: [
    { key: 'apiKey', type: 'secret', label: 'k', share: 'bailian' },
    { key: 'model', type: 'select', label: 'm', default: 'a', custom: true, options: [{ value: 'a', label: 'a' }] },
    { key: 'rows', type: 'list', label: 'r', fields: [{ key: 'id', label: 'id' }], default: [] },
  ] });
  fs.writeFileSync(path.join(dir, 't.mt', 'main.js'), '');
  component(dir, 't.shell', { page: undefined, panel: { page: 'page.js', width: 480, height: 200, slots: { candidates: { single: true } } } });
  store.scan([]);
  let s: ComponentSettings = { ...EMPTY };
  assert.equal(store.mainComponents(s)[0]?.id, 't.mt');
  assert.equal(store.mainComponents(s)[0]?.mtime, fs.statSync(path.join(dir, 't.mt', 'main.js')).mtimeMs);
  assert.deepEqual(store.mainComponents(s)[0]?.secrets, [{ key: 'apiKey', at: ['share:bailian', 'value'] }]);
  s = applyPatch(s, { kind: 'configs', id: 't.mt', values: { model: 'qwen-mt-plus' } }, store.all);
  s = applyPatch(s, { kind: 'configs', id: 't.mt', values: { rows: [{ id: 'x', extra: 1 }, 'bad'] } }, store.all);
  assert.deepEqual(store.rows(s, () => false)[0]?.config, { model: 'qwen-mt-plus', rows: [{ id: 'x' }] });
  const ports: SettingDef = { key: 'p', label: 'p', type: 'tags', item: 'number', default: [], min: 1, max: 65535 };
  assert.deepEqual(checkValue(ports, [9000, 9000, 0, '9001', 70000, 9002]), [9000, 9002]);
  assert.equal(checkValue(ports, 'x'), undefined);
  s = applyPatch(s, { kind: 'use', id: 't.mt' }, store.all);
  assert.deepEqual(s.chosen, { 'slot:candidates': 't.mt' });
  s = applyPatch(s, { kind: 'none', key: 'slot:candidates' }, store.all);
  assert.deepEqual([s.chosen, s.off], [{}, ['t.mt']]);
  assert.equal(store.mainComponents(s).length, 0);
  // 没有面板把它写成单选的插槽、未安装任何皮肤时不接受该键
  for (const key of ['slot:sidepage', 'skin:']) assert.throws(() => applyPatch(s, { kind: 'none', key }, store.all), /没有这一类组件/, key);
  fs.rmSync(root, { recursive: true, force: true });
});

test('分组和名字：自建分组去重、一个组件只在一个分组；折叠；分组顺序去重；重命名和清除；一次保存几项设置', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'yanuo.p1', { fields: [{ key: 'n', type: 'number', label: 'n', default: 1, min: 0, max: 10 }, { key: 'b', type: 'toggle', label: 'b', default: false }] });
  component(dir, 'yanuo.p2');
  store.scan([]);
  let s: ComponentSettings = { ...EMPTY, order: ['yanuo.p1', 'yanuo.p2'] };
  s = applyPatch(s, { kind: 'groups', groups: [{ id: 'a', name: ' 常用 ', items: ['yanuo.p1', 'yanuo.p2'] }, { id: 'a', name: '重复', items: [] }, { id: 'b', name: '', items: [] }, { id: 'c', name: '第二', items: ['yanuo.p1'] }] }, store.all);
  assert.deepEqual(s.groups, [{ id: 'a', name: '常用', items: ['yanuo.p1', 'yanuo.p2'] }, { id: 'c', name: '第二', items: [] }]);
  s = applyPatch(s, { kind: 'fold', key: 'u:a', folded: true }, store.all);
  s = applyPatch(s, { kind: 'fold', key: 'u:a', folded: true }, store.all);
  assert.deepEqual(s.folded, ['u:a']);
  s = applyPatch(s, { kind: 'fold', key: 'u:a', folded: false }, store.all);
  assert.deepEqual(s.folded, []);
  s = applyPatch(s, { kind: 'name', id: 'yanuo.p1', name: '  我的  ' }, store.all);
  assert.deepEqual(s.names, { 'yanuo.p1': '我的' });
  s = applyPatch(s, { kind: 'name', id: 'yanuo.p1', name: '' }, store.all);
  assert.deepEqual(s.names, {});
  assert.throws(() => applyPatch(s, { kind: 'name', id: 'yanuo.none', name: 'x' }, store.all));
  s = applyPatch(s, { kind: 'configs', id: 'yanuo.p1', values: { n: 20, b: true } }, store.all);
  assert.deepEqual(s.config['yanuo.p1'], { n: 10, b: true });
  assert.throws(() => applyPatch(s, { kind: 'configs', id: 'yanuo.p1', values: { n: 1, b: 'x' } }, store.all));
  fs.rmSync(root, { recursive: true, force: true });
});

test('服务：要的服务没有开着的提供者时不加载；主进程组件的 config、secrets 只有自己的设置，提供者标记 expose 的设置项位于 exposed 中对应服务名下', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'yanuo.cloud', {
    page: undefined, provides: ['cloud'],
    fields: [
      { key: 'apiKey', type: 'secret', label: 'k', share: 'cloud', expose: true },
      { key: 'token', type: 'secret', label: 't', expose: true },
      { key: 'domain', type: 'text', label: 'd', default: 'a.com', expose: true },
      { key: 'x', type: 'text', label: 'x', default: 'svc', expose: true },
      { key: 'inner', type: 'text', label: 'i', default: 'kept' },
      { key: 'pin', type: 'secret', label: 'p' },
    ],
  });
  component(dir, 'yanuo.out', {
    page: undefined, main: 'page.js', process: 'own', provides: ['output'], requires: { cloud: {} },
    fields: [{ key: 'x', type: 'text', label: 'x', default: 'own' }, { key: 'apiKey', type: 'secret', label: 'k' }],
  });
  store.scan([]);
  let s: ComponentSettings = { ...EMPTY, order: ['yanuo.cloud', 'yanuo.out'] };
  assert.deepEqual(active(store, s).map(c => c.manifest.id), ['yanuo.cloud', 'yanuo.out']);
  assert.deepEqual(store.mainComponents(s).map(c => c.id), ['yanuo.out']);
  const [main] = store.mainComponents(s);
  // process 是 own：所在进程的键是组件 id
  assert.equal(main?.group, 'yanuo.out');
  // 自己的：同名的键是自己的值，secret 的位置是自己的
  assert.deepEqual(main?.config, { x: 'own' });
  assert.deepEqual(main?.secrets, [{ key: 'apiKey', at: ['yanuo.out', 'apiKey'] }]);
  // 提供者的：普通项在 config，secret 在 secrets(共用的在 share 下)，没写 expose 的 inner、pin 不在
  assert.deepEqual(main?.exposed, {
    cloud: {
      config: { domain: 'a.com', x: 'svc' },
      secrets: [{ key: 'apiKey', at: ['share:cloud', 'value'] }, { key: 'token', at: ['yanuo.cloud', 'token'] }],
    },
  });
  // 双方保存的值分别存于各自的设置中
  const saved = { ...s, config: { 'yanuo.cloud': { domain: 'b.com', inner: 'changed' }, 'yanuo.out': { x: 'mine' } } };
  const [again] = store.mainComponents(saved);
  assert.deepEqual([again?.config, again?.exposed['cloud']?.config], [{ x: 'mine' }, { domain: 'b.com', x: 'svc' }]);
  assert.deepEqual(store.rows(s, () => false).find(r => r.id === 'yanuo.out')?.requires, [{ name: 'cloud', id: 'yanuo.cloud', on: true }]);
  s = { ...s, off: ['yanuo.cloud'] };
  assert.deepEqual(active(store, s).map(c => c.manifest.id), []);
  assert.equal(store.rows(s, () => false).find(r => r.id === 'yanuo.out')?.requires?.[0]?.on, false);
  fs.rmSync(root, { recursive: true, force: true });
});

// 选用 service 这个服务的 provider 设置项
const pickField = (service: string): Field => ({ key: 'provider', type: 'provider', label: 'p', service });
// 只有主进程入口的服务组件
const serviceOf = (provides: string, more: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ page: undefined, main: 'page.js', provides: [provides], ...more });

test('选用组件的设置项(provider)：仅接受已安装、提供该服务的其他组件；保存时记成该服务选用的提供者，不改变开关状态；列表中包含选用的组件及其是否在用', () => {
  const { root, store } = setup(['dev/dev.synth']);
  const dir = path.join(root, 'installed');
  component(dir, 'a.tts', serviceOf('output', { fields: [pickField('synth')] }));
  component(dir, 'a.synth', serviceOf('synth', { requires: { cloud: {} } }));
  component(dir, 'b.synth', serviceOf('synth'));
  // 提供这个服务、自己又带这个服务的 provider 设置项
  component(dir, 'c.synth', serviceOf('synth', { fields: [pickField('synth')] }));
  component(dir, 'a.cloud', serviceOf('cloud'));
  component(dir, 'a.other', serviceOf('other'));
  component(path.join(root, 'dev'), 'dev.synth', serviceOf('synth'));
  store.scan([]);
  const picksOf = (x: ComponentSettings, id = 'a.tts'): unknown => store.rows(x, () => false).find(r => r.id === id)?.picks;
  const off = ['a.synth', 'b.synth', 'c.synth', 'a.cloud', 'a.other'];
  let s: ComponentSettings = { ...EMPTY, order: ['a.tts', ...off], off };
  // 没选：列表里有这一条，选中的组件是 null
  assert.deepEqual(picksOf(s), [{ name: 'synth', id: null, on: false }]);
  // 不提供这个服务的、没装的、只在这次运行加载的组件和不是字符串的值不收
  const pick = (value: unknown, id = 'a.tts'): ComponentSettings => applyPatch(s, { kind: 'configs', id, values: { provider: value } }, store.all);
  for (const bad of ['a.other', 'x.none', 'dev.synth', 5]) assert.throws(() => pick(bad), /设置值无效：provider/, String(bad));
  // 不接受自身，其他提供者正常接受
  assert.throws(() => pick('c.synth', 'c.synth'), /设置值无效：provider/);
  assert.deepEqual(pick('a.synth', 'c.synth').chosen, { synth: 'a.synth' });
  // 选中 a.synth：只记选用的提供者，组件的设置里不存；该组件及其必需服务若处于停用状态则保持停用
  s = pick('a.synth');
  assert.deepEqual([s.chosen, s.config['a.tts'], s.off], [{ synth: 'a.synth' }, {}, off]);
  assert.deepEqual(picksOf(s), [{ name: 'synth', id: 'a.synth', on: false }]);
  assert.deepEqual(picksOf({ ...s, off: ['a.cloud'] }), [{ name: 'synth', id: 'a.synth', on: false }]);
  assert.deepEqual(picksOf({ ...s, off: [] }), [{ name: 'synth', id: 'a.synth', on: true }]);
  // 选用记录里是不能选的组件(自己、只在这次运行加载的、不提供这个服务的、没装的)：列表里按没选
  for (const [owner, value] of [['c.synth', 'c.synth'], ['a.tts', 'dev.synth'], ['a.tts', 'a.other'], ['a.tts', 'x.none']] as const) {
    assert.deepEqual(picksOf({ ...s, off: [], chosen: { synth: value } }, owner), [{ name: 'synth', id: null, on: false }], `${owner} → ${value}`);
  }
  // 组件的设置里存着的 provider 值不算
  assert.deepEqual(picksOf({ ...s, chosen: {}, config: { 'a.tts': { provider: 'b.synth' } } }), [{ name: 'synth', id: null, on: false }]);
  // 设为未选择：删除选用记录
  s = pick('');
  assert.deepEqual([s.chosen, s.off, picksOf(s)], [{}, off, [{ name: 'synth', id: null, on: false }]]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('选用组件的设置项：同名提供者里有只在这次运行加载的组件时，交给组件代码的值是它，组件列表里仍是选用记录中的组件', () => {
  const { root, store } = setup(['dev/dev.synth']);
  const dir = path.join(root, 'installed');
  component(dir, 'a.tts', serviceOf('output', { page: undefined, main: 'page.js', fields: [pickField('synth')] }));
  component(dir, 'a.synth', serviceOf('synth'));
  component(path.join(root, 'dev'), 'dev.synth', serviceOf('synth', { page: undefined, main: 'page.js', fields: [pickField('synth')] }));
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.tts', 'a.synth'], chosen: { synth: 'a.synth' } };
  assert.equal(mainOf(store, s, 'a.tts')?.config['provider'], 'dev.synth');
  assert.equal(store.rows(s, () => false).find(r => r.id === 'a.tts')?.config['provider'], 'a.synth');
  // 它自己的设置项不指向自己
  assert.equal(mainOf(store, s, 'dev.synth')?.config['provider'], 'a.synth');
  fs.rmSync(root, { recursive: true, force: true });
});

test('开关、选用的改动仅修改指定的组件：其必需服务与选用组件处于停用时不启用', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.user', { requires: { cloud: {} }, fields: [pickField('synth')] });
  component(dir, 'a.cand', { slot: 'candidates', requires: { cloud: {} } });
  component(dir, 'a.cloud', serviceOf('cloud'));
  component(dir, 'a.synth', serviceOf('synth'));
  component(dir, 'a.kb', { page: undefined, panel: { page: 'page.js', width: 480, height: 200, slots: { candidates: { single: true } } } });
  store.scan([]);
  const all = ['a.user', 'a.cand', 'a.cloud', 'a.synth'];
  const s: ComponentSettings = { ...EMPTY, order: all, off: all, config: { 'a.user': { provider: 'a.synth' } } };
  assert.deepEqual(applyPatch(s, { kind: 'on', id: 'a.user', on: true }, store.all).off, ['a.cand', 'a.cloud', 'a.synth']);
  assert.deepEqual(applyPatch(s, { kind: 'use', id: 'a.cand' }, store.all).off, ['a.user', 'a.cloud', 'a.synth']);
  assert.deepEqual(applyPatch({ ...s, off: [] }, { kind: 'on', id: 'a.cloud', on: false }, store.all).off, ['a.cloud']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('打开一个组件依赖的组件：必需的服务的提供者和保存着的选用的组件，逐层向下；该组件自身停用时不做任何改动', () => {
  const { root, store } = setup(['dev/dev.display']);
  const dir = path.join(root, 'installed');
  component(dir, 'a.user', { requires: { cloud: {} }, fields: [pickField('synth')] });
  component(dir, 'a.cloud', serviceOf('cloud', { requires: { net: {} } }));
  component(dir, 'b.cloud', serviceOf('cloud'));
  component(dir, 'a.net', serviceOf('net'));
  component(dir, 'a.synth', serviceOf('synth', { requires: { key: {} } }));
  component(dir, 'b.synth', serviceOf('synth', { fields: [pickField('voice')] }));
  component(dir, 'a.key', serviceOf('key'));
  component(dir, 'a.voice', serviceOf('voice'));
  // 互相要对方提供的服务
  component(dir, 'a.x', serviceOf('x', { requires: { y: {} } }));
  component(dir, 'a.y', serviceOf('y', { requires: { x: {} } }));
  // 要的服务没有组件提供
  component(dir, 'a.lone', { requires: { nothing: {} } });
  // 只在这次运行加载的显示方和装着的显示方提供同一个服务
  component(dir, 'a.pan', { requires: { panels: {} } });
  component(dir, 'a.vr', serviceOf('panels'));
  component(path.join(root, 'dev'), 'dev.display', serviceOf('panels', { requires: { net: {} } }));
  store.scan([]);
  const order = ['a.user', 'a.cloud', 'b.cloud', 'a.net', 'a.synth', 'b.synth', 'a.key', 'a.voice', 'a.x', 'a.y', 'a.lone', 'a.pan', 'a.vr'];
  // 只有 id 开着、别的都关着时，打开它依赖的组件之后被打开的那些
  const opened = (id: string, chosen: ComponentSettings['chosen'] = {}, all = store.loaded): string[] => {
    const off = order.filter(x => x !== id);
    const left = openDependencies({ ...EMPTY, order, off, chosen }, id, all).off;
    return off.filter(x => !left.includes(x));
  };
  // 必需的服务：同名的提供者都关着、装着不止一个、没有选用记录时一个都不打开
  assert.deepEqual(opened('a.user'), []);
  // 有选用记录时启用选用的组件，并逐层启用其必需的服务
  const CLOUD = { cloud: 'a.cloud' };
  assert.deepEqual(opened('a.user', CLOUD), ['a.cloud', 'a.net']);
  assert.deepEqual(opened('a.user', { cloud: 'b.cloud' }), ['b.cloud']);
  // 已有开着的提供者(排在后面的也算)：不打开别的，设置原样返回
  const settled: ComponentSettings = { ...EMPTY, order, off: order.filter(x => x !== 'a.user' && x !== 'b.cloud') };
  assert.equal(openDependencies(settled, 'a.user', store.loaded), settled);
  // provider 设置项的服务选用的组件和它必需的；选用组件自身 provider 设置项所选的组件一并启用
  assert.deepEqual(opened('a.user', { ...CLOUD, synth: 'a.synth' }), ['a.cloud', 'a.net', 'a.synth', 'a.key']);
  assert.deepEqual(opened('a.user', { ...CLOUD, synth: 'b.synth', voice: 'a.voice' }), ['a.cloud', 'a.net', 'b.synth', 'a.voice']);
  // 选用记录里不是能选的组件(不提供这个服务的、没装的、自己)：不算依赖
  for (const value of ['a.key', 'x.none', 'a.user']) assert.deepEqual(opened('a.user', { ...CLOUD, synth: value }), ['a.cloud', 'a.net'], value);
  // 成环的依赖各打开一次
  assert.deepEqual(opened('a.x'), ['a.y']);
  // 要的服务没有组件提供：没有要打开的
  assert.deepEqual(opened('a.lone'), []);
  // 这个组件自己关着、没装：设置原样返回
  const closed: ComponentSettings = { ...EMPTY, order, off: order, chosen: { synth: 'a.synth' } };
  assert.equal(openDependencies(closed, 'a.user', store.loaded), closed);
  assert.equal(openDependencies(closed, 'x.none', store.loaded), closed);
  // 仅在本次运行加载的提供者始终视为启用：不启用已安装的同名提供者，其必需服务正常启用，设置中的开关保持不变
  assert.deepEqual(opened('a.pan'), ['a.net']);
  const withDev: ComponentSettings = { ...EMPTY, order, off: ['dev.display', 'a.vr', 'a.net'] };
  assert.deepEqual(openDependencies(withDev, 'a.pan', store.loaded).off, ['dev.display', 'a.vr']);
  // 不存在时启用已安装的提供者
  assert.deepEqual(opened('a.pan', {}, store.all), ['a.vr']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('一个服务生效的提供者：有选用记录时只认它，没有时在用的恰好一个才算；新增在用提供者时，此前唯一的提供者登记为选用项；列表里每个提供的服务带生效没有和在用的别的提供者个数', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.synth', serviceOf('synth'));
  component(dir, 'b.synth', serviceOf('synth'));
  component(dir, 'a.other', serviceOf('other'));
  component(dir, 'a.side');
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['b.synth', 'a.synth', 'a.other', 'a.side'], off: ['b.synth'] };
  const serves = (x: ComponentSettings, id: string): unknown => store.rows(x, () => false).find(r => r.id === id)?.serves;
  // 没有记录：在用的恰为一个时即为该提供者；不止一个时没有，和组件顺序无关
  assert.equal(servingId(store, 'synth', s), 'a.synth');
  assert.equal(servingId(store, 'synth', { ...s, off: [] }), undefined);
  assert.equal(servingId(store, 'none', s), undefined);
  assert.deepEqual([serves(s, 'a.synth'), serves(s, 'b.synth')], [[{ name: 'synth', serving: true, rivals: 0 }], [{ name: 'synth', serving: false, rivals: 1 }]]);
  for (const id of ['a.synth', 'b.synth']) assert.deepEqual(serves({ ...s, off: [] }, id), [{ name: 'synth', serving: false, rivals: 1 }], id);
  assert.deepEqual([serves(s, 'a.other'), serves(s, 'a.side')], [[{ name: 'other', serving: true, rivals: 0 }], undefined]);
  // 选用：记下并打开它；记录的组件不在用时无生效者，不改用其他组件
  const picked = applyPatch(s, { kind: 'choose', service: 'synth', id: 'b.synth' }, store.all);
  assert.deepEqual([picked.chosen, picked.off], [{ synth: 'b.synth' }, []]);
  assert.equal(servingId(store, 'synth', picked), 'b.synth');
  assert.deepEqual([serves(picked, 'b.synth'), serves(picked, 'a.synth')], [[{ name: 'synth', serving: true, rivals: 1 }], [{ name: 'synth', serving: false, rivals: 1 }]]);
  assert.equal(servingId(store, 'synth', { ...picked, off: ['b.synth'] }), undefined);
  // 不接受未提供该服务或未安装的组件；空串删除记录
  for (const id of ['a.other', 'x.none']) assert.throws(() => applyPatch(s, { kind: 'choose', service: 'synth', id }, store.all), /该组件不提供此服务/, id);
  assert.deepEqual(applyPatch(picked, { kind: 'choose', service: 'synth', id: '' }, store.all).chosen, {});
  // 没有记录、在用的提供者恰好一个的服务名
  const before = sole(store, s);
  assert.deepEqual([...before], [['synth', 'a.synth'], ['other', 'a.other']]);
  assert.deepEqual([...sole(store, { ...s, off: [] })], [['other', 'a.other']]);
  assert.deepEqual([...sole(store, { ...s, chosen: { synth: 'a.synth' } })], [['other', 'a.other']]);
  // 新增在用提供者：此前的提供者登记为选用项
  assert.deepEqual(kept(store, before, { ...s, off: [] }).chosen, { synth: 'a.synth' });
  // 未新增、已有记录或此前的提供者已停用：不登记，设置原样返回
  const same = [s, { ...s, off: [], chosen: { synth: 'b.synth' } }, { ...s, off: ['a.synth'] }];
  for (const x of same) assert.equal(kept(store, before, x), x);
  fs.rmSync(root, { recursive: true, force: true });
});

test('全部提供者都用的服务名：在用的提供者均算正在提供，没有唯一的一个，不登记选用项，选用它的改动被拒绝；写了 every 的组件停用时同样如此，卸载后恢复为只用一个', () => {
  const { root, store, logs } = setup();
  const dir = path.join(root, 'installed');
  const bare = { page: undefined, main: 'page.js' };
  component(dir, 'a.out', { ...bare, provides: ['notes', 'other'] });
  component(dir, 'b.out', { ...bare, provides: ['notes'], fields: [{ key: 'open', type: 'text', label: 'o', default: 'x', expose: true }] });
  component(dir, 'c.out', { ...bare, provides: ['notes'] });
  component(dir, 'a.user', { ...bare, provides: ['ime'], requires: { notes: { every: true } } });
  component(dir, 'a.pick', { ...bare, provides: ['x'], requires: { notes: { optional: true } }, fields: [{ key: 'one', type: 'provider', label: 'p', service: 'notes' }] });
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['b.out', 'a.out', 'c.out', 'a.user', 'a.pick'], off: ['c.out'] };
  assert.deepEqual(['notes', 'other', 'ime'].map(name => viewOf(store, EMPTY).isEvery(name)), [true, false, false]);
  assert.ok(logs.some(l => l.includes('setting one selects a provider of notes')));
  // 没有唯一的一个：不交出设置，provider 设置项为空；全部提供者、应用信息和列表里在用的都算
  assert.equal(servingId(store, 'notes', s), undefined);
  assert.deepEqual(providers(store, 'notes', s), ['b.out', 'a.out']);
  assert.deepEqual(Object.fromEntries(store.appComponents(s).map(c => [c.id, c.serves])), {
    'b.out': ['notes'], 'a.out': ['notes', 'other'], 'c.out': [], 'a.user': ['ime'], 'a.pick': ['x'],
  });
  assert.deepEqual(store.mainComponents(s).find(c => c.id === 'a.user')?.exposed, {});
  assert.deepEqual(store.mainComponents(s).find(c => c.id === 'a.pick')?.config, { one: '' });
  const row = (id: string, x = s): ComponentRow => store.rows(x, () => false).find(r => r.id === id) ?? assert.fail(id);
  assert.deepEqual([row('a.out').serves, row('c.out').serves], [
    [{ name: 'notes', serving: true, rivals: 1 }, { name: 'other', serving: true, rivals: 0 }], [{ name: 'notes', serving: false, rivals: 2 }],
  ]);
  assert.deepEqual(row('a.user').requires, [{ name: 'notes', id: 'b.out', on: true }]);
  assert.deepEqual(row('a.user', { ...s, off: ['a.out', 'b.out', 'c.out'] }).requires, [{ name: 'notes', id: 'b.out', on: false }]);
  // 在用的由一个变为多个：不登记；已有的记录移除，别的记录保留；没有这样的记录时原样返回
  const one = { ...s, off: ['a.out', 'c.out'] };
  assert.deepEqual(Object.fromEntries(sole(store, one)), { ime: 'a.user', x: 'a.pick' });
  assert.equal(kept(store, sole(store, one), s), s);
  assert.deepEqual(withoutEvery(store, { ...s, chosen: { notes: 'a.out', other: 'a.out' } }).chosen, { other: 'a.out' });
  assert.equal(withoutEvery(store, s), s);
  // 选用它的提供者、保存选用它的设置项：拒绝
  for (const id of ['a.out', '']) assert.throws(() => applyPatch(s, { kind: 'choose', service: 'notes', id }, store.all), /该服务的提供者全部都用，不需选用/, id);
  assert.throws(() => applyPatch(s, { kind: 'configs', id: 'a.pick', values: { one: 'a.out' } }, store.all), /该服务的提供者全部都用，不需选用/);
  // 写了 every 的组件停用：仍是全部都用
  assert.deepEqual(row('a.out', { ...s, off: [...s.off, 'a.user'] }).serves?.[0], { name: 'notes', serving: true, rivals: 1 });
  // 卸载它：恢复为只用一个
  fs.rmSync(path.join(dir, 'a.user'), { recursive: true });
  store.scan([]);
  assert.equal(viewOf(store, EMPTY).isEvery('notes'), false);
  assert.equal(servingId(store, 'notes', one), 'b.out');
  assert.deepEqual(kept(store, sole(store, one), s).chosen, { notes: 'b.out' });
  fs.rmSync(root, { recursive: true, force: true });
});

test('皮肤和单选插槽的部件：没有选用记录、启用的恰为一个时视为唯一项；新增启用项时将原唯一项登记为选用项；列表里带形式、插槽名、面板给插槽起的名字和选用记录里的键', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  const candidates = { 'zh-Hans': '候选栏', en: 'Candidate bar' };
  component(dir, 'a.cand', { slot: 'candidates' });
  component(dir, 'b.cand', { slot: 'candidates' });
  component(dir, 'a.skin', { page: undefined, skin: 'page.js' });
  component(dir, 'b.skin', { page: undefined, skin: 'page.js' });
  component(dir, 'a.side');
  component(dir, 'a.kb', { page: undefined, panel: { page: 'page.js', width: 480, height: 200, slots: { candidates: { single: true, name: candidates }, sidepage: {} } } });
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['b.cand', 'a.cand', 'b.skin', 'a.skin', 'a.side', 'a.kb'], off: ['b.cand', 'b.skin'] };
  const single = (x: ComponentSettings): string[] => active(store, x).map(c => c.manifest.id).filter(id => id.endsWith('.cand') || id.endsWith('.skin'));
  // 没起名的插槽的部件没有 label，不是单选的没有 single
  const rows = store.rows(s, () => false);
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.id, [r.form, r.of, r.label, r.single]])), {
    'b.cand': ['part', 'candidates', candidates, 'slot:candidates'], 'a.cand': ['part', 'candidates', candidates, 'slot:candidates'],
    'b.skin': ['skin', undefined, undefined, 'skin:'], 'a.skin': ['skin', undefined, undefined, 'skin:'],
    'a.side': ['part', 'sidepage', undefined, undefined], 'a.kb': ['panel', undefined, undefined, undefined],
  });
  const side = rows.find(r => r.id === 'a.side') ?? assert.fail('a.side');
  assert.ok(!('label' in side) && !('single' in side) && !('kind' in side));
  // 键是 slot:<插槽名> 和 skin:；不是单选的插槽没有键。插槽所属面板的键(panel:<插槽名>)单独计算，仅一块面板声明时即为该面板
  const before = sole(store, s);
  const owned = { 'panel:candidates': 'a.kb', 'panel:sidepage': 'a.kb' };
  assert.deepEqual(Object.fromEntries(before), { 'slot:candidates': 'a.cand', 'skin:': 'a.skin', ...owned });
  assert.deepEqual(single(s), ['a.cand', 'a.skin']);
  // 启用的不止一个且已有选用记录：不存在唯一项
  assert.deepEqual(Object.fromEntries(sole(store, { ...s, off: [] })), owned);
  assert.deepEqual(Object.fromEntries(sole(store, { ...s, chosen: { 'slot:candidates': 'a.cand' } })), { 'skin:': 'a.skin', ...owned });
  // 多出一个开着的：唯一项登记为选用项，在用的仍为该组件
  const more = kept(store, before, { ...s, off: [] });
  assert.deepEqual(more.chosen, { 'slot:candidates': 'a.cand', 'skin:': 'a.skin' });
  assert.deepEqual(single(more), ['a.cand', 'a.skin']);
  assert.deepEqual(single({ ...s, off: [] }), []);
  assert.deepEqual(kept(store, before, { ...s, off: ['b.skin'] }).chosen, { 'slot:candidates': 'a.cand' });
  // 未新增、已有记录或唯一项已停用：不登记，设置原样返回
  const same = [s, { ...s, off: [], chosen: { 'slot:candidates': 'b.cand', 'skin:': 'b.skin' } }, { ...s, off: ['a.cand', 'a.skin'] }];
  for (const x of same) assert.equal(kept(store, before, x), x);
  // 卸载选用的组件：记录随之删除
  assert.deepEqual(withoutComponents(more, ['a.cand']).chosen, { 'skin:': 'a.skin' });
  fs.rmSync(root, { recursive: true, force: true });
});

test('主窗口的改动需一并启用哪些组件的依赖：打开、选用的组件，保存了 provider 设置项的组件；别的改动没有', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.user', { fields: [pickField('synth'), { key: 'n', type: 'number', label: 'n', default: 1 }] });
  component(dir, 'a.cand', { slot: 'candidates' });
  store.scan([]);
  const owner = (patch: ComponentPatch): string | null => dependencyOwner(patch, store.all);
  assert.equal(owner({ kind: 'on', id: 'a.user', on: true }), 'a.user');
  assert.equal(owner({ kind: 'on', id: 'a.user', on: false }), null);
  assert.equal(owner({ kind: 'use', id: 'a.cand' }), 'a.cand');
  assert.equal(owner({ kind: 'configs', id: 'a.user', values: { n: 2, provider: '' } }), 'a.user');
  assert.equal(owner({ kind: 'configs', id: 'a.user', values: { n: 2 } }), null);
  assert.equal(owner({ kind: 'configs', id: 'a.cand', values: { provider: 'a.user' } }), null);
  assert.equal(owner({ kind: 'configs', id: 'x.none', values: { provider: 'a.user' } }), null);
  const others: ComponentPatch[] = [
    { kind: 'order', ids: ['a.user'] }, { kind: 'none', key: 'slot:candidates' }, { kind: 'name', id: 'a.user', name: 'x' },
    { kind: 'devMode', on: true }, { kind: 'fold', key: 'u:g', folded: true }, { kind: 'groups', groups: [] }, { kind: 'market', market: EMPTY.market },
  ];
  for (const patch of others) assert.equal(owner(patch), null, patch.kind);
  fs.rmSync(root, { recursive: true, force: true });
});

test('卸载组件后的设置：删除其设置、顺序、开关及选用它的记录，其余保持不变', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.tts', serviceOf('output', { fields: [pickField('synth'), { key: 'n', type: 'number', label: 'n', default: 1 }] }));
  component(dir, 'b.tts', serviceOf('output', { fields: [pickField('synth')] }));
  component(dir, 'a.plain', serviceOf('plain', { fields: [{ key: 'provider', type: 'text', label: 'p', default: '' }] }));
  component(dir, 'b.synth', serviceOf('synth'));
  store.scan([]);
  const s: ComponentSettings = {
    ...EMPTY, order: ['a.tts', 'a.synth', 'b.tts', 'b.synth'], off: ['a.synth', 'b.synth'],
    // 设置里值等于它的 id 的项不是选用记录：不动
    config: { 'a.tts': { n: 3 }, 'a.synth': { voice: 'x' }, 'a.plain': { provider: 'a.synth' }, 'x.gone': { provider: 'a.synth' } },
    chosen: { synth: 'a.synth', voice: 'a.synth', other: 'b.synth' },
  };
  const next = withoutComponents(s, ['a.synth']);
  assert.deepEqual(next, {
    ...s, order: ['a.tts', 'b.tts', 'b.synth'], off: ['b.synth'],
    config: { 'a.tts': { n: 3 }, 'a.plain': { provider: 'a.synth' }, 'x.gone': { provider: 'a.synth' } },
    chosen: { other: 'b.synth' },
  });
  assert.deepEqual([s.config['a.synth'], s.chosen['synth']], [{ voice: 'x' }, 'a.synth']);
  // 配置文件里叫 __proto__ 的键照样是自己的一项，不变成新对象的原型
  const odd = { ...s, config: JSON.parse('{"__proto__":{"a.tts":{"n":9}},"b.tts":{"n":1}}') as ComponentSettings['config'] };
  const kept = withoutComponents(odd, ['a.synth']);
  assert.deepEqual(Object.keys(kept.config), ['__proto__', 'b.tts']);
  assert.equal(kept.config['a.tts'], undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

// 交出设置的服务组件：from(文字，默认值是它自己的 id)和 apiKey(secret)都写了 expose
const exposing = (id: string, provides: string, more: Record<string, unknown> = {}): Record<string, unknown> => serviceOf(provides, {
  fields: [{ key: 'from', type: 'text', label: 'f', default: id, expose: true }, { key: 'apiKey', type: 'secret', label: 'k', expose: true }],
  ...more,
});
// exposing(id, …) 提供的设置
const partFrom = (id: string): object => ({ config: { from: id }, secrets: [{ key: 'apiKey', at: [id, 'apiKey'] }] });
// 组件进程要加载的组件里的一个
const mainOf = (store: ComponentStore, s: ComponentSettings, id: string): ReturnType<ComponentStore['mainComponents']>[number] | undefined =>
  store.mainComponents(s).find(c => c.id === id);

test('交出的设置：提供者一项都没写 expose 或没有设置项时，exposed 里没有这个服务名；没写 requires 的组件的 exposed 是空的', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.cloud', serviceOf('cloud', { fields: [{ key: 'domain', type: 'text', label: 'd', default: 'a.com' }, { key: 'apiKey', type: 'secret', label: 'k', share: 'cloud' }] }));
  component(dir, 'a.bare', serviceOf('bare'));
  component(dir, 'a.out', serviceOf('output', { requires: { cloud: {}, bare: {} } }));
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.cloud', 'a.bare', 'a.out'] };
  assert.deepEqual(store.mainComponents(s).map(c => [c.id, c.config, c.secrets, c.exposed]), [
    ['a.cloud', { domain: 'a.com' }, [{ key: 'apiKey', at: ['share:cloud', 'value'] }], {}],
    ['a.bare', {}, [], {}],
    ['a.out', {}, [], {}],
  ]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('交出的设置：requires 几个服务时各在各的服务名下，同名的键互不相干；一个组件提供两个服务名时两个名字下各有一份', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.cloud', exposing('a.cloud', 'cloud'));
  component(dir, 'a.key', serviceOf('key', {
    fields: [{ key: 'from', type: 'text', label: 'f', default: 'a.key', expose: true }, { key: 'apiKey', type: 'secret', label: 'k', share: 'key-pool', expose: true }],
  }));
  component(dir, 'a.twin', serviceOf('left', { provides: ['left', 'right'], fields: [{ key: 'from', type: 'text', label: 'f', default: 'a.twin', expose: true }] }));
  component(dir, 'a.out', serviceOf('output', {
    requires: { key: {}, cloud: {}, left: {}, right: {} },
    fields: [{ key: 'from', type: 'text', label: 'f', default: 'a.out' }, { key: 'apiKey', type: 'secret', label: 'k' }],
  }));
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.cloud', 'a.key', 'a.twin', 'a.out'] };
  const out = mainOf(store, s, 'a.out');
  assert.deepEqual([out?.config, out?.secrets], [{ from: 'a.out' }, [{ key: 'apiKey', at: ['a.out', 'apiKey'] }]]);
  assert.deepEqual(out?.exposed, {
    key: { config: { from: 'a.key' }, secrets: [{ key: 'apiKey', at: ['share:key-pool', 'value'] }] },
    cloud: partFrom('a.cloud'),
    left: { config: { from: 'a.twin' }, secrets: [] },
    right: { config: { from: 'a.twin' }, secrets: [] },
  });
  // 一个提供者保存的值只进它自己的服务名下
  const saved = mainOf(store, { ...s, config: { 'a.cloud': { from: 'saved' } } }, 'a.out');
  assert.deepEqual([saved?.config['from'], saved?.exposed['cloud']?.config['from'], saved?.exposed['key']?.config['from']], ['a.out', 'saved', 'a.key']);
  // 提供者自己的 exposed 里没有自己交出的
  assert.deepEqual(mainOf(store, s, 'a.cloud')?.exposed, {});
  fs.rmSync(root, { recursive: true, force: true });
});

test('交出的设置：同名提供者仅取选用的组件，它没写 expose 时别的写了也不给；没有选用记录时在用的恰好一个才取；组件列表里必需服务一栏指的是同一个组件', () => {
  // 往组件目录里放：三个同名的提供者(a.cloud 没写 expose，c.cloud 还要 net 服务)和用它的 a.out
  const fill = (dir: string): void => {
    component(dir, 'a.cloud', serviceOf('cloud', { fields: [{ key: 'from', type: 'text', label: 'f', default: 'a.cloud' }] }));
    component(dir, 'b.cloud', exposing('b.cloud', 'cloud'));
    component(dir, 'c.cloud', exposing('c.cloud', 'cloud', { requires: { net: {} } }));
    component(dir, 'a.net', serviceOf('net'));
    component(dir, 'a.out', serviceOf('output', { requires: { cloud: {} } }));
  };
  // [必需服务一栏, a.out 获得的 exposed(a.out 不在用时是 undefined)]
  const seen = (store: ComponentStore, x: ComponentSettings): unknown[] =>
    [store.rows(x, () => false).find(r => r.id === 'a.out')?.requires, mainOf(store, x, 'a.out')?.exposed];
  const { root, store } = setup();
  fill(path.join(root, 'installed'));
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.cloud', 'b.cloud', 'c.cloud', 'a.net', 'a.out'], chosen: { cloud: 'a.cloud' } };
  // 选用的没写 expose：别的两个写了也不给
  assert.deepEqual(seen(store, s), [[{ name: 'cloud', id: 'a.cloud', on: true }], {}]);
  // 选用另一个：和组件顺序无关
  assert.deepEqual(seen(store, { ...s, chosen: { cloud: 'b.cloud' } }), [[{ name: 'cloud', id: 'b.cloud', on: true }], { cloud: partFrom('b.cloud') }]);
  // 选用的组件已停用：该服务无生效提供者，不改用其他组件
  assert.deepEqual(seen(store, { ...s, off: ['a.cloud'] }), [[{ name: 'cloud', id: 'a.cloud', on: false }], {}]);
  // 选用的缺服务不算在用时也一样；它要的服务开着时是它
  const third = { ...s, chosen: { cloud: 'c.cloud' } };
  assert.deepEqual(seen(store, third), [[{ name: 'cloud', id: 'c.cloud', on: true }], { cloud: partFrom('c.cloud') }]);
  assert.deepEqual(seen(store, { ...third, off: ['a.net'] }), [[{ name: 'cloud', id: 'c.cloud', on: false }], {}]);
  // 没有选用记录：在用的提供者不止一个时没有生效的，恰好一个时是它
  const none = { ...s, chosen: {} };
  assert.deepEqual(seen(store, none), [[{ name: 'cloud', id: 'a.cloud', on: false }], {}]);
  assert.deepEqual(seen(store, { ...none, off: ['a.cloud', 'c.cloud'] }), [[{ name: 'cloud', id: 'b.cloud', on: true }], { cloud: partFrom('b.cloud') }]);
  // 提供者都关着：a.out 不在用，不进组件进程
  assert.deepEqual(seen(store, { ...s, off: ['a.cloud', 'b.cloud', 'c.cloud'] }), [[{ name: 'cloud', id: 'a.cloud', on: false }], undefined]);
  fs.rmSync(root, { recursive: true, force: true });

  // 只在这次运行加载的提供者排在全部组件前面：必需服务一栏和交出设置的都是它
  const dev = setup(['dev/dev.cloud']);
  fill(path.join(dev.root, 'installed'));
  component(path.join(dev.root, 'dev'), 'dev.cloud', exposing('dev.cloud', 'cloud'));
  dev.store.scan([]);
  assert.deepEqual(seen(dev.store, s), [[{ name: 'cloud', id: 'dev.cloud', on: true }], { cloud: partFrom('dev.cloud') }]);
  assert.deepEqual(seen(dev.store, { ...s, off: ['a.cloud', 'b.cloud', 'c.cloud', 'dev.cloud'] }), [[{ name: 'cloud', id: 'dev.cloud', on: true }], { cloud: partFrom('dev.cloud') }]);
  fs.rmSync(dev.root, { recursive: true, force: true });
});

test('给可选的服务数据：没有在用的提供者时组件仍在用，提供者交出的设置不给它', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.cloud', exposing('a.cloud', 'cloud'));
  component(dir, 'a.giver', { page: undefined, main: 'page.js', requires: { cloud: { optional: true } }, contributes: { cloud: { x: 1 } } });
  store.scan([]);
  assert.deepEqual(active(store, { ...EMPTY, off: ['a.cloud'] }).map(c => c.manifest.id), ['a.giver']);
  assert.deepEqual(mainOf(store, EMPTY, 'a.giver')?.exposed, {});
  assert.deepEqual(viewOf(store, EMPTY).remotesOf(['a.giver']), ['cloud']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('单选的类里不是选用的那个不算在用：依赖其服务的组件同样不计入；同类中剩余恰为一个时即为该组件', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  panelComponent(dir, 'a.kb', { slots: { candidates: { single: true } } });
  // 两个皮肤，其中一个还提供 paint 服务；两个候选栏，其中一个要 paint
  component(dir, 'a.skin', { page: undefined, skin: 'page.js' });
  component(dir, 'b.skin', { page: undefined, skin: 'page.js', provides: ['paint'] });
  component(dir, 'a.cand', { slot: 'candidates', requires: { paint: {} } });
  component(dir, 'b.cand', { slot: 'candidates' });
  store.scan([]);
  const used = (chosen: ComponentSettings['chosen']): string[] => active(store, { ...EMPTY, chosen }).map(c => c.manifest.id).sort();
  // 选用的皮肤不提供 paint：要它的候选栏不算，剩余的候选栏为唯一项
  assert.deepEqual(used({ 'skin:': 'a.skin' }), ['a.kb', 'a.skin', 'b.cand']);
  // 选用提供 paint 的皮肤：两个候选栏都能用、没有选用记录，都不算
  assert.deepEqual(used({ 'skin:': 'b.skin' }), ['a.kb', 'b.skin']);
  assert.deepEqual(used({ 'skin:': 'b.skin', 'slot:candidates': 'a.cand' }), ['a.cand', 'a.kb', 'b.skin']);
  // 皮肤也没有选用记录：两类都不止一个，都不算
  assert.deepEqual(used({}), ['a.kb']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('交出的设置：只给清单 requires 里必需的服务，可选的不给', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.cloud', exposing('a.cloud', 'cloud'));
  component(dir, 'a.key', exposing('a.key', 'key'));
  component(dir, 'a.out', serviceOf('output', { requires: { key: {}, cloud: { optional: true } } }));
  component(dir, 'b.out', serviceOf('output', { requires: { cloud: { optional: true }, key: { optional: true } } }));
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.cloud', 'a.key', 'a.out', 'b.out'] };
  assert.deepEqual(mainOf(store, s, 'a.out')?.exposed, { key: partFrom('a.key') });
  assert.deepEqual(mainOf(store, s, 'b.out')?.exposed, {});
  fs.rmSync(root, { recursive: true, force: true });
});

test('服务：提供者自己缺服务不算在用时，要它的组件也不算；必需服务一栏按清单的次序，写明提供者在不在用', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.ime', { provides: ['keyboard'] });
  component(dir, 'a.keys', { provides: ['keys'], requires: { keyboard: {} } });
  component(dir, 'a.d68', { slot: 'layout', provides: ['full-keys'], requires: { keys: {} } });
  component(dir, 'a.deep', { requires: { 'd68-extra': {} } });
  component(dir, 'a.extra', { provides: ['d68-extra'], requires: { keys: {}, keyboard: {} } });
  component(dir, 'a.shell', { page: undefined, panel: { page: 'page.js', width: 100, height: 64, slots: { layout: {}, sidepage: {} } } });
  component(dir, 'a.self', { provides: ['self'], requires: { self: {} } });
  component(dir, 'a.zh', { page: undefined, contributes: { keyboard: { short: '中' } }, requires: { self: {}, keyboard: {} } });
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.d68', 'a.deep', 'a.extra', 'a.keys', 'a.ime', 'a.shell', 'a.self', 'a.zh'] };
  const ids = (x: ComponentSettings): string[] => active(store, x).map(c => c.manifest.id);
  const needs = (x: ComponentSettings, id: string): unknown => store.rows(x, () => false).find(r => r.id === id)?.requires;
  assert.deepEqual(ids(s), s.order);
  assert.deepEqual(needs(s, 'a.d68'), [{ name: 'keys', id: 'a.keys', on: true }]);
  assert.deepEqual(needs(s, 'a.zh'), [{ name: 'self', id: 'a.self', on: true }, { name: 'keyboard', id: 'a.ime', on: true }]);

  // 停用最底层的提供者：逐层依赖它的组件均不计入，和它无关的照常；面板还在，插槽里没有部件，也不带服务
  const off = { ...s, off: ['a.ime'] };
  assert.deepEqual(ids(off), ['a.shell', 'a.self']);
  assert.deepEqual(store.panelPlans(off).map(p => [p.id, p.parts, p.services]), [['a.shell', { layout: [], sidepage: [] }, []]]);
  assert.deepEqual(needs(off, 'a.keys'), [{ name: 'keyboard', id: 'a.ime', on: false }]);
  assert.deepEqual(needs(off, 'a.d68'), [{ name: 'keys', id: 'a.keys', on: false }]);
  assert.deepEqual(needs(off, 'a.deep'), [{ name: 'd68-extra', id: 'a.extra', on: false }]);
  // 必需的服务有一个没有在用的提供者：不算在用
  assert.deepEqual(needs(off, 'a.zh'), [{ name: 'self', id: 'a.self', on: true }, { name: 'keyboard', id: 'a.ime', on: false }]);

  // 停用中间层：下层提供者仍在用，依赖它的上层组件不计入
  const mid = { ...s, off: ['a.keys'] };
  assert.deepEqual(ids(mid), ['a.ime', 'a.shell', 'a.self', 'a.zh']);
  assert.deepEqual(providers(store, 'keys', mid), []);
  assert.deepEqual(providers(store, 'keyboard', mid), ['a.ime']);

  // 同名的提供者有两个：排前面的缺服务不算时，必需服务一栏指向在用的提供者
  component(dir, 'b.keys', { provides: ['keys'] });
  store.scan([]);
  const two = { ...off, order: [...off.order, 'b.keys'] };
  assert.deepEqual(ids(two), ['a.d68', 'a.shell', 'a.self', 'b.keys']);
  assert.deepEqual(needs(two, 'a.d68'), [{ name: 'keys', id: 'b.keys', on: true }]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('远程服务的提供者：开着的组件里清单 provides 有这个名字的，按设置顺序；关着的、要的服务没开的不算', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.vr', { page: undefined, main: 'page.js', provides: ['panels'] });
  component(dir, 'b.desk', { page: undefined, main: 'page.js', provides: ['panels', 'desk'] });
  component(dir, 'c.needy', { page: undefined, main: 'page.js', provides: ['panels'], requires: { cloud: {} } });
  component(dir, 'd.side', {});
  store.scan([]);
  let s: ComponentSettings = { ...EMPTY, order: ['a.vr', 'b.desk', 'c.needy', 'd.side'] };
  assert.deepEqual(providers(store, 'panels', s), ['a.vr', 'b.desk']);
  assert.deepEqual([providers(store, 'desk', s), providers(store, 'cloud', s), providers(store, 'd.side', s)], [['b.desk'], [], []]);
  // 顺序变化时随之变化；排在首位的停用后，其后一个排在首位
  s = { ...s, order: ['b.desk', 'a.vr', 'c.needy', 'd.side'] };
  assert.deepEqual(providers(store, 'panels', s), ['b.desk', 'a.vr']);
  s = { ...s, off: ['b.desk'] };
  assert.deepEqual([providers(store, 'panels', s), providers(store, 'desk', s)], [['a.vr'], []]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('一个页面可访问的远程服务：这一页加载的组件清单 requires 里的名字合在一起，可选的也算；可选的服务不影响组件算不算开着', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.ime', { provides: ['keyboard'] });
  component(dir, 'a.keys', { provides: ['keys'], requires: { keyboard: {} } });
  component(dir, 'a.d68', { slot: 'layout', provides: ['full-keys'], requires: { keys: {} } });
  component(dir, 'a.side', { requires: { keyboard: { optional: true }, panels: { optional: true } } });
  component(dir, 'a.plain', {});
  component(dir, 'a.asr', { page: undefined, media: 'page.js', main: 'page.js', provides: ['dictation'], requires: { keyboard: { optional: true }, keys: {} } });
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.ime', 'a.keys', 'a.d68', 'a.side', 'a.plain', 'a.asr'] };
  // 一页加载的组件各自写的名字，重复的只留一个；没写的组件不带来名字
  const page = ['a.ime', 'a.keys', 'a.d68', 'a.side', 'a.plain'];
  assert.deepEqual(viewOf(store, EMPTY).remotesOf(page), ['keyboard', 'keys', 'panels']);
  assert.deepEqual([viewOf(store, EMPTY).remotesOf(['a.plain']), viewOf(store, EMPTY).remotesOf([]), viewOf(store, EMPTY).remotesOf(['a.none'])], [[], [], []]);
  // 媒体页面按自己加载的组件(清单写了 media 入口的)算，不包含其他页面的组件
  const media = store.mediaPlan(s);
  assert.deepEqual([media.components.map(c => c.id), media.remotes], [['a.asr'], ['keys', 'keyboard']]);
  // 可选的服务没有提供者：组件仍算开着(必需的没有时才不算)
  assert.ok(active(store, s).some(c => c.manifest.id === 'a.side'));
  const off = { ...s, off: ['a.ime'] };
  const left = active(store, off).map(c => c.manifest.id);
  assert.deepEqual([left.includes('a.keys'), left.includes('a.side'), left.includes('a.plain')], [false, true, true]);
  assert.deepEqual(viewOf(store, EMPTY).remotesOf(['a.side', 'a.plain']), ['keyboard', 'panels']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('应用信息里的组件：装着的全部，按设置顺序，带目录、清单、开关和是否正在用', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.out', { page: undefined, main: 'page.js', provides: ['output'], requires: { cloud: {} } });
  component(dir, 'a.cloud', { page: undefined, provides: ['cloud'] });
  component(dir, 'a.zh', { page: undefined, requires: { keyboard: {} }, contributes: { keyboard: { short: '中' } } });
  component(dir, 'a.ime', { page: undefined, provides: ['keyboard'] });
  component(dir, 'a.skin', { page: undefined, skin: 'page.js' });
  component(dir, 'b.skin', { page: undefined, skin: 'page.js' });
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, order: ['a.zh', 'a.out', 'b.skin', 'a.skin', 'a.cloud', 'a.ime'], off: ['a.cloud'], chosen: { 'skin:': 'a.skin' } };
  const list = store.appComponents(s);
  assert.deepEqual(list.map(c => [c.id, c.on, c.active]), [
    ['a.zh', true, true],
    ['a.out', true, false],       // 要的服务关着
    ['b.skin', true, false],      // 开着但不是选用的皮肤，排在前面也不算
    ['a.skin', true, true],       // 选用的皮肤
    ['a.cloud', false, false],
    ['a.ime', true, true],
  ]);
  const zh = list[0];
  assert.deepEqual(Object.keys(zh ?? {}).sort(), ['active', 'dir', 'id', 'manifest', 'name', 'on', 'serves']);
  assert.deepEqual([zh?.dir, zh?.name, zh?.manifest.contributes, zh?.manifest.id], [path.join(dir, 'a.zh'), 'a.zh', { keyboard: { short: '中' } }, 'a.zh']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('配置文件里的组件设置：缺的项用默认值，格式错误的项予以舍弃；没有 groups 时用预装列表的分组', () => {
  const pre = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-pre-'));
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify([{ group: 'basic', ids: ['yanuo.a'] }]));
  assert.deepEqual(readComponents(undefined, pre), { ...EMPTY, groups: [{ id: 'basic', name: 'basic', items: ['yanuo.a'] }] });
  assert.deepEqual(readComponents([], pre).order, []);
  const s = readComponents({
    order: ['yanuo.a', 1], off: 'x', devMode: 1, groups: [], folded: ['u:a', null],
    config: { 'yanuo.a': { n: 1 }, 'yanuo.b': 5, 'yanuo.c': 'x', 'yanuo.d': [1], 'yanuo.e': null },
    names: { 'yanuo.a': '甲', 'yanuo.b': 2 }, market: { registry: 'ftp://x', scripts: true },
  }, pre);
  assert.deepEqual(s, {
    ...EMPTY, order: ['yanuo.a'], folded: ['u:a'], config: { 'yanuo.a': { n: 1 } }, names: { 'yanuo.a': '甲' },
    market: { registry: 'https://registry.npmmirror.com', scripts: true },
  });
  // 各项在配置文件里的顺序
  assert.deepEqual(Object.keys(s), ['order', 'off', 'config', 'chosen', 'dev', 'devMode', 'groups', 'folded', 'names', 'market']);
  // 选用记录：只留值是非空字符串的
  assert.deepEqual(readComponents({ chosen: { synth: 'a.synth', bad: 5, empty: '', none: null } }, pre).chosen, { synth: 'a.synth' });
  assert.deepEqual(readComponents({ chosen: ['a.synth'] }, pre).chosen, {});
  fs.rmSync(pre, { recursive: true, force: true });
});

test('组件设置里某个组件的 config 不是对象时按默认值，不影响别的组件', () => {
  const { root, store } = setup();
  component(path.join(root, 'installed'), 'yanuo.p1', { fields: [{ key: 'n', type: 'number', label: 'n', default: 1 }] });
  store.scan([]);
  const s = readComponents({ config: { 'yanuo.p1': 7 } }, path.join(root, 'pre'));
  assert.deepEqual(store.rows(s, () => false)[0]?.config, { n: 1 });
  fs.rmSync(root, { recursive: true, force: true });
});

// ---- 面板 ----

// 一个声明了面板的组件：清单默认只有 panel 字段(入口在 panel.page)，入口文件写进去
function panelComponent(root: string, id: string, panel: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): void {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'component.json'), JSON.stringify({
    id, name: id, version: '1.0.0', author: 'test', license: 'MIT', panel: { page: 'panel.js', width: 480, height: 200, ...panel }, ...extra,
  }));
  for (const file of ['panel.js', 'page.js', 'main.js', 'window.js']) fs.writeFileSync(path.join(dir, file), `// ${id}`);
}

// 把文件的修改时间设成 seconds 秒
const touch = (file: string, seconds: number): void => fs.utimesSync(file, seconds, seconds);

test('面板目录：开着的组件声明的面板，按组件顺序，带清单的值和默认值；关着的、要的服务没开的不算；预装的标出来', () => {
  const { root, pre, store } = setup();
  const dir = path.join(root, 'installed');
  panelComponent(dir, 'a.clock', {}, { icon: 'icon.svg', name: { en: 'Clock' } });
  panelComponent(dir, 'a.kb', { width: 1400, height: 490, scale: 2, fps: 60, meters: 0.8, minMeters: 0.4, maxMeters: 1.6, spawn: 'low', keep: true, sound: true, slots: { layout: {} } });
  panelComponent(dir, 'a.wrist', { anchor: 'left', meters: 0.14 });
  panelComponent(dir, 'a.needy', {}, { requires: { weather: {} } });
  // 提供服务的组件也能声明面板
  panelComponent(dir, 'a.svc', {}, { provides: ['notes'], main: 'main.js' });
  component(dir, 'a.side');
  fs.mkdirSync(pre, { recursive: true });
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify([{ group: 'panels', ids: ['a.kb'] }, 'a.wrist']));
  store.scan([]);
  const s = { ...EMPTY, order: ['a.kb', 'a.clock', 'a.wrist', 'a.svc', 'a.needy', 'a.side'] };
  const list = store.panelInfos(s);
  assert.deepEqual(list.map(p => p.id), ['a.kb', 'a.clock', 'a.wrist', 'a.svc']);
  assert.deepEqual(list[0], {
    id: 'a.kb', name: 'a.kb', width: 1400, height: 490, scale: 2, fps: 60, meters: 0.8, minMeters: 0.4, maxMeters: 1.6,
    anchor: 'world', spawn: 'low', glance: false, keep: true, pieces: [],
  });
  assert.deepEqual(list[1], {
    id: 'a.clock', name: { en: 'Clock' }, icon: 'fox://component/a.clock/icon.svg', width: 480, height: 200, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2,
    anchor: 'world', spawn: 'front', glance: false, keep: false, pieces: [],
  });
  assert.deepEqual([list[2]?.anchor, list[2]?.glance, list[2]?.meters], ['left', true, 0.14]);
  // 关掉、换顺序
  assert.deepEqual(store.panelInfos({ ...s, off: ['a.kb'], order: ['a.wrist', 'a.clock'] }).map(p => p.id), ['a.wrist', 'a.clock', 'a.svc']);
  // 没有声明面板的组件
  assert.deepEqual(store.panelInfos({ ...s, off: ['a.kb', 'a.clock', 'a.wrist', 'a.svc'] }), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('面板的计划：根是 panel.page，地址带入口文件的修改时间；页面尺寸、出不出声、皮肤；没有插槽的面板不加载任何部件', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  panelComponent(dir, 'a.clock', { sound: true }, { icon: 'icon.svg', config: { type: 'object', dict: { h24: { type: 'boolean', meta: { description: '24', default: true } } } } });
  component(dir, 'a.side', { requires: { keyboard: {} } });
  component(dir, 'a.skin', { skin: 'skin.css', page: undefined });
  touch(path.join(dir, 'a.clock', 'panel.js'), 1700);
  fs.writeFileSync(path.join(dir, 'a.skin', 'skin.css'), '');
  touch(path.join(dir, 'a.skin', 'skin.css'), 1800);
  store.scan([]);
  const s = { ...EMPTY, config: { 'a.clock': { h24: false } } };
  assert.deepEqual(store.panelPlans(s), [{
    kind: 'panel', id: 'a.clock', size: { width: 480, height: 200 },
    root: { id: 'a.clock', name: 'a.clock', icon: 'fox://component/a.clock/icon.svg', config: { h24: false }, url: 'fox://component/a.clock/panel.js?t=1700000' },
    parts: {}, services: [], remotes: [], skin: 'fox://component/a.skin/skin.css?t=1800000', sound: true, focusable: true, preview: false, pieced: false,
  }]);
  // 入口文件变更时地址随之变化，整份计划(页面的重载签名)就不一样
  const before = JSON.stringify(store.panelPlans(s));
  touch(path.join(dir, 'a.clock', 'panel.js'), 1701);
  const after = store.panelPlans(s);
  assert.equal(after[0]?.root.url, 'fox://component/a.clock/panel.js?t=1701000');
  assert.notEqual(JSON.stringify(after), before);
  // 没有皮肤、组件关了
  assert.equal(store.panelPlans({ ...s, off: ['a.skin'] })[0]?.skin, null);
  assert.deepEqual(store.panelPlans({ ...s, off: ['a.clock'] }), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('布局可以同时开几个：都进面板的 layout 插槽，按组件顺序；语言要的布局名没有在用的布局提供、输入法组件没有在用时，这种语言不算在用；列表里语言是数据，名字取自提供者的 accepts', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  const languages = { 'zh-Hans': '语言', en: 'Languages' };
  panelComponent(dir, 'a.kb', { slots: { layout: {} } });
  component(dir, 'a.d68', { slot: 'layout', provides: ['full-keys'] });
  component(dir, 'a.wide', { slot: 'layout', provides: ['full-keys'] });
  component(dir, 'a.nine', { slot: 'layout', provides: ['t9-keys'] });
  component(dir, 'a.ime', { page: undefined, provides: ['keyboard'], accepts: { keyboard: languages } });
  component(dir, 'a.zh', { page: undefined, contributes: { keyboard: { schema: 'clover' } }, requires: { 'full-keys': {}, keyboard: {} } });
  component(dir, 'a.t9', { page: undefined, contributes: { keyboard: { schema: 't9' } }, requires: { 't9-keys': {}, keyboard: {} } });
  store.scan([]);
  const ids = (s: ComponentSettings): string[] => active(store, s).map(c => c.manifest.id);
  const parts = (s: ComponentSettings): string[] => (store.panelPlans(s)[0]?.parts['layout'] ?? []).map(c => c.id);
  const all = { ...EMPTY, order: ['a.ime', 'a.kb', 'a.nine', 'a.d68', 'a.wide', 'a.zh', 'a.t9'] };
  assert.deepEqual([parts(all), ids(all)], [['a.nine', 'a.d68', 'a.wide'], ['a.ime', 'a.kb', 'a.nine', 'a.d68', 'a.wide', 'a.zh', 'a.t9']]);
  assert.deepEqual(store.rows(all, () => false).map(r => [r.id, r.form, r.of, r.label]), [
    ['a.ime', 'service', undefined, undefined], ['a.kb', 'panel', undefined, undefined],
    ['a.nine', 'part', 'layout', undefined], ['a.d68', 'part', 'layout', undefined], ['a.wide', 'part', 'layout', undefined],
    ['a.zh', 'data', 'keyboard', languages], ['a.t9', 'data', 'keyboard', languages],
  ]);
  // 给服务的数据原样带在行里，没写的没有这一项
  assert.deepEqual(store.rows(all, () => false).flatMap(r => ('contributes' in r ? [[r.id, r.contributes]] : [])), [['a.zh', { keyboard: { schema: 'clover' } }], ['a.t9', { keyboard: { schema: 't9' } }]]);
  // 九宫格的布局关了：依赖它的语言不算在用，别的不动
  const noNine = applyPatch(all, { kind: 'on', id: 'a.nine', on: false }, store.all);
  assert.deepEqual([parts(noNine), ids(noNine)], [['a.d68', 'a.wide'], ['a.ime', 'a.kb', 'a.d68', 'a.wide', 'a.zh']]);
  // 全键盘布局停用一个后仍有一个：语言仍在用；两个均停用时不计入
  const oneFull = applyPatch(all, { kind: 'on', id: 'a.d68', on: false }, store.all);
  assert.deepEqual(ids(oneFull), ['a.ime', 'a.kb', 'a.nine', 'a.wide', 'a.zh', 'a.t9']);
  const noFull = applyPatch(oneFull, { kind: 'on', id: 'a.wide', on: false }, store.all);
  assert.deepEqual([parts(noFull), ids(noFull)], [['a.nine'], ['a.ime', 'a.kb', 'a.nine', 'a.t9']]);
  // 语言所贡献数据的服务停用：布局均在，语言同样不计为在用
  const noIme = applyPatch(all, { kind: 'on', id: 'a.ime', on: false }, store.all);
  assert.deepEqual([parts(noIme), ids(noIme)], [['a.nine', 'a.d68', 'a.wide'], ['a.kb', 'a.nine', 'a.d68', 'a.wide']]);
  // 布局的插槽不是单选的：不能「选用」、不能「都不用」
  assert.throws(() => applyPatch(all, { kind: 'use', id: 'a.wide' }, store.all), /该组件可与同类组件同时启用/);
  assert.throws(() => applyPatch(all, { kind: 'none', key: 'slot:layout' }, store.all), /没有这一类组件/);
});

test('面板的计划：各插槽里是在用的、清单 slot 等于插槽名的部件，按组件顺序；无页面代码的部件附带数据及负责绘制的服务名；单选插槽中仅含选用的部件', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  panelComponent(dir, 'a.kb', { slots: { candidates: {}, sidepage: {}, layout: {}, service: {}, wrist: {}, widgets: {}, badge: { single: true } } });
  // 面板自己起名的插槽：提供服务的组件写了 slot 也是它的部件
  component(dir, 'a.gauge', { slot: 'widgets' });
  component(dir, 'a.note', { provides: ['notes'], slot: 'widgets' });
  component(dir, 'a.b1', { slot: 'badge' });
  component(dir, 'a.b2', { slot: 'badge' });
  component(dir, 'a.cand', { slot: 'candidates' });
  component(dir, 'a.quick');
  component(dir, 'a.numpad', { icon: 'n.svg' });
  component(dir, 'a.off');
  component(dir, 'a.text', { slot: 'textfield' });
  component(dir, 'a.d68', { slot: 'layout', provides: ['full-keys'], requires: { keys: {} }, data: 'layout.json', renderer: 'keys', page: undefined });
  fs.writeFileSync(path.join(dir, 'a.d68', 'layout.json'), JSON.stringify({ rows: 5 }));
  component(dir, 'a.keys', { provides: ['keys'] });
  component(dir, 'a.svc', { provides: ['wrist'] });
  for (const id of ['a.cand', 'a.quick', 'a.numpad']) touch(path.join(dir, id, 'page.js'), 1000);
  store.scan([]);
  const s = { ...EMPTY, order: ['a.kb', 'a.numpad', 'a.quick'], off: ['a.off'] };
  const [plan, ...more] = store.panelPlans(s);
  assert.equal(more.length, 0);
  assert.deepEqual(Object.keys(plan?.parts ?? {}), ['candidates', 'sidepage', 'layout', 'service', 'wrist', 'widgets', 'badge']);
  assert.deepEqual(plan?.parts['candidates'], [{ id: 'a.cand', name: 'a.cand', config: {}, url: 'fox://component/a.cand/page.js?t=1000000' }]);
  assert.deepEqual(plan?.parts['sidepage'], [
    { id: 'a.numpad', name: 'a.numpad', icon: 'fox://component/a.numpad/n.svg', config: {}, url: 'fox://component/a.numpad/page.js?t=1000000' },
    { id: 'a.quick', name: 'a.quick', config: {}, url: 'fox://component/a.quick/page.js?t=1000000' },
  ]);
  assert.deepEqual(plan?.parts['layout'], [{ id: 'a.d68', name: 'a.d68', config: {}, data: { rows: 5 }, renderer: 'keys' }]);
  // 绘制数据的服务的页面部分随之加载到该页
  assert.deepEqual(plan?.services.map(c => c.id), ['a.keys']);
  // 输入框写的插槽这块面板没有：不进这块面板；没写 slot 的服务组件不是部件，和它的服务名同名的插槽里没有它
  assert.deepEqual([plan?.parts['service'], plan?.parts['wrist']], [[], []]);
  assert.ok(!JSON.stringify(plan).includes('a.text'));
  assert.deepEqual(plan?.parts['widgets']?.map(c => c.id), ['a.gauge', 'a.note']);
  // 单选的插槽：两个都开着、没有选用记录时是空的；选用一个后仅含该部件，其停用后插槽恢复为空
  const badge = (x: ComponentSettings): string[] | undefined => store.panelPlans(x)[0]?.parts['badge']?.map(c => c.id);
  assert.deepEqual(badge(s), []);
  assert.deepEqual(badge({ ...s, off: ['a.off', 'a.b1'] }), ['a.b2']);
  const used = applyPatch(s, { kind: 'use', id: 'a.b1' }, store.all);
  assert.deepEqual([used.chosen, used.order, badge(used)], [{ 'slot:badge': 'a.b1' }, s.order, ['a.b1']]);
  assert.deepEqual(badge(applyPatch(used, { kind: 'on', id: 'a.b1', on: false }, store.all)), []);
  // 没写 single 的插槽里的部件不能选用
  assert.throws(() => applyPatch(s, { kind: 'use', id: 'a.gauge' }, store.all), /该组件可与同类组件同时启用/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('面板的计划：几块面板写了同一个插槽名时仅属于选用的面板，其他面板的该插槽为空；未选用时均为空', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  panelComponent(dir, 'a.kb1', { slots: { sidepage: {}, candidates: {} } });
  panelComponent(dir, 'a.kb2', { slots: { candidates: {}, sidepage: {}, sidebutton: {} } });
  component(dir, 'a.cand', { slot: 'candidates' });
  component(dir, 'a.side');
  component(dir, 'a.button', { slot: 'sidebutton' });
  store.scan([]);
  const ids = (s: ComponentSettings): Record<string, Record<string, string[]>> => Object.fromEntries(store.panelPlans(s).map(p => (
    [p.id, Object.fromEntries(Object.entries(p.parts).map(([slot, list]) => [slot, list.map(c => c.id)]))]
  )));
  const first = { 'panel:candidates': 'a.kb1', 'panel:sidepage': 'a.kb1' };
  assert.deepEqual(ids({ ...EMPTY, order: ['a.kb1', 'a.kb2'], chosen: first }), {
    'a.kb1': { sidepage: ['a.side'], candidates: ['a.cand'] },
    'a.kb2': { candidates: [], sidepage: [], sidebutton: ['a.button'] },
  });
  // 和组件顺序无关；各插槽分别选用
  assert.deepEqual(ids({ ...EMPTY, order: ['a.kb2', 'a.kb1'], chosen: { 'panel:candidates': 'a.kb1', 'panel:sidepage': 'a.kb2' } }), {
    'a.kb2': { candidates: [], sidepage: ['a.side'], sidebutton: ['a.button'] },
    'a.kb1': { sidepage: [], candidates: ['a.cand'] },
  });
  // 没有选用记录、两块都在用：这两个插槽都空着；只有一块写的插槽照常
  assert.deepEqual(ids({ ...EMPTY, order: ['a.kb1', 'a.kb2'] }), {
    'a.kb1': { sidepage: [], candidates: [] },
    'a.kb2': { candidates: [], sidepage: [], sidebutton: ['a.button'] },
  });
  // 仅一块在用时属于该面板；选用的面板停用时不改用其他面板
  assert.deepEqual(ids({ ...EMPTY, order: ['a.kb1', 'a.kb2'], off: ['a.kb1'] }), { 'a.kb2': { candidates: ['a.cand'], sidepage: ['a.side'], sidebutton: ['a.button'] } });
  assert.deepEqual(ids({ ...EMPTY, order: ['a.kb1', 'a.kb2'], off: ['a.kb1'], chosen: first }), { 'a.kb2': { candidates: [], sidepage: [], sidebutton: ['a.button'] } });
  // 部件只进一块面板：另一块的登记里没有它
  const second = store.panelPlans({ ...EMPTY, order: ['a.kb1', 'a.kb2'], chosen: first })[1];
  assert.ok(second && !JSON.stringify(second).includes('a.side'));
  // 选用：只收写了这个插槽的面板
  assert.deepEqual(applyPatch(EMPTY, { kind: 'choose', service: 'panel:sidepage', id: 'a.kb2' }, store.all).chosen, { 'panel:sidepage': 'a.kb2' });
  assert.throws(() => applyPatch(EMPTY, { kind: 'choose', service: 'panel:sidebutton', id: 'a.kb1' }, store.all), /该组件不提供此服务/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('面板的计划：服务是根组件和部件要用的服务沿提供者的 requires 逐层获取的、有页面入口的提供者；可访问的远程服务是这一页各组件 requires 的合集，可选的也算', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  panelComponent(dir, 'a.kb', { slots: { layout: {}, sidepage: {} } }, { requires: { panels: { optional: true } } });
  panelComponent(dir, 'a.clock');
  panelComponent(dir, 'a.notes', {}, { requires: { notes: {} } });
  component(dir, 'a.d68', { slot: 'layout', provides: ['full-keys'], requires: { keys: {} } });
  component(dir, 'a.side', { requires: { keyboard: {}, usage: { optional: true } } });
  // 有页面入口的服务：按键渲染要 keyboard；输入法(页面部分)自己再要一个只有主进程代码的服务
  component(dir, 'a.keys', { provides: ['keys'], requires: { keyboard: {} } });
  component(dir, 'a.ime', { provides: ['keyboard'], requires: { dict: {}, clock: { optional: true } }, main: 'main.js' });
  component(dir, 'a.dict', { provides: ['dict'], requires: { deep: {} }, main: 'main.js', page: undefined });
  component(dir, 'a.deep', { provides: ['deep'] });
  // 这一页用不到的服务、主窗口组件提供的服务(只有 window 入口)、没选用的同名提供者
  component(dir, 'a.unused', { provides: ['unused'] });
  component(dir, 'a.win', { page: undefined, window: 'window.js', provides: ['notes'] });
  component(dir, 'a.keys2', { provides: ['keys'] });
  for (const id of ['a.keys', 'a.ime', 'a.deep']) touch(path.join(dir, id, 'page.js'), 5);
  store.scan([]);
  const s = { ...EMPTY, order: ['a.kb', 'a.clock', 'a.notes', 'a.deep', 'a.keys', 'a.ime'], chosen: { keys: 'a.keys' } };
  const [kb, clock, notes] = store.panelPlans(s);
  assert.deepEqual(kb?.services, [
    { id: 'a.deep', name: 'a.deep', config: {}, url: 'fox://component/a.deep/page.js?t=5000' },
    { id: 'a.keys', name: 'a.keys', config: {}, url: 'fox://component/a.keys/page.js?t=5000' },
    { id: 'a.ime', name: 'a.ime', config: {}, url: 'fox://component/a.ime/page.js?t=5000' },
  ]);
  // 只算这一页加载的组件写的名字：没有页面入口的提供者(a.dict)要的 deep 不算
  assert.deepEqual([...(kb?.remotes ?? [])].sort(), ['clock', 'dict', 'keyboard', 'keys', 'panels', 'usage']);
  // 不依赖任何服务的面板：无服务，不可访问任何远程服务
  assert.deepEqual([clock?.services, clock?.remotes], [[], []]);
  // 提供者是主窗口组件：没有页面入口，不带进面板页面；服务名仍可访问(写在 requires 里)
  assert.deepEqual([notes?.services, notes?.remotes], [[], ['notes']]);
  // 主窗口要加载的只看 window 入口：有页面入口的服务不算
  assert.deepEqual(store.windowComponents(s).map(c => [c.id, c.url]), [['a.win', 'fox://component/a.win/window.js']]);
  // 提供者停用(连同另一个同名提供者)：要它的部件不算开着，其提供的服务亦不再存在
  const noIme = store.panelPlans({ ...s, off: ['a.ime', 'a.keys2'] })[0];
  assert.deepEqual([noIme?.parts, noIme?.services, noIme?.remotes], [{ layout: [], sidepage: [] }, [], ['panels']]);
  // 选用另一个同名的提供者：加载的是该提供者
  const other = store.panelPlans({ ...s, chosen: { keys: 'a.keys2' } })[0];
  assert.deepEqual(other?.services.map(c => c.id), ['a.deep', 'a.ime', 'a.keys2']);
  // 选用的提供者停用：不改用其他提供者；没有选用记录、在用的不止一个时也没有
  assert.deepEqual(store.panelPlans({ ...s, off: ['a.keys'] })[0]?.services.map(c => c.id), ['a.deep', 'a.ime']);
  assert.deepEqual(store.panelPlans({ ...s, chosen: {} })[0]?.services.map(c => c.id), ['a.deep', 'a.ime']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('面板的计划：部件提供的名字不把它的页面代码作为服务带进页面，也不沿它的 requires 往下取；它只在所属面板的插槽里加载，名字仍在可访问的远程服务里', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  panelComponent(dir, 'a.kb', { slots: { layout: {}, sidepage: {} } });
  panelComponent(dir, 'a.pad', {}, { requires: { nine: {}, keyboard: {} } });
  // 键盘面板的布局部件，提供布局名、要按键渲染；侧栏页要同一块面板里的这个布局名
  component(dir, 'a.nine', { slot: 'layout', provides: ['nine'], requires: { keys: {} } });
  component(dir, 'a.side', { slot: 'sidepage', requires: { nine: {} } });
  component(dir, 'a.keys', { provides: ['keys'] });
  component(dir, 'a.ime', { provides: ['keyboard'] });
  store.scan([]);
  const s = { ...EMPTY, order: ['a.kb', 'a.pad', 'a.nine', 'a.side', 'a.keys', 'a.ime'] };
  const ids = (list: readonly { id: string }[] | undefined): string[] | undefined => list?.map(c => c.id);
  const [kb, pad] = store.panelPlans(s);
  // 别的面板的根组件要这个名字：部件和它要的按键渲染都不进该面板的页面
  assert.deepEqual([pad?.parts, ids(pad?.services), pad?.remotes], [{}, ['a.ime'], ['nine', 'keyboard']]);
  // 部件自己所在的面板：部件只在插槽里，它要的服务照常加载
  assert.deepEqual([ids(kb?.parts['layout']), ids(kb?.parts['sidepage']), ids(kb?.services)], [['a.nine'], ['a.side'], ['a.keys']]);
  // 部件停用：要这个名字的组件不算开着
  assert.deepEqual(ids(store.panelPlans({ ...s, off: ['a.nine'] })), ['a.kb']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('媒体页面的计划：开着的组件里清单写了 media 入口的，按组件顺序，部件、皮肤、服务都算；够得着的远程服务按这些组件算', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.tts', { page: undefined, main: 'main.js', media: 'media.js', provides: ['output'], requires: { cloud: {} } });
  component(dir, 'a.asr', { page: undefined, main: 'main.js', media: 'media.js', provides: ['dictation'], requires: { keyboard: { optional: true } } });
  // 没有 media 入口的不进媒体页面，它的 page 也不算
  component(dir, 'a.chat', { page: undefined, main: 'main.js', provides: ['output'], requires: { osc: {} } });
  component(dir, 'a.cloud', { provides: ['cloud'], requires: { usage: { optional: true } }, main: 'main.js' });
  component(dir, 'a.osc', { page: undefined, provides: ['osc'] });
  component(dir, 'a.side', { media: 'media.js', requires: { panels: { optional: true } } });
  for (const id of ['a.tts', 'a.asr', 'a.chat', 'a.cloud']) fs.writeFileSync(path.join(dir, id, 'main.js'), '');
  for (const id of ['a.tts', 'a.asr', 'a.side']) {
    fs.writeFileSync(path.join(dir, id, 'media.js'), '');
    touch(path.join(dir, id, 'media.js'), 7);
  }
  store.scan([]);
  const s = { ...EMPTY, order: ['a.side', 'a.tts', 'a.asr'] };
  assert.deepEqual(store.mediaPlan(s), {
    kind: 'media',
    components: [
      { id: 'a.side', name: 'a.side', config: {}, url: 'fox://component/a.side/media.js?t=7000' },
      { id: 'a.tts', name: 'a.tts', config: {}, url: 'fox://component/a.tts/media.js?t=7000' },
      { id: 'a.asr', name: 'a.asr', config: {}, url: 'fox://component/a.asr/media.js?t=7000' },
    ],
    remotes: ['panels', 'cloud', 'keyboard'],
  });
  assert.deepEqual(store.mediaPlan({ ...s, off: ['a.side', 'a.tts', 'a.asr'] }), { kind: 'media', components: [], remotes: [] });
  fs.rmSync(root, { recursive: true, force: true });
});

test('带代码和安装：只有面板入口的组件算带代码；panel.page 指的文件要在包里', () => {
  const { root, store } = setup();
  const src = path.join(root, 'src');
  panelComponent(src, 'a.clock');
  const manifest = readManifest(path.join(src, 'a.clock'));
  assert.ok(manifest.ok);
  assert.deepEqual([manifest.manifest.page, manifest.manifest.main, hasCode(manifest.manifest, path.join(src, 'a.clock'))], [undefined, undefined, true]);
  const zip = path.join(root, 'clock.zip');
  execFileSync(TAR, ['-a', '-cf', zip, '-C', path.join(src, 'a.clock'), '.'], { windowsHide: true });
  const ok = store.stage(zip);
  assert.ok(ok.ok && ok.code);
  store.discard();
  fs.rmSync(path.join(src, 'a.clock', 'panel.js'));
  fs.rmSync(zip);
  execFileSync(TAR, ['-a', '-cf', zip, '-C', path.join(src, 'a.clock'), '.'], { windowsHide: true });
  const missing = store.stage(zip);
  assert.ok(!missing.ok && 'error' in missing);
  assert.match(missing.error, /panel\.page 指向的 panel\.js 不在包里/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('带代码和安装：只有媒体页面入口的组件算带代码；media 指的文件要在包里', () => {
  const { root, store } = setup();
  const src = path.join(root, 'src');
  component(src, 'a.voice', { page: undefined, skin: 'skin.css', media: 'media.js' });
  fs.writeFileSync(path.join(src, 'a.voice', 'skin.css'), '');
  const manifest = readManifest(path.join(src, 'a.voice'));
  assert.ok(manifest.ok);
  assert.deepEqual([manifest.manifest.page, manifest.manifest.media, hasCode(manifest.manifest, path.join(src, 'a.voice'))], [undefined, 'media.js', true]);
  const missing = store.stage(zip(path.join(src, 'a.voice'), path.join(root, 'voice.zip')));
  assert.ok(!missing.ok && 'error' in missing);
  assert.match(missing.error, /^media 指向的 media\.js 不在包里$/);
  fs.writeFileSync(path.join(src, 'a.voice', 'media.js'), '');
  const ok = store.stage(zip(path.join(src, 'a.voice'), path.join(root, 'voice2.zip')));
  assert.ok(ok.ok && ok.code);
  store.discard();
  fs.rmSync(root, { recursive: true, force: true });
});

test('只在这次运行加载的组件：一直开着、排在全部组件前面，是同名服务最前的提供者，进组件进程；不出现在组件列表、应用信息和设置的顺序里', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-comp-'));
  const pre = path.join(root, 'pre');
  const dev = path.join(root, 'dev');
  const logs: string[] = [];
  component(dev, 'dev.display', { page: undefined, main: 'page.js', provides: ['panels'] });
  const store = new ComponentStore({
    dir: path.join(root, 'installed'), preinstalled: pre, log: t => logs.push(t),
    extra: [path.join(dev, 'dev.display'), path.join(dev, 'missing')],
  });
  const dir = path.join(root, 'installed');
  component(dir, 'a.vr', { page: undefined, main: 'page.js', provides: ['panels'] });
  component(dir, 'a.side');
  store.scan([]);
  // 无法读取的文件夹仅记录一行日志，不列进不能加载的组件
  assert.deepEqual([store.broken, logs.length], [[], 1]);
  assert.match(logs[0] ?? '', /^missing cannot load: 无法读取 component\.json：/);
  const s: ComponentSettings = { ...EMPTY, order: ['a.vr', 'a.side'] };
  assert.deepEqual(active(store, s).map(c => c.manifest.id), ['dev.display', 'a.vr', 'a.side']);
  assert.deepEqual(providers(store, 'panels', s), ['dev.display', 'a.vr']);
  assert.deepEqual(store.mainComponents(s).map(c => c.id), ['dev.display', 'a.vr']);
  // 在设置中停用后仍保持启用
  assert.deepEqual(providers(store, 'panels', { ...s, off: ['dev.display', 'a.vr'] }), ['dev.display']);
  // 用户看得到的地方都没有它
  assert.deepEqual(store.all.map(c => c.manifest.id).sort(), ['a.side', 'a.vr']);
  assert.deepEqual(store.loaded.map(c => c.manifest.id).sort(), ['a.side', 'a.vr', 'dev.display']);
  assert.deepEqual(store.rows(s, () => false).map(r => r.id), ['a.vr', 'a.side']);
  assert.deepEqual(store.appComponents(s).map(c => c.id), ['a.vr', 'a.side']);
  assert.deepEqual(applyPatch(s, { kind: 'order', ids: ['a.side', 'a.vr'] }, store.all).order, ['a.side', 'a.vr']);
  // 它的文件照常能取到
  assert.equal(store.resolve('dev.display', 'page.js'), path.join(dev, 'dev.display', 'page.js'));
  assert.equal(store.get('dev.display')?.extra, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('画布页面的计划：在用的、有 main 入口的组件给出包里那个入口的地址(带修改时间)、它的设置(不含 secret)和可访问的远程服务；组件关着、没有 main、入口不在包里或不是包内的相对路径时为 null', () => {
  const { root, store } = setup();
  const dir = path.join(root, 'installed');
  component(dir, 'a.snap', {
    page: undefined, main: 'main.js', requires: { cloud: {}, notes: {}, translator: { optional: true }, panels: { optional: true } }, contributes: { notes: {} },
    fields: [{ key: 'note', type: 'text', label: 'n', default: '' }, { key: 'apiKey', type: 'secret', label: 'k' }, pickField('translator')],
  });
  component(dir, 'a.cloud', serviceOf('cloud'));
  component(dir, 'a.notes', serviceOf('notes'));
  component(dir, 'a.mt', serviceOf('translator'));
  // 无 main 入口的组件无法打开画布页面
  component(dir, 'a.side', {});
  fs.mkdirSync(path.join(dir, 'a.snap', 'sheets'));
  for (const f of ['main.js', 'canvas.js', path.join('sheets', 'big.js')]) fs.writeFileSync(path.join(dir, 'a.snap', f), '');
  fs.writeFileSync(path.join(dir, 'a.side', 'canvas.js'), '');
  fs.writeFileSync(path.join(dir, 'outside.js'), '');
  touch(path.join(dir, 'a.snap', 'canvas.js'), 7);
  touch(path.join(dir, 'a.snap', 'sheets', 'big.js'), 9);
  store.scan([]);
  const s: ComponentSettings = { ...EMPTY, config: { 'a.snap': { note: 'hi', apiKey: 'sk-1' } }, chosen: { translator: 'a.mt' } };
  assert.deepEqual(store.canvasPlan('a.snap', 'canvas.js', s), {
    kind: 'canvas', id: 'a.snap',
    component: { id: 'a.snap', name: 'a.snap', config: { note: 'hi', provider: 'a.mt' }, url: 'fox://component/a.snap/canvas.js?t=7000' },
    remotes: ['cloud', 'notes', 'translator', 'panels'],
  });
  // 子文件夹里的入口
  assert.equal(store.canvasPlan('a.snap', 'sheets/big.js', s)?.component.url, 'fox://component/a.snap/sheets/big.js?t=9000');
  // 入口文件变更时地址随之变化
  touch(path.join(dir, 'a.snap', 'canvas.js'), 8);
  assert.equal(store.canvasPlan('a.snap', 'canvas.js', s)?.component.url, 'fox://component/a.snap/canvas.js?t=8000');
  // 包里没有的文件、文件夹、出了包的路径、绝对路径
  for (const entry of ['missing.js', 'sheets', '../outside.js', 'sheets/../../outside.js', path.join(dir, 'a.snap', 'canvas.js'), '/canvas.js', '']) {
    assert.equal(store.canvasPlan('a.snap', entry, s), null, entry);
  }
  // 没有 main 入口的、没装的、关着的、必需的服务没有提供者的
  assert.equal(store.canvasPlan('a.side', 'canvas.js', s), null);
  assert.equal(store.canvasPlan('a.none', 'canvas.js', s), null);
  assert.equal(store.canvasPlan('a.snap', 'canvas.js', { ...s, off: ['a.snap'] }), null);
  assert.equal(store.canvasPlan('a.snap', 'canvas.js', { ...s, off: ['a.cloud'] }), null);
  fs.rmSync(root, { recursive: true, force: true });
});

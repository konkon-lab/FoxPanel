// 组合包：组件目录的扫描、分组的规整、预装、市场。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Market } from '../src/main/components/market.ts';
import { installPreinstalled, readPackage } from '../src/main/components/preinstalled.ts';
import { applyPatch, leadToMembers, packedGroups, packLead, withoutComponents } from '../src/main/components/settings.ts';
import { ComponentStore, TAR } from '../src/main/components/store.ts';
import type { ComponentGroup, ComponentSettings, PackInfo } from '../src/shared/types.ts';
import { packSummary, writePack } from './pack-helpers.ts';

const PACK = '@test/foxpanel-pack-x';
const IDS = ['test.main', 'test.tts', 'test.asr'];

// 临时文件夹：组件项目 dir、预装组件 pre、预装的组合包 packs
function rig(t: TestContext): { root: string; dir: string; pre: string; packs: string; logs: string[]; replaced?: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-packs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'components');
  fs.mkdirSync(dir);
  return { root, dir, pre: path.join(root, 'pre'), packs: path.join(root, 'packs'), logs: [] };
}

const moduleDir = (dir: string, name: string): string => path.join(dir, 'node_modules', ...name.split('/'));

// 写一个单个组件的文件夹 at：清单、入口；pkg 有值时带 package.json
function single(at: string, id: string, version = '1.0.0', pkg?: string): string {
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'component.json'), JSON.stringify({ id, name: id, version, author: 'test', license: 'MIT', provides: [id.split('.')[1]], page: 'page.js' }));
  fs.writeFileSync(path.join(at, 'page.js'), `// ${id} ${version}`);
  if (pkg !== undefined) fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: pkg, version }));
  return at;
}

const store = (r: { dir: string; pre: string; packs: string; logs: string[] }, workspace = false): ComponentStore =>
  new ComponentStore({ dir: r.dir, preinstalled: r.pre, packs: r.packs, workspace, log: text => { r.logs.push(text); } });

const SETTINGS: ComponentSettings = { order: [], off: [], config: {}, chosen: {}, dev: [], devMode: false, groups: [], folded: [], names: {}, market: { registry: 'https://example.com', scripts: false } };

test('扫描：npm 包根目录有 pack.json 时包里的组件都读出来，各在自己的子文件夹里，带包名和组合包的标识', t => {
  const r = rig(t);
  writePack(moduleDir(r.dir, PACK), { members: IDS, main: 'test.main', pkg: PACK, pack: { description: 'D', license: 'MIT' } });
  single(moduleDir(r.dir, 'foxpanel-component-solo'), 'test.solo');
  const s = store(r);
  s.scan([], { [PACK]: '1.0.0', 'foxpanel-component-solo': '1.0.0' });
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.npm, c.pack, c.dir]), [
    ...IDS.map(id => [id, PACK, PACK, path.join(moduleDir(r.dir, PACK), id.split('.')[1] ?? '')]),
    ['test.solo', 'foxpanel-component-solo', undefined, moduleDir(r.dir, 'foxpanel-component-solo')],
  ]);
  assert.deepEqual(s.packs, [{ name: PACK, title: 'Pack', description: 'D', version: '1.0.0', license: 'MIT', main: 'test.main', ids: IDS }]);
  assert.deepEqual(s.broken, []);
  assert.equal(s.resolve('test.tts', 'page.js'), path.join(moduleDir(r.dir, PACK), 'tts', 'page.js'));
  assert.equal(s.resolve('test.tts', '../main/page.js'), null);
  const rows = s.rows({ ...SETTINGS, order: IDS }, () => false);
  assert.deepEqual(rows.map(x => [x.id, x.pack, x.npm]), [...IDS.map(id => [id, PACK, PACK]), ['test.solo', undefined, 'foxpanel-component-solo']]);
  // 没写主组件
  writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  s.scan([], { [PACK]: '1.0.0' });
  assert.deepEqual(s.packs, [{ name: PACK, title: 'Pack', version: '1.0.0', main: null, ids: IDS }]);
});

test('扫描：组合包内任一组件不合格时，整包记为一项加载失败，包内组件均不加载', async t => {
  const cases: [string, (at: string) => void, RegExp][] = [
    ['清单不合格', at => fs.writeFileSync(path.join(at, 'tts', 'component.json'), JSON.stringify({ id: 'test.tts' })), /^tts：/],
    ['版本和包的不一样', at => single(path.join(at, 'tts'), 'test.tts', '1.0.1'), /tts：version 1\.0\.1 与包版本 1\.0\.0 不一致/],
    ['id 重复', at => single(path.join(at, 'tts'), 'test.main'), /id test\.main 和 main 重复/],
    ['缺少清单', at => fs.rmSync(path.join(at, 'asr', 'component.json')), /asr：缺少 component\.json/],
    ['嵌套', at => fs.writeFileSync(path.join(at, 'asr', 'pack.json'), '{}'), /asr：组合包里不能再有组合包/],
    ['pack.json 不合格', at => fs.writeFileSync(path.join(at, 'pack.json'), JSON.stringify({ name: 'P', version: '1.0.0', components: ['main'], extra: 1 })), /pack\.json：未知字段 extra/],
    ['pack.json 无法读取',at => fs.writeFileSync(path.join(at, 'pack.json'), '{'), /无法读取 pack\.json/],
    ['数据文件无法读取',at => fs.writeFileSync(path.join(at, 'tts', 'component.json'), JSON.stringify({
      id: 'test.tts', name: 'T', version: '1.0.0', author: 'test', license: 'MIT', slot: 'sidepage', data: 'data.json', renderer: 'main', requires: ['main'],
    })), /tts：无法读取 data\.json/],
  ];
  for (const [name, breakIt, error] of cases) {
    await t.test(name, t2 => {
      const r = rig(t2);
      const at = writePack(moduleDir(r.dir, PACK), { members: IDS, main: 'test.main', pkg: PACK });
      breakIt(at);
      const s = store(r);
      s.scan([], { [PACK]: '1.0.0' });
      assert.deepEqual([s.all.length, s.packs.length], [0, 0]);
      assert.deepEqual(s.broken.map(b => [b.folder, b.name, b.dev]), [[at, PACK, false]]);
      assert.match(s.broken[0]?.errors.join('；') ?? '', error);
    });
  }
});

test('扫描：从源码运行时读取构建产物中的组合包，不被同 id 的 npm 包覆盖；开发文件夹登记的组合包覆盖同 id 的组合包', t => {
  const r = rig(t);
  writePack(path.join(r.packs, 'x'), { members: IDS, main: 'test.main', pkg: PACK });
  single(path.join(r.pre, 'test.solo'), 'test.solo');
  fs.writeFileSync(path.join(r.pre, 'preinstalled.json'), JSON.stringify(['test.solo', ...IDS]));
  writePack(moduleDir(r.dir, PACK), { version: '0.9.0', members: [...IDS, 'test.mt'], main: 'test.main', pkg: PACK });
  const s = store(r, true);
  s.scan([], { [PACK]: '0.9.0' });
  assert.deepEqual(r.logs, []);
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.manifest.version, c.workspace, c.npm, c.pack]).sort(), [
    ['test.asr', '1.0.0', true, undefined, PACK], ['test.main', '1.0.0', true, undefined, PACK], ['test.mt', '0.9.0', undefined, PACK, PACK],
    ['test.solo', '1.0.0', true, undefined, undefined], ['test.tts', '1.0.0', true, undefined, PACK],
  ]);
  assert.equal(s.get('test.tts')?.dir, path.join(r.packs, 'x', 'tts'));
  // 同一标识读取到两份：信息以后读取的为准，组件合并
  assert.deepEqual(s.packs, [{ name: PACK, title: 'Pack', version: '0.9.0', main: 'test.main', ids: ['test.mt', ...IDS] }]);
  // 安装版不读构建产物
  const packed = store(r);
  packed.scan([], { [PACK]: '0.9.0' });
  assert.deepEqual(packed.all.map(c => [c.manifest.version, c.npm]), [...IDS, 'test.mt'].map(() => ['0.9.0', PACK]));

  // 开发文件夹：组合包根目录展开成几个组件；没有 package.json 时标识是文件夹名
  const dev = writePack(path.join(r.root, 'dev-pack'), { version: '2.0.0', members: ['test.tts', 'test.new'], pkg: null });
  s.scan([dev], { [PACK]: '0.9.0' });
  assert.deepEqual(['test.tts', 'test.new'].map(id => [s.get(id)?.dev, s.get(id)?.pack, s.get(id)?.manifest.version]), [[true, 'dev-pack', '2.0.0'], [true, 'dev-pack', '2.0.0']]);
  assert.deepEqual(s.packs.map(p => [p.name, p.main, p.ids]), [[PACK, 'test.main', ['test.mt', 'test.main', 'test.asr']], ['dev-pack', null, ['test.tts', 'test.new']]]);
  // 不合格的开发文件夹
  fs.rmSync(path.join(dev, 'new', 'component.json'));
  s.scan([dev], {});
  assert.deepEqual(s.broken.map(b => [b.folder, b.name, b.dev]), [[dev, 'dev-pack', true]]);
  assert.equal(s.get('test.new'), undefined);
  assert.equal(s.get('test.tts')?.workspace, true);
});

test('扫描：从源码运行时构建产物里的组合包不合格，记错误日志，同 id 的 npm 包照常加载', t => {
  const r = rig(t);
  const built = writePack(path.join(r.packs, 'x'), { members: IDS, pkg: PACK });
  fs.rmSync(path.join(built, 'tts'), { recursive: true });
  writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  const s = store(r, true);
  s.scan([], { [PACK]: '1.0.0' });
  assert.ok(r.logs.some(text => text.startsWith('x cannot load:')));
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.npm, c.workspace]), IDS.map(id => [id, PACK, undefined]));
});

test('组件目录里的文件夹和 zip 里有 pack.json：报暂不支持以 zip 安装组合包', t => {
  const r = rig(t);
  writePack(path.join(r.dir, 'test.folder'), { members: IDS, pkg: null });
  const s = store(r);
  s.scan([]);
  assert.deepEqual([s.all.length, s.broken.map(b => [b.name, b.errors])], [0, [['test.folder', ['暂不支持以 zip 安装组合包']]]]);
  for (const nested of [false, true]) {
    const src = writePack(path.join(r.root, `zip-${nested}`, 'inner'), { members: IDS, pkg: null });
    const zip = path.join(r.root, `pack-${nested}.zip`);
    execFileSync(TAR, ['-a', '-cf', zip, '-C', nested ? path.dirname(src) : src, '.'], { windowsHide: true });
    assert.deepEqual(s.stage(zip), { ok: false, error: '暂不支持以 zip 安装组合包' });
    assert.equal(s.stagedId, null);
  }
});

test('包里各组件的 id：不校验清单，读不出来的不算；已由文件夹或别的 npm 包提供的 id', t => {
  const r = rig(t);
  const at = writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  fs.writeFileSync(path.join(at, 'tts', 'component.json'), JSON.stringify({ id: 'test.tts' }));
  fs.writeFileSync(path.join(at, 'asr', 'component.json'), '{');
  assert.deepEqual(ComponentStore.idsIn(at), ['test.main', 'test.tts']);
  assert.deepEqual(ComponentStore.idsIn(single(path.join(r.root, 'one'), 'test.one')), ['test.one']);
  assert.deepEqual(ComponentStore.idsIn(path.join(r.root, 'nowhere')), []);
  fs.writeFileSync(path.join(at, 'pack.json'), JSON.stringify({ components: ['../../outside', 'main', 5] }));
  assert.deepEqual(ComponentStore.idsIn(at), ['test.main']);

  writePack(at, { members: IDS, pkg: PACK });
  single(path.join(r.dir, 'test.zip'), 'test.zip');
  single(moduleDir(r.dir, 'foxpanel-component-solo'), 'test.solo');
  const s = store(r);
  s.scan([], { [PACK]: '1.0.0', 'foxpanel-component-solo': '1.0.0' });
  assert.deepEqual(s.taken(['test.zip', 'test.solo', 'test.tts', 'test.none'], 'foxpanel-pack-other'), ['test.zip', 'test.solo', 'test.tts']);
  assert.deepEqual(s.taken(['test.zip', 'test.solo', 'test.tts'], PACK), ['test.zip', 'test.solo']);
  // 仅统计 npm 组合包提供的 id
  assert.deepEqual(s.packed(['test.zip', 'test.solo', 'test.tts', 'test.none'], 'foxpanel-component-new'), ['test.tts']);
  assert.deepEqual(s.packed(['test.tts'], PACK), []);
  // 开发文件夹中的同 id 组件不计入
  s.scan([single(path.join(r.root, 'dev'), 'test.dev'), writePack(path.join(r.root, 'dev-pack'), { members: ['test.devtts'], pkg: null })], {});
  assert.deepEqual(s.taken(['test.dev'], PACK), []);
  assert.deepEqual(s.packed(['test.devtts'], PACK), []);
});

test('装 zip：组件 id 属于已安装的 npm 组合包时不安装，删除暂存文件；选定后才安装组合包的，确认时不安装；开发文件夹中的组合包不计入', t => {
  const r = rig(t);
  const zip = (id: string): string => {
    const out = path.join(r.root, `${id}.zip`);
    execFileSync(TAR, ['-a', '-cf', out, '-C', single(path.join(r.root, 'src', id), id), '.'], { windowsHide: true });
    return out;
  };
  const refused = `test.tts 属于已安装的组合包 ${PACK}，不能以 zip 安装；需先卸载该组合包`;
  const staging = path.join(r.dir, '.staging');
  const s = store(r);
  s.scan([]);
  // 选定时组合包尚未安装
  assert.equal(s.stage(zip('test.tts')).ok, true);
  writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  s.scan([], { [PACK]: '1.0.0' });
  assert.throws(() => s.install(), { message: refused });
  assert.deepEqual([s.stagedId, fs.existsSync(staging), fs.existsSync(path.join(r.dir, 'test.tts'))], [null, false, false]);
  assert.deepEqual(s.stage(zip('test.tts')), { ok: false, error: refused });
  assert.deepEqual([s.stagedId, fs.existsSync(staging)], [null, false]);
  // 其他 id 正常安装
  assert.equal(s.stage(zip('test.free')).ok, true);
  assert.equal(s.install().id, 'test.free');
  // 开发文件夹登记的组合包：同 id 的 zip 能装
  s.scan([writePack(path.join(r.root, 'dev-pack'), { members: IDS, pkg: null })], {});
  assert.equal(s.stage(zip('test.tts')).ok, true);
  assert.equal(s.install().id, 'test.tts');
});

const pack = (ids: string[], main: string | null = null): PackInfo => ({ name: 'p', title: 'P', version: '1.0.0', main, ids });
const group = (id: string, ids: string[]): ComponentGroup => ({ id, name: id, ids });

test('分组规整：组合包内其余组件紧随领头组件之后、按包内顺序排列；领头组件不在分组中时其余组件也不在分组中', () => {
  const p = pack(['p.a', 'p.main', 'p.b'], 'p.main');
  assert.equal(packLead(p), 'p.main');
  assert.equal(packLead(pack(['p.a', 'p.b'])), 'p.a');
  assert.equal(packLead(pack([])), undefined);
  // 分散在两个分组中：合并到领头组件所在的分组
  assert.deepEqual(packedGroups([group('service', ['x.1', 'p.main', 'x.2']), group('output', ['p.b', 'x.3', 'p.a'])], [p]),
    [group('service', ['x.1', 'p.main', 'p.a', 'p.b', 'x.2']), group('output', ['x.3'])]);
  // 子组件单独移至其他分组、移至包外位置或移出分组：均回到领头组件之后
  const tidy = [group('service', ['x.1', 'p.main', 'p.a', 'p.b', 'x.2']), group('output', ['x.3'])];
  for (const moved of [
    [group('service', ['x.1', 'p.main', 'p.b', 'x.2']), group('output', ['p.a', 'x.3'])],
    [group('service', ['p.a', 'x.1', 'p.main', 'p.b', 'x.2']), group('output', ['x.3'])],
    [group('service', ['x.1', 'p.main', 'p.b', 'p.a', 'x.2']), group('output', ['x.3'])],
    [group('service', ['x.1', 'p.main', 'p.a', 'x.2']), group('output', ['x.3'])],
  ]) assert.deepEqual(packedGroups(moved, [p]), tidy);
  // 整体移至其他分组：保持不变；已规整的返回原对象
  const whole = [group('service', ['x.1', 'x.2']), group('output', ['x.3', 'p.main', 'p.a', 'p.b'])];
  assert.equal(packedGroups(whole, [p]), whole);
  assert.equal(packedGroups(tidy, [p]), tidy);
  // 仅移动领头组件：其余组件随之移动
  assert.deepEqual(packedGroups([group('service', ['x.1', 'p.a', 'p.b']), group('output', ['p.main', 'x.3'])], [p]),
    [group('service', ['x.1']), group('output', ['p.main', 'p.a', 'p.b', 'x.3'])]);
  // 领头的不在任何分组里
  assert.deepEqual(packedGroups([group('service', ['x.1', 'p.a']), group('output', ['p.b'])], [p]), [group('service', ['x.1']), group('output', [])]);
  // 没有主组件：第一个领头；没有组合包、只有一个组件的包不动
  assert.deepEqual(packedGroups([group('g', ['p.b', 'x.1', 'p.a'])], [pack(['p.a', 'p.b'])]), [group('g', ['x.1', 'p.a', 'p.b'])]);
  const plain = [group('g', ['x.1', 'p.a'])];
  assert.equal(packedGroups(plain, []), plain);
  assert.equal(packedGroups(plain, [pack(['p.a'])]), plain);
});

test('领头组件移至包内其余组件所在的分组：插入其中最靠前者之前；其余组件分属多个分组、均不在分组中或领头组件已在该分组时不变', () => {
  const p = pack(['p.main', 'p.a', 'p.b', 'p.c'], 'p.main');
  const moved = leadToMembers([group('service', ['x.1', 'p.main', 'x.2']), group('output', ['x.3', 'p.b', 'x.4', 'p.a', 'p.c'])], [p]);
  assert.deepEqual(moved, [group('service', ['x.1', 'x.2']), group('output', ['x.3', 'p.main', 'p.b', 'x.4', 'p.a', 'p.c'])]);
  assert.deepEqual(packedGroups(moved, [p]), [group('service', ['x.1', 'x.2']), group('output', ['x.3', 'p.main', 'p.a', 'p.b', 'p.c', 'x.4'])]);
  // 领头的不在任何分组里；只有一部分成员在分组里
  assert.deepEqual(leadToMembers([group('service', ['x.1']), group('output', ['p.b', 'x.3'])], [p]), [group('service', ['x.1']), group('output', ['p.main', 'p.b', 'x.3'])]);
  // 不变的几种情况：返回原对象
  for (const kept of [
    [group('service', ['p.main', 'p.a']), group('output', ['p.b', 'p.c'])],
    [group('service', ['p.main']), group('output', ['p.a']), group('extra', ['p.b'])],
    [group('service', ['x.1', 'p.main']), group('output', ['x.3'])],
    [group('service', ['x.1']), group('output', ['x.3'])],
    [group('output', ['p.a', 'x.3', 'p.main', 'p.b'])],
  ]) assert.equal(leadToMembers(kept, [p]), kept);
  // 没有主组件：第一个领头；没给包、包里只有一个组件时不动
  assert.deepEqual(leadToMembers([group('g', ['p.a']), group('h', ['p.b'])], [pack(['p.a', 'p.b'])]), [group('g', []), group('h', ['p.a', 'p.b'])]);
  const plain = [group('g', ['p.a']), group('h', ['p.b'])];
  assert.equal(leadToMembers(plain, []), plain);
  assert.equal(leadToMembers(plain, [pack(['p.a']), pack([])]), plain);
  // 多个组合包分别处理
  const q: PackInfo = { ...pack(['q.main', 'q.a'], 'q.main'), name: 'q' };
  assert.deepEqual(leadToMembers([group('service', ['p.main', 'q.main']), group('output', ['q.a', 'p.a'])], [p, q]),
    [group('service', []), group('output', ['q.main', 'q.a', 'p.main', 'p.a'])]);
});

test('分组的改动按装着的组合包规整；开关、设置、选用记录和顺序不动', () => {
  const p = pack(['p.main', 'p.a'], 'p.main');
  const s: ComponentSettings = {
    ...SETTINGS, order: ['p.a', 'x.1', 'p.main'], off: ['p.a'], config: { 'p.a': { n: 1 } }, chosen: { tts: 'p.a' },
    groups: [group('g', ['p.main', 'p.a']), group('h', ['x.1'])],
  };
  const next = applyPatch(s, { kind: 'groups', groups: [group('g', ['p.main']), group('h', ['x.1', 'p.a'])] }, [], [p]);
  assert.deepEqual(next, s);
  const moved = applyPatch(s, { kind: 'groups', groups: [group('g', []), group('h', ['p.main', 'p.a', 'x.1'])] }, [], [p]);
  assert.deepEqual(moved, { ...s, groups: [group('g', []), group('h', ['p.main', 'p.a', 'x.1'])] });
  // 未提供组合包时按收到的内容保存
  assert.deepEqual(applyPatch(s, { kind: 'groups', groups: [group('h', ['p.a'])] }, []).groups, [group('h', ['p.a'])]);
});

test('卸载若干组件后的设置：一并删除其设置、顺序、开关及选用记录，保留分组和显示名', () => {
  const s: ComponentSettings = {
    ...SETTINGS, order: ['p.a', 'x.1', 'p.b'], off: ['p.b', 'x.1'], config: { 'p.a': { n: 1 }, 'x.1': { n: 2 } },
    chosen: { tts: 'p.a', asr: 'p.b', mt: 'x.1' }, groups: [group('g', ['p.a', 'p.b'])], names: { 'p.a': 'A' },
  };
  assert.deepEqual(withoutComponents(s, ['p.a', 'p.b']), { ...s, order: ['x.1'], off: ['x.1'], config: { 'x.1': { n: 2 } }, chosen: { mt: 'x.1' } });
  assert.deepEqual(withoutComponents(s, []), s);
});

// 预装：执行一次安装，返回新安装的 id；取代了别的包的组合包记在 r.replaced
function preinstall(r: { dir: string; pre: string; packs: string; logs: string[]; replaced?: string[] }, ids: string[], replaces: Record<string, string[]> = {}): string[] {
  const result = installPreinstalled({ bundled: r.pre, packs: r.packs, ids, replaces, dir: r.dir, log: (text, level = 'info', source = '') => { r.logs.push(`${level} ${source} ${text}`); } });
  r.replaced = result.replaced;
  return result.added;
}
const json = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
const deps = (dir: string): unknown => json(path.join(dir, 'package.json'))['dependencies'];
const record = (dir: string): unknown => json(path.join(dir, 'preinstalled-versions.json'));

test('预装的组合包：整个文件夹安装为一个包并记录一项，返回其中全部组件(按默认顺序)；升级版本时更新，用户已卸载的不重新安装', t => {
  const r = rig(t);
  writePack(path.join(r.packs, 'x'), { members: IDS, main: 'test.main', pkg: PACK });
  single(path.join(r.pre, 'test.solo'), 'test.solo', '1.0.0', 'foxpanel-component-solo');
  for (const id of IDS) fs.mkdirSync(path.join(r.dir, id));
  const order = ['test.asr', 'test.solo', 'test.main'];
  assert.deepEqual(preinstall(r, order), ['test.asr', 'test.solo', 'test.main', 'test.tts']);
  assert.deepEqual(r.replaced, []);
  assert.deepEqual(deps(r.dir), { [PACK]: '1.0.0', 'foxpanel-component-solo': '1.0.0' });
  assert.deepEqual(record(r.dir), { [PACK]: '1.0.0', 'foxpanel-component-solo': '1.0.0' });
  assert.deepEqual(r.logs, ['info x installed 1.0.0', 'info test.solo installed 1.0.0']);
  assert.equal(readPackage(moduleDir(r.dir, PACK))?.version, '1.0.0');
  // 组件目录中同 id 的文件夹均已删除
  assert.deepEqual(IDS.filter(id => fs.existsSync(path.join(r.dir, id))), []);
  const s = store(r);
  s.scan([], deps(r.dir) as Record<string, string>);
  assert.deepEqual(s.packs.map(p => [p.name, p.main, p.ids]), [[PACK, 'test.main', IDS]]);
  assert.deepEqual(preinstall(r, order), []);
  // 程序自带的版本升级并新增一个组件：执行更新，仅新增的组件计为新安装(按清单决定是否默认停用)
  writePack(path.join(r.packs, 'x'), { version: '1.1.0', members: [...IDS, 'test.mt'], main: 'test.main', pkg: PACK });
  assert.deepEqual(preinstall(r, order), ['test.mt']);
  assert.deepEqual([readPackage(moduleDir(r.dir, PACK))?.version, ComponentStore.idsIn(moduleDir(r.dir, PACK))], ['1.1.0', [...IDS, 'test.mt']]);
  assert.equal(r.logs.at(-1), 'info x updated to 1.1.0');
  // 用户已卸载：不重新安装
  fs.rmSync(moduleDir(r.dir, PACK), { recursive: true });
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: { 'foxpanel-component-solo': '1.0.0' } }));
  writePack(path.join(r.packs, 'x'), { version: '1.2.0', members: IDS, pkg: PACK });
  assert.deepEqual(preinstall(r, order), []);
  assert.equal(fs.existsSync(moduleDir(r.dir, PACK)), false);
});

test('预装的组合包：不合格、包名不是组合包的、两处版本不一样的整包跳过并记错误日志；单个组件用了组合包的包名也跳过', t => {
  const r = rig(t);
  const bad = writePack(path.join(r.packs, 'bad'), { members: ['test.a', 'test.b'], pkg: 'foxpanel-pack-bad' });
  fs.rmSync(path.join(bad, 'b', 'component.json'));
  writePack(path.join(r.packs, 'name'), { members: ['test.c'], pkg: 'foxpanel-component-name' });
  writePack(path.join(r.packs, 'nopkg'), { members: ['test.d'], pkg: null });
  fs.writeFileSync(path.join(writePack(path.join(r.packs, 'version'), { members: ['test.e'], pkg: 'foxpanel-pack-version' }), 'package.json'), JSON.stringify({ name: 'foxpanel-pack-version', version: '1.0.1' }));
  writePack(path.join(r.packs, 'ok'), { members: ['test.f'], pkg: 'foxpanel-pack-ok' });
  fs.mkdirSync(path.join(r.packs, 'not-a-pack'));
  single(path.join(r.pre, 'test.g'), 'test.g', '1.0.0', 'foxpanel-pack-g');
  assert.deepEqual(preinstall(r, ['test.a', 'test.b', 'test.g']), ['test.f']);
  assert.deepEqual(deps(r.dir), { 'foxpanel-pack-ok': '1.0.0' });
  assert.deepEqual(r.logs.filter(l => l.startsWith('error')).map(l => l.split(' ')[1]), ['bad', 'name', 'nopkg', 'version', 'test.a', 'test.b', 'test.g']);
  assert.equal(fs.existsSync(path.join(r.dir, 'node_modules', 'foxpanel-pack-bad')), false);
});

test('预装的组合包取代提供同 id 的旧包：旧包从依赖清单、node_modules 和记录中移除，其他包不变', t => {
  const r = rig(t);
  const old = (id: string): string => `@test/foxpanel-component-${id.split('.')[1]}`;
  // 上一个版本的程序装的三个单组件包，和一个市场装的无关的包；用户此前已卸载 test.asr 的包(记录中有、依赖清单中无)
  for (const id of ['test.main', 'test.tts', 'test.other']) single(moduleDir(r.dir, old(id)), id, '1.0.0', old(id));
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: Object.fromEntries(['test.main', 'test.tts', 'test.other'].map(id => [old(id), '1.0.0'])) }));
  fs.writeFileSync(path.join(r.dir, 'preinstalled-versions.json'), JSON.stringify(Object.fromEntries(IDS.map(id => [old(id), '1.0.0']))));
  writePack(path.join(r.packs, 'x'), { version: '2.0.0', members: IDS, main: 'test.main', pkg: PACK });
  assert.deepEqual(preinstall(r, IDS), IDS);
  assert.deepEqual(r.replaced, [PACK]);
  assert.deepEqual(deps(r.dir), { [old('test.other')]: '1.0.0', [PACK]: '2.0.0' });
  assert.deepEqual(record(r.dir), { [old('test.asr')]: '1.0.0', [PACK]: '2.0.0' });
  // 再装一次：没有要取代的包
  assert.deepEqual([preinstall(r, IDS), r.replaced], [[], []]);
  assert.deepEqual(['test.main', 'test.tts', 'test.other'].map(id => fs.existsSync(moduleDir(r.dir, old(id)))), [false, false, true]);
  assert.deepEqual(r.logs, [`info x ${old('test.main')} replaced by ${PACK}`, `info x ${old('test.tts')} replaced by ${PACK}`, 'info x installed 2.0.0']);
  const s = store(r);
  s.scan([], deps(r.dir) as Record<string, string>);
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.npm, c.manifest.version]).sort(), [
    ['test.asr', PACK, '2.0.0'], ['test.main', PACK, '2.0.0'], ['test.other', old('test.other'), '1.0.0'], ['test.tts', PACK, '2.0.0'],
  ]);
  assert.deepEqual(s.broken, []);
});

// 上一个版本的程序装的单组件包：installed 里的在 node_modules 和依赖清单里，recorded 里的在记录里；外加一个市场装的无关的包
function oldPackages(r: { dir: string }, installed: readonly string[], recorded: readonly string[]): (id: string) => string {
  const old = (id: string): string => `@test/foxpanel-component-${id.split('.')[1]}`;
  for (const id of [...installed, 'test.other']) single(moduleDir(r.dir, old(id)), id, '1.0.0', old(id));
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: Object.fromEntries([...installed, 'test.other'].map(id => [old(id), '1.0.0'])) }));
  fs.writeFileSync(path.join(r.dir, 'preinstalled-versions.json'), JSON.stringify(Object.fromEntries(recorded.map(id => [old(id), '1.0.0']))));
  return old;
}

test('预装的组合包所取代的旧包均已被用户卸载：不安装，仅记录版本并删除旧包记录；此后程序自带版本升级时同样不安装', t => {
  const r = rig(t);
  const old = oldPackages(r, [], IDS);
  const replaces = { [PACK]: IDS.map(old) };
  // 保留用户此后以 zip 安装的同 id 组件
  single(path.join(r.dir, 'test.tts'), 'test.tts');
  writePack(path.join(r.packs, 'x'), { version: '2.0.0', members: IDS, main: 'test.main', pkg: PACK });
  assert.deepEqual([preinstall(r, IDS, replaces), r.replaced], [[], []]);
  assert.deepEqual(deps(r.dir), { [old('test.other')]: '1.0.0' });
  assert.deepEqual(record(r.dir), { [PACK]: '2.0.0' });
  assert.deepEqual([fs.existsSync(moduleDir(r.dir, PACK)), fs.existsSync(path.join(r.dir, 'test.tts')), r.logs], [false, true, []]);
  writePack(path.join(r.packs, 'x'), { version: '2.1.0', members: IDS, main: 'test.main', pkg: PACK });
  assert.deepEqual(preinstall(r, IDS, replaces), []);
  assert.deepEqual([deps(r.dir), record(r.dir)], [{ [old('test.other')]: '1.0.0' }, { [PACK]: '2.1.0' }]);
  assert.equal(fs.existsSync(moduleDir(r.dir, PACK)), false);
});

test('预装的组合包所取代的旧包仅部分卸载：正常安装整包，删除全部旧包记录', t => {
  const r = rig(t);
  const old = oldPackages(r, ['test.main'], IDS);
  writePack(path.join(r.packs, 'x'), { version: '2.0.0', members: IDS, main: 'test.main', pkg: PACK });
  assert.deepEqual(preinstall(r, IDS, { [PACK]: IDS.map(old) }), IDS);
  assert.deepEqual(deps(r.dir), { [old('test.other')]: '1.0.0', [PACK]: '2.0.0' });
  assert.deepEqual(record(r.dir), { [PACK]: '2.0.0' });
  assert.deepEqual([fs.existsSync(moduleDir(r.dir, old('test.main'))), readPackage(moduleDir(r.dir, PACK))?.version], [false, '2.0.0']);
});

test('预装的组合包所取代的旧包未全部记录(未安装过旧包或仅记录部分)：正常安装', async t => {
  for (const recorded of [[], ['test.main']]) {
    await t.test(`已记录 ${recorded.length} 个`, t2 => {
      const r = rig(t2);
      const old = oldPackages(r, [], recorded);
      writePack(path.join(r.packs, 'x'), { version: '2.0.0', members: IDS, main: 'test.main', pkg: PACK });
      assert.deepEqual(preinstall(r, IDS, { [PACK]: IDS.map(old) }), IDS);
      assert.deepEqual([deps(r.dir), record(r.dir)], [{ [old('test.other')]: '1.0.0', [PACK]: '2.0.0' }, { [PACK]: '2.0.0' }]);
    });
  }
});

// 仓库的响应：路径 → JSON
function answer(t: TestContext, answers: Record<string, unknown>): void {
  t.mock.method(globalThis, 'fetch', async (input: string) => new Response(JSON.stringify(answers[decodeURIComponent(new URL(input).pathname)] ?? {})));
}

test('市场：组合包的包名也列出来，带包里各组件的摘要；component 是主组件的，没有主组件时是第一个', async t => {
  answer(t, {
    '/-/v1/search': { objects: [
      { package: { name: 'foxpanel-pack-a', version: '1.0.0' }, downloads: { monthly: 9 } },
      { package: { name: '@test/foxpanel-pack-b', version: '1.0.0' }, downloads: { monthly: 5 } },
      { package: { name: 'foxpanel-pack-single', version: '1.0.0' } },
      { package: { name: 'foxpanel-pack-bad', version: '1.0.0' } },
      { package: { name: 'foxpanel-component-packed', version: '1.0.0' } },
      { package: { name: 'foxpanel-component-c', version: '1.0.0' }, downloads: { monthly: 1 } },
    ] },
    '/foxpanel-pack-a/1.0.0': { foxpanel: packSummary(['a.x', 'a.main'], 'a.main') },
    '/@test/foxpanel-pack-b/1.0.0': { foxpanel: packSummary(['b.x', 'b.y']) },
    '/foxpanel-pack-single/1.0.0': { foxpanel: { id: 's.x', form: 'skin', name: 'S' } },
    '/foxpanel-pack-bad/1.0.0': { foxpanel: packSummary(['c.x', 'c.x']) },
    '/foxpanel-component-packed/1.0.0': { foxpanel: packSummary(['d.x']) },
    '/foxpanel-component-c/1.0.0': { foxpanel: { id: 'c.c', form: 'skin', name: 'C' } },
  });
  const items = await new Market(() => 'https://example.com', '0.1.5').search();
  assert.deepEqual(items.map(i => [i.name, i.component.id, i.pack?.main, i.pack?.components.map(c => c.id)]), [
    ['foxpanel-pack-a', 'a.main', 'a.main', ['a.x', 'a.main']],
    ['@test/foxpanel-pack-b', 'b.x', null, ['b.x', 'b.y']],
    ['foxpanel-component-c', 'c.c', undefined, undefined],
  ]);
  assert.deepEqual(items[0]?.pack?.name, 'Pack');
});

test('市场：组合包的详情带包的内容；摘要里有一个组件不合格时不能装', async t => {
  const time = { '1.0.0': new Date(Date.now() - 3 * 86_400_000).toISOString() };
  const doc = (name: string, foxpanel: unknown): object => ({ name, 'dist-tags': { latest: '1.0.0' }, time, versions: { '1.0.0': { version: '1.0.0', license: 'MIT', foxpanel } } });
  answer(t, {
    '/foxpanel-pack-a': doc('foxpanel-pack-a', packSummary(['a.x', 'a.main'], 'a.main')),
    '/foxpanel-pack-bad': doc('foxpanel-pack-bad', { pack: { name: 'P' }, components: [{ id: 'c.x', form: 'service', name: 'X' }, { id: 'bad id' }] }),
  });
  const market = new Market(() => 'https://example.com', '0.1.5');
  const a = await market.info('foxpanel-pack-a');
  assert.deepEqual([a.component?.id, a.compatible, a.pack?.main, a.pack?.components.map(c => c.id)], ['a.main', true, 'a.main', ['a.x', 'a.main']]);
  const bad = await market.info('foxpanel-pack-bad');
  assert.deepEqual([bad.component, bad.compatible, bad.pack], [null, false, undefined]);
  await assert.rejects(market.info('left-pad'), /不是组件包/);
});

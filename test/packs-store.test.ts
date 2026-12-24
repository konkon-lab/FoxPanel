// 组合包：组件目录的扫描、分组的规整、预装、市场。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemClock } from '../src/main/clock.ts';
import { Market } from '../src/main/components/market.ts';
import { installPreinstalled } from '../src/main/components/preinstalled.ts';
import { ComponentProject } from '../src/main/components/project.ts';
import { packedGroups, withoutComponents } from '../src/main/components/settings.ts';
import { packageIds, readPackage, type InstallSource } from '../src/main/components/package.ts';
import { ComponentStore } from '../src/main/components/store.ts';
import { ZipComponents } from '../src/main/components/zip.ts';
import type { Log } from '../src/main/logs.ts';
import { systemProgram } from '../src/main/paths.ts';
import type { ComponentGroup, ComponentSettings, GroupItem, MarketContent, PackInfo } from '../src/shared/public/components.ts';
import { folderOf, packSummary, writePack } from './pack-helpers.ts';
import { APP, peers, SDK } from './sdk-fixture.ts';
import { EMPTY, errorsOf, rowsOf } from './store-views.ts';

const PACK = '@test/foxpanel-pack-x';
const NPM: InstallSource = { kind: 'npm', name: PACK };   // npm 包 PACK 里的组件的来源
const BUILT: InstallSource = { kind: 'built' };
const IDS = ['test.main', 'test.tts', 'test.asr'];

// 临时文件夹：组件项目 dir、预装组件 pre、预装的组合包 packs
function rig(t: TestContext): { root: string; dir: string; pre: string; packs: string; logs: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-packs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'components');
  fs.mkdirSync(dir);
  return { root, dir, pre: path.join(root, 'pre'), packs: path.join(root, 'packs'), logs: [] };
}

const moduleDir = (dir: string, name: string): string => path.join(dir, 'node_modules', ...name.split('/'));

// 组件项目 dir；读写时不应写日志
const projectAt = (dir: string): ComponentProject => new ComponentProject(dir, text => assert.fail(text));

// 写组合包里一个组件的文件夹 at：清单、入口；extra 是清单里另加的字段
function member(at: string, id: string, version = '1.0.0', extra: Record<string, unknown> = {}): string {
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'component.json'), JSON.stringify({ id, name: id, version, author: 'test', license: 'MIT', provides: { [folderOf(id)]: {} }, page: 'page.js', ...extra }));
  fs.writeFileSync(path.join(at, 'page.js'), `// ${id} ${version}`);
  return at;
}

// 写一个单个组件的包文件夹 at；pkg 有值时带 package.json
function single(at: string, id: string, version = '1.0.0', pkg?: string): string {
  member(at, id, version, { sdk: SDK });
  if (pkg !== undefined) fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: pkg, version }));
  return at;
}

const store = (r: { dir: string; pre: string; packs: string; logs: string[] }, workspace = false): ComponentStore =>
  new ComponentStore({ version: APP, project: projectAt(r.dir), preinstalled: r.pre, packs: r.packs, workspace, extra: [], log: text => { r.logs.push(text); } });

test('扫描：npm 包根目录有 pack.json 时包里的组件都读出来，各在自己的子文件夹里，带包名和组合包的标识', t => {
  const r = rig(t);
  writePack(moduleDir(r.dir, PACK), { members: IDS, main: 'test.main', pkg: PACK, pack: { description: 'D', license: 'MIT' } });
  single(moduleDir(r.dir, 'foxpanel-component-solo'), 'test.solo');
  const s = store(r);
  s.scan([], { [PACK]: '1.0.0', 'foxpanel-component-solo': '1.0.0' });
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.source, c.pack, c.dir]), [
    ...IDS.map(id => [id, NPM, PACK, path.join(moduleDir(r.dir, PACK), id.split('.')[1] ?? '')]),
    ['test.solo', { kind: 'npm', name: 'foxpanel-component-solo' }, undefined, moduleDir(r.dir, 'foxpanel-component-solo')],
  ]);
  assert.deepEqual(s.packs, [{ name: PACK, title: 'Pack', description: 'D', version: '1.0.0', license: 'MIT', main: 'test.main', ids: IDS, lead: 'test.main' }]);
  assert.deepEqual(s.unusable, []);
  assert.equal(s.resolve('test.tts', 'page.js'), path.join(moduleDir(r.dir, PACK), 'tts', 'page.js'));
  assert.equal(s.resolve('test.tts', '../main/page.js'), null);
  const rows = rowsOf(s, { ...EMPTY, groups: IDS }, () => false);
  assert.deepEqual(rows.map(x => [x.id, x.pack, x.npm]), [...IDS.map(id => [id, PACK, PACK]), ['test.solo', undefined, 'foxpanel-component-solo']]);
  // 没写主组件
  writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  s.scan([], { [PACK]: '1.0.0' });
  assert.deepEqual(s.packs, [{ name: PACK, title: 'Pack', version: '1.0.0', main: null, ids: IDS, lead: 'test.main' }]);
});

test('扫描：组合包内任一组件不合格时，整包记为一项不能使用，包内组件均不加载', async t => {
  const cases: [string, (at: string) => void, RegExp][] = [
    ['清单不合格', at => fs.writeFileSync(path.join(at, 'tts', 'component.json'), JSON.stringify({ id: 'test.tts' })), /^tts：/],
    ['版本和包的不一样', at => member(path.join(at, 'tts'), 'test.tts', '1.0.1'), /^tts：version 1\.0\.1 与包版本 1\.0\.0 不一致$/],
    ['id 重复', at => member(path.join(at, 'tts'), 'test.main'), /^tts：id test\.main 和 main 重复$/],
    ['组件写了 sdk', at => member(path.join(at, 'tts'), 'test.tts', '1.0.0', { sdk: SDK }), /^tts：sdk 应写在 pack\.json 中$/],
    ['缺少清单', at => fs.rmSync(path.join(at, 'asr', 'component.json')), /asr：缺少 component\.json/],
    ['嵌套', at => fs.writeFileSync(path.join(at, 'asr', 'pack.json'), '{}'), /asr：组合包里不能再有组合包/],
    ['pack.json 不合格', at => fs.writeFileSync(path.join(at, 'pack.json'), JSON.stringify({ name: 'P', version: '1.0.0', sdk: SDK, components: ['main'], extra: 1 })), /pack\.json：未知字段 extra/],
    ['pack.json 无法读取',at => fs.writeFileSync(path.join(at, 'pack.json'), '{'), /无法读取 pack\.json/],
    ['数据文件无法读取',at => fs.writeFileSync(path.join(at, 'tts', 'component.json'), JSON.stringify({
      id: 'test.tts', name: 'T', version: '1.0.0', author: 'test', license: 'MIT', slot: 'sidepage', data: 'data.json', renderer: 'main', requires: { main: {} },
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
      assert.deepEqual(s.unusable.map(u => [u.folder, u.source, u.reason.kind]), [[at, NPM, 'invalid']]);
      assert.match(errorsOf(s), error);
    });
  }
});

test('扫描：不能使用的组合包带清单里的名称、版本和全部成员的 id；pack.json 无法读取时用包名', t => {
  const r = rig(t);
  const at = writePack(moduleDir(r.dir, PACK), { version: '1.2.0', members: IDS, main: 'test.main', pkg: PACK, pack: { name: { 'zh-Hans': '甲', en: 'A' } } });
  fs.writeFileSync(path.join(at, 'tts', 'component.json'), JSON.stringify({ id: 'test.tts' }));
  const s = store(r);
  s.scan([], { [PACK]: '1.2.0' });
  assert.deepEqual(s.unusable.map(u => [u.name, u.version, u.ids]), [[{ 'zh-Hans': '甲', en: 'A' }, '1.2.0', IDS]]);
  fs.writeFileSync(path.join(at, 'pack.json'), '{');
  s.scan([], { [PACK]: '1.2.0' });
  assert.deepEqual(s.unusable.map(u => [u.name, u.version, u.ids]), [[PACK, null, []]]);
});

test('扫描：从源码运行时，组件全部由构建产物提供的 npm 包不能使用时不列出、不记录；还有其他组件的列出', t => {
  const r = rig(t);
  writePack(path.join(r.packs, 'x'), { members: IDS, pkg: PACK });
  const old = writePack(moduleDir(r.dir, PACK), { version: '0.9.0', members: IDS, pkg: PACK, pack: { extra: 1 } });
  const s = store(r, true);
  s.scan([], { [PACK]: '0.9.0' });
  assert.deepEqual([s.unusable, r.logs, s.all.map(c => c.source)], [[], [], IDS.map(() => BUILT)]);
  writePack(moduleDir(r.dir, PACK), { version: '0.9.0', members: [...IDS, 'test.mt'], pkg: PACK, pack: { extra: 1 } });
  s.scan([], { [PACK]: '0.9.0' });
  assert.deepEqual([s.unusable.map(u => u.folder), r.logs.length], [[old], 1]);
  // 安装版不读构建产物，列出
  const packed = store(r);
  packed.scan([], { [PACK]: '0.9.0' });
  assert.deepEqual(packed.unusable.map(u => u.folder), [old]);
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
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.manifest.version, c.source, c.pack]).sort(), [
    ['test.asr', '1.0.0', BUILT, PACK], ['test.main', '1.0.0', BUILT, PACK], ['test.mt', '0.9.0', NPM, PACK],
    ['test.solo', '1.0.0', BUILT, undefined], ['test.tts', '1.0.0', BUILT, PACK],
  ]);
  assert.equal(s.get('test.tts')?.dir, path.join(r.packs, 'x', 'tts'));
  // 同一标识读取到两份：信息取构建产物的，与使用中的组件一致；只在 npm 包里的组件并入
  assert.deepEqual(s.packs, [{ name: PACK, title: 'Pack', version: '1.0.0', main: 'test.main', ids: [...IDS, 'test.mt'], lead: 'test.main' }]);
  // 安装版不读构建产物
  const packed = store(r);
  packed.scan([], { [PACK]: '0.9.0' });
  assert.deepEqual(packed.all.map(c => [c.manifest.version, c.source]), [...IDS, 'test.mt'].map(() => ['0.9.0', NPM]));

  // 开发文件夹：组合包根目录展开成几个组件；没有 package.json 时标识是文件夹名
  const dev = writePack(path.join(r.root, 'dev-pack'), { version: '2.0.0', members: ['test.tts', 'test.new'], pkg: null });
  s.scan([dev], { [PACK]: '0.9.0' });
  for (const id of ['test.tts', 'test.new']) {
    const c = s.get(id);
    assert.deepEqual([c?.source, c?.pack, c?.manifest.version, c?.dir], [{ kind: 'dev', root: dev }, 'dev-pack', '2.0.0', path.join(dev, id.split('.')[1] ?? '')]);
  }
  assert.deepEqual(s.packs.map(p => [p.name, p.main, p.ids, p.lead]), [[PACK, 'test.main', ['test.main', 'test.asr', 'test.mt'], 'test.main'], ['dev-pack', null, ['test.tts', 'test.new'], 'test.tts']]);
  // 不合格的开发文件夹
  fs.rmSync(path.join(dev, 'new', 'component.json'));
  s.scan([dev], {});
  assert.deepEqual(s.unusable.map(u => [u.folder, u.source]), [[dev, { kind: 'dev', root: dev }]]);
  assert.equal(s.get('test.new'), undefined);
  assert.deepEqual(s.get('test.tts')?.source, BUILT);
});

test('扫描：从源码运行时构建产物里的组合包不合格，记错误日志，同 id 的 npm 包照常加载', t => {
  const r = rig(t);
  const built = writePack(path.join(r.packs, 'x'), { members: IDS, pkg: PACK });
  fs.rmSync(path.join(built, 'tts'), { recursive: true });
  writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  const s = store(r, true);
  s.scan([], { [PACK]: '1.0.0' });
  assert.ok(r.logs.some(text => text.startsWith('x cannot be used:')));
  assert.deepEqual(s.unusable, []);
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.source]), IDS.map(id => [id, NPM]));
});

test('组件目录里的文件夹和 zip 里有 pack.json：报暂不支持以 zip 安装组合包', t => {
  const r = rig(t);
  writePack(path.join(r.dir, 'test.folder'), { members: IDS, pkg: null });
  const s = store(r);
  s.scan([], {});
  const zips = new ZipComponents(r.dir, s, APP, text => { r.logs.push(text); });
  const reason = { kind: 'invalid', errors: ['暂不支持以 zip 安装组合包'] };
  assert.deepEqual([s.all.length, s.unusable.map(u => [path.basename(u.folder), u.reason])], [0, [['test.folder', reason]]]);
  for (const nested of [false, true]) {
    const src = writePack(path.join(r.root, `zip-${nested}`, 'inner'), { members: IDS, pkg: null });
    const zip = path.join(r.root, `pack-${nested}.zip`);
    execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', nested ? path.dirname(src) : src, '.'], { windowsHide: true });
    assert.deepEqual(zips.stage(zip), { ok: false, unusable: { name: 'Pack', version: '1.0.0', ids: IDS, reason } });
    assert.deepEqual([zips.stagedId, fs.existsSync(path.join(r.dir, '.staging'))], [null, false]);
  }
});

test('包里各组件的 id：不校验清单，读不出来的不算', t => {
  const r = rig(t);
  const at = writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  fs.writeFileSync(path.join(at, 'tts', 'component.json'), JSON.stringify({ id: 'test.tts' }));
  fs.writeFileSync(path.join(at, 'asr', 'component.json'), '{');
  assert.deepEqual(packageIds(at), ['test.main', 'test.tts']);
  assert.deepEqual(packageIds(single(path.join(r.root, 'one'), 'test.one')), ['test.one']);
  assert.deepEqual(packageIds(path.join(r.root, 'nowhere')), []);
  fs.writeFileSync(path.join(at, 'pack.json'), JSON.stringify({ components: ['../../outside', 'main', 5] }));
  assert.deepEqual(packageIds(at), ['test.main']);
});

test('和已安装的组件重复：组合包看文件夹和其他 npm 包，组件包只看其他 npm 组合包；同一个包换版本、开发文件夹和构建产物不算，被它们覆盖的仍算', t => {
  const r = rig(t);
  const solo = 'foxpanel-component-solo';
  writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  single(path.join(r.dir, 'test.zip'), 'test.zip');
  single(moduleDir(r.dir, solo), 'test.solo');
  const npm = { [PACK]: '1.0.0', [solo]: '1.0.0' };
  const all = ['test.zip', 'test.solo', 'test.tts', 'test.none'];
  const s = store(r);
  s.scan([], npm);
  assert.deepEqual(s.duplicates('foxpanel-pack-other', all), ['test.zip', 'test.solo', 'test.tts']);
  assert.deepEqual(s.duplicates(PACK, all), ['test.zip', 'test.solo']);
  assert.deepEqual(s.duplicates('foxpanel-component-new', all), ['test.tts']);
  assert.deepEqual(s.duplicates(solo, ['test.solo']), []);

  const dev = [single(path.join(r.root, 'dev'), 'test.dev'), writePack(path.join(r.root, 'dev-pack'), { members: ['test.devtts'], pkg: null })];
  writePack(path.join(r.packs, 'built'), { members: ['test.built'], pkg: 'foxpanel-pack-built' });
  const w = store(r, true);
  w.scan(dev, npm);
  assert.deepEqual(['test.dev', 'test.devtts', 'test.built'].map(id => w.has(id)), [true, true, true]);
  for (const name of ['foxpanel-pack-other', 'foxpanel-component-new']) assert.deepEqual(w.duplicates(name, ['test.dev', 'test.devtts', 'test.built']), [], name);
  // 开发文件夹覆盖了 npm 组合包里的 test.tts，在用的是开发文件夹里的一份
  w.scan([single(path.join(r.root, 'dev-tts'), 'test.tts')], npm);
  assert.equal(w.get('test.tts')?.source.kind, 'dev');
  for (const name of ['foxpanel-pack-other', 'foxpanel-component-new']) assert.deepEqual(w.duplicates(name, ['test.tts']), ['test.tts'], name);
});

test('装 zip：组件 id 属于已安装的 npm 组合包时不安装，删除暂存文件；选定后才安装组合包的，确认时不安装；开发文件夹中的组合包不计入', t => {
  const r = rig(t);
  const zip = (id: string): string => {
    const out = path.join(r.root, `${id}.zip`);
    execFileSync(systemProgram('tar.exe'), ['-a', '-cf', out, '-C', single(path.join(r.root, 'src', id), id), '.'], { windowsHide: true });
    return out;
  };
  const refused = `test.tts 属于已安装的组合包 ${PACK}，不能以 zip 安装；需先卸载该组合包`;
  const staging = path.join(r.dir, '.staging');
  const s = store(r);
  s.scan([], {});
  const zips = new ZipComponents(r.dir, s, APP, text => { r.logs.push(text); });
  // 选定时组合包尚未安装
  assert.equal(zips.stage(zip('test.tts')).ok, true);
  writePack(moduleDir(r.dir, PACK), { members: IDS, pkg: PACK });
  s.scan([], { [PACK]: '1.0.0' });
  assert.throws(() => zips.install(), { message: refused });
  assert.deepEqual([zips.stagedId, fs.existsSync(staging), fs.existsSync(path.join(r.dir, 'test.tts'))], [null, false, false]);
  assert.deepEqual(zips.stage(zip('test.tts')), { ok: false, error: refused });
  assert.deepEqual([zips.stagedId, fs.existsSync(staging)], [null, false]);
  // 其他 id 正常安装
  assert.equal(zips.stage(zip('test.free')).ok, true);
  assert.equal(zips.install().id, 'test.free');
  // 开发文件夹登记的组合包：同 id 的 zip 能装
  s.scan([writePack(path.join(r.root, 'dev-pack'), { members: IDS, pkg: null })], {});
  assert.equal(zips.stage(zip('test.tts')).ok, true);
  assert.equal(zips.install().id, 'test.tts');
});

const pack = (ids: [string, ...string[]], main: string | null = null): PackInfo => ({ name: 'p', title: 'P', version: '1.0.0', main, ids, lead: main ?? ids[0] });
const group = (id: string, items: GroupItem[]): ComponentGroup => ({ id, name: id, items });

test('分组规整：组合包内其余组件紧随领头组件之后、按包内顺序排列；领头组件不在分组中时其余组件也不在分组中', () => {
  const p = pack(['p.a', 'p.main', 'p.b'], 'p.main');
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
  // 领头的不在树里
  assert.deepEqual(packedGroups([group('service', ['x.1', 'p.a']), group('output', ['p.b'])], [p]), [group('service', ['x.1']), group('output', [])]);
  // 各层都规整：领头的在顶层、在里面一层的分组里时，别处的成员都跟过去
  assert.deepEqual(packedGroups(['p.b', group('service', ['x.1', group('voice', ['p.main', 'x.2']), 'p.a'])], [p]),
    [group('service', ['x.1', group('voice', ['p.main', 'p.a', 'p.b', 'x.2'])])]);
  assert.deepEqual(packedGroups(['x.1', 'p.main', group('service', ['p.b', group('voice', ['p.a'])])], [p]),
    ['x.1', 'p.main', 'p.a', 'p.b', group('service', [group('voice', [])])]);
  // 没有主组件：第一个领头；没有组合包、只有一个组件的包不动
  assert.deepEqual(packedGroups([group('g', ['p.b', 'x.1', 'p.a'])], [pack(['p.a', 'p.b'])]), [group('g', ['x.1', 'p.a', 'p.b'])]);
  const plain = [group('g', ['x.1', 'p.a'])];
  assert.equal(packedGroups(plain, []), plain);
  assert.equal(packedGroups(plain, [pack(['p.a'])]), plain);
});

test('卸载若干组件后的设置：一并删除其设置、开关及选用记录，保留分组和显示名', () => {
  const s: ComponentSettings = {
    ...EMPTY, off: ['p.b', 'x.1'], config: { 'p.a': { n: 1 }, 'x.1': { n: 2 } },
    chosen: { tts: 'p.a', asr: 'p.b', mt: 'x.1' }, groups: [group('g', ['p.a', 'p.b'])], names: { 'p.a': 'A' },
  };
  assert.deepEqual(withoutComponents(s, ['p.a', 'p.b']), { ...s, off: ['x.1'], config: { 'x.1': { n: 2 } }, chosen: { mt: 'x.1' } });
  assert.deepEqual(withoutComponents(s, []), s);
});

// 预装：执行一次安装，返回新安装的 id
const preinstall = (r: { dir: string; pre: string; packs: string; logs: string[] }, ids: string[]): string[] => {
  const log: Log = (text, level = 'info', source = '') => { r.logs.push(`${level} ${source} ${text}`); };
  return installPreinstalled({ version: APP, bundled: r.pre, packs: r.packs, ids, project: new ComponentProject(r.dir, log), log });
};
const json = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
const deps = (dir: string): unknown => json(path.join(dir, 'package.json'))['dependencies'];
const record = (dir: string): unknown => json(path.join(dir, 'preinstalled-versions.json'));

test('预装的组合包：整个文件夹安装为一个包并记录一项，返回其中新安装的组件(按默认顺序)；升级版本时更新，用户已卸载的不重新安装', t => {
  const r = rig(t);
  writePack(path.join(r.packs, 'x'), { members: IDS, main: 'test.main', pkg: PACK });
  single(path.join(r.pre, 'test.solo'), 'test.solo', '1.0.0', 'foxpanel-component-solo');
  // test.main 已由组件目录里的文件夹提供
  fs.mkdirSync(path.join(r.dir, 'test.main'));
  const order = ['test.asr', 'test.solo', 'test.main'];
  assert.deepEqual(preinstall(r, order), ['test.asr', 'test.solo', 'test.tts']);
  assert.deepEqual(deps(r.dir), { [PACK]: '1.0.0', 'foxpanel-component-solo': '1.0.0' });
  assert.deepEqual(record(r.dir), { [PACK]: '1.0.0', 'foxpanel-component-solo': '1.0.0' });
  assert.deepEqual(r.logs, ['info x installed 1.0.0', `info test.main component folder replaced by ${PACK}`, 'info test.solo installed 1.0.0']);
  assert.equal(readPackage(moduleDir(r.dir, PACK))?.version, '1.0.0');
  // 组件目录中同 id 的文件夹已删除
  assert.equal(fs.existsSync(path.join(r.dir, 'test.main')), false);
  const s = store(r);
  s.scan([], deps(r.dir) as Record<string, string>);
  assert.deepEqual(s.packs.map(p => [p.name, p.main, p.ids]), [[PACK, 'test.main', IDS]]);
  assert.deepEqual(preinstall(r, order), []);
  // 程序自带的版本升级并新增一个组件：执行更新，仅新增的组件计为新安装(按清单决定是否默认停用)
  writePack(path.join(r.packs, 'x'), { version: '1.1.0', members: [...IDS, 'test.mt'], main: 'test.main', pkg: PACK });
  assert.deepEqual(preinstall(r, order), ['test.mt']);
  assert.deepEqual([readPackage(moduleDir(r.dir, PACK))?.version, packageIds(moduleDir(r.dir, PACK))], ['1.1.0', [...IDS, 'test.mt']]);
  assert.equal(r.logs.at(-1), 'info x updated to 1.1.0');
  // 用户已卸载：不重新安装
  fs.rmSync(moduleDir(r.dir, PACK), { recursive: true });
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: { 'foxpanel-component-solo': '1.0.0' } }));
  writePack(path.join(r.packs, 'x'), { version: '1.2.0', members: IDS, pkg: PACK });
  assert.deepEqual(preinstall(r, order), []);
  assert.equal(fs.existsSync(moduleDir(r.dir, PACK)), false);
});

test('预装的组合包：装着的一份不能使用时，不论版本高低整包替换为随附的一份；已卸载的整包不装回，以 zip 安装的成员不能使用时亦然', t => {
  const r = rig(t);
  writePack(path.join(r.packs, 'x'), { members: IDS, main: 'test.main', pkg: PACK });
  preinstall(r, IDS);
  const at = writePack(moduleDir(r.dir, PACK), { version: '3.0.0', members: IDS, pkg: PACK, pack: { unknown: 1 } });
  r.logs.length = 0;
  assert.deepEqual(preinstall(r, IDS), []);
  assert.deepEqual([readPackage(at)?.version, deps(r.dir), record(r.dir)], ['1.0.0', { [PACK]: '1.0.0' }, { [PACK]: '1.0.0' }]);
  assert.deepEqual(r.logs, ['info x updated to 1.0.0 (the installed copy cannot be used: pack.json：未知字段 unknown)']);
  // pack.json 损坏、无法读出各组件的 id：同样不计为新安装
  fs.writeFileSync(path.join(at, 'pack.json'), '{');
  assert.deepEqual(preinstall(r, IDS), []);
  assert.deepEqual(packageIds(at), IDS);

  fs.rmSync(at, { recursive: true });
  projectAt(r.dir).write({});
  fs.mkdirSync(path.join(r.dir, 'test.tts'));
  assert.deepEqual(preinstall(r, IDS), []);
  assert.deepEqual([fs.existsSync(at), deps(r.dir), fs.existsSync(path.join(r.dir, 'test.tts'))], [false, {}, true]);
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

test('预装的组合包取代提供同 id 的旧包：旧包从依赖清单、node_modules 和记录中移除，其他包不变；旧包里的组件不计为新安装，用户卸载过的计入', t => {
  const r = rig(t);
  const old = (id: string): string => `@test/foxpanel-component-${id.split('.')[1]}`;
  // 上一个版本的程序装的三个单组件包，和一个市场装的无关的包；用户此前已卸载 test.asr 的包(记录中有、依赖清单中无)
  for (const id of ['test.main', 'test.tts', 'test.other']) single(moduleDir(r.dir, old(id)), id, '1.0.0', old(id));
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: Object.fromEntries(['test.main', 'test.tts', 'test.other'].map(id => [old(id), '1.0.0'])) }));
  fs.writeFileSync(path.join(r.dir, 'preinstalled-versions.json'), JSON.stringify(Object.fromEntries(IDS.map(id => [old(id), '1.0.0']))));
  writePack(path.join(r.packs, 'x'), { version: '2.0.0', members: IDS, main: 'test.main', pkg: PACK });
  assert.deepEqual(preinstall(r, IDS), ['test.asr']);
  assert.deepEqual(deps(r.dir), { [old('test.other')]: '1.0.0', [PACK]: '2.0.0' });
  assert.deepEqual(record(r.dir), { [old('test.asr')]: '1.0.0', [PACK]: '2.0.0' });
  // 再装一次：没有要取代的包
  assert.deepEqual(preinstall(r, IDS), []);
  assert.deepEqual(['test.main', 'test.tts', 'test.other'].map(id => fs.existsSync(moduleDir(r.dir, old(id)))), [false, false, true]);
  assert.deepEqual(r.logs, [`info x ${old('test.main')} replaced by ${PACK}`, `info x ${old('test.tts')} replaced by ${PACK}`, 'info x installed 2.0.0']);
  const s = store(r);
  s.scan([], deps(r.dir) as Record<string, string>);
  assert.deepEqual(s.all.map(c => [c.manifest.id, c.source, c.manifest.version]).sort(), [
    ['test.asr', NPM, '2.0.0'], ['test.main', NPM, '2.0.0'], ['test.other', { kind: 'npm', name: old('test.other') }, '1.0.0'], ['test.tts', NPM, '2.0.0'],
  ]);
  assert.deepEqual(s.unusable, []);
});

test('预装的组合包换不上时，提供同 id 的旧包保留；旧包的文件夹无法删除时已不在依赖清单里，只记警告', t => {
  const r = rig(t);
  const old = '@test/foxpanel-component-main';
  single(moduleDir(r.dir, old), 'test.main', '1.0.0', old);
  projectAt(r.dir).write({ [old]: '1.0.0' });
  writePack(path.join(r.packs, 'x'), { version: '2.0.0', members: IDS, main: 'test.main', pkg: PACK });
  const copy = t.mock.method(fs, 'cpSync', () => { throw new Error('ENOSPC'); });
  assert.deepEqual(preinstall(r, IDS), []);
  copy.mock.restore();
  assert.deepEqual([deps(r.dir), record(r.dir), fs.existsSync(moduleDir(r.dir, old))], [{ [old]: '1.0.0' }, {}, true]);
  assert.deepEqual(r.logs, [`error x cannot install ${PACK}: ENOSPC`]);

  r.logs.length = 0;
  const remove = fs.rmSync.bind(fs);
  const busy = t.mock.method(fs, 'rmSync', (dir: string, options: fs.RmOptions) => {
    if (dir === moduleDir(r.dir, old)) throw new Error('EBUSY');
    remove(dir, options);
  });
  assert.deepEqual(preinstall(r, IDS), ['test.tts', 'test.asr']);
  busy.mock.restore();
  assert.deepEqual([deps(r.dir), record(r.dir)], [{ [PACK]: '2.0.0' }, { [PACK]: '2.0.0' }]);
  assert.deepEqual(r.logs, [`info x ${old} replaced by ${PACK}`, 'info x installed 2.0.0', `warn  cannot remove ${old}: EBUSY`]);
});

// 仓库的响应：路径 → JSON
function answer(t: TestContext, answers: Record<string, unknown>): void {
  t.mock.method(globalThis, 'fetch', async (input: string) => new Response(JSON.stringify(answers[decodeURIComponent(new URL(input).pathname)] ?? {})));
}

// 组合包的内容：包名、主组件的 id、各组件的 id；是单个组件时为它的 id，没有合格的内容时为 null
function contentIds(content: MarketContent | null): unknown {
  if (!content) return null;
  return content.kind === 'pack' ? [content.pack.name, content.pack.main, content.pack.components.map(c => c.id)] : content.component.id;
}

test('市场：组合包也列出来，内容是包的名字、主组件和各组件，没有主组件时为 null；包名与摘要的种类不一致的不列', async t => {
  answer(t, {
    '/-/v1/search': { objects: [
      { package: { name: 'foxpanel-pack-a', version: '1.0.0' }, downloads: { monthly: 9 } },
      { package: { name: '@test/foxpanel-pack-b', version: '1.0.0' }, downloads: { monthly: 5 } },
      { package: { name: 'foxpanel-pack-single', version: '1.0.0' } },
      { package: { name: 'foxpanel-pack-bad', version: '1.0.0' } },
      { package: { name: 'foxpanel-component-packed', version: '1.0.0' } },
      { package: { name: 'foxpanel-component-c', version: '1.0.0' }, downloads: { monthly: 1 } },
    ] },
    '/foxpanel-pack-a/1.0.0': { ...peers(), foxpanel: packSummary(['a.x', 'a.main'], 'a.main') },
    '/@test/foxpanel-pack-b/1.0.0': { ...peers(), foxpanel: packSummary(['b.x', 'b.y']) },
    '/foxpanel-pack-single/1.0.0': { ...peers(), foxpanel: { id: 's.x', form: 'skin', name: 'S' } },
    '/foxpanel-pack-bad/1.0.0': { ...peers(), foxpanel: packSummary(['c.x', 'c.x']) },
    '/foxpanel-component-packed/1.0.0': { ...peers(), foxpanel: packSummary(['d.x']) },
    '/foxpanel-component-c/1.0.0': { ...peers(), foxpanel: { id: 'c.c', form: 'skin', name: 'C' } },
  });
  const items = await new Market(() => 'https://example.com', APP, systemClock.now).search(false);
  assert.deepEqual(items.map(i => [i.name, contentIds(i.content)]), [
    ['foxpanel-pack-a', ['Pack', 'a.main', ['a.x', 'a.main']]],
    ['@test/foxpanel-pack-b', ['Pack', null, ['b.x', 'b.y']]],
    ['foxpanel-component-c', 'c.c'],
  ]);
});

test('市场：组合包的详情带包的内容；摘要里有一个组件不合格时不能装', async t => {
  const time = { '1.0.0': new Date(Date.now() - 3 * 86_400_000).toISOString() };
  const doc = (name: string, foxpanel: unknown): object => ({ name, 'dist-tags': { latest: '1.0.0' }, time, versions: { '1.0.0': { version: '1.0.0', license: 'MIT', ...peers(), foxpanel } } });
  answer(t, {
    '/foxpanel-pack-a': doc('foxpanel-pack-a', packSummary(['a.x', 'a.main'], 'a.main')),
    '/foxpanel-pack-bad': doc('foxpanel-pack-bad', { pack: { name: 'P' }, components: [{ id: 'c.x', form: 'service', name: 'X' }, { id: 'bad id' }] }),
  });
  const market = new Market(() => 'https://example.com', APP, systemClock.now);
  const a = await market.info('foxpanel-pack-a');
  assert.deepEqual([a.blocked, contentIds(a.content)], [null, ['Pack', 'a.main', ['a.x', 'a.main']]]);
  const bad = await market.info('foxpanel-pack-bad');
  assert.deepEqual([bad.blocked, bad.content], [{ kind: 'unusable', reason: { kind: 'invalid', errors: ['package.json 没有合格的 foxpanel 字段'] } }, null]);
  await assert.rejects(market.info('left-pad'), /不是组件包/);
});

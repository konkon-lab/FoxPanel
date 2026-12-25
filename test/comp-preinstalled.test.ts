// 预装组件装进组件项目(src/main/components/preinstalled.ts)，和从源码运行时直接读构建产物。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPackage } from '../src/main/components/package.ts';
import { installPreinstalled, preinstalledPackages } from '../src/main/components/preinstalled.ts';
import { ComponentProject } from '../src/main/components/project.ts';
import type { Log } from '../src/main/logs.ts';
import { APP, SDK } from './sdk-fixture.ts';
import { NO_PACKS, storeOf } from './store-views.ts';

const pkgName = (id: string): string => `@test/foxpanel-component-${id.split('.')[1] ?? id}`;

// 组件项目 dir；读写时不应写日志
const projectAt = (dir: string): ComponentProject => new ComponentProject(dir, text => assert.fail(text));

// 随程序附带的一个预装组件：<bundled>/<id>/ 里有清单、入口和 npm 包的 package.json；sdk 是适用的程序版本范围
function bundle(dir: string, id: string, version = '1.0.0', pkg: Record<string, unknown> = {}, sdk = SDK): void {
  const at = path.join(dir, id);
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'component.json'), JSON.stringify({ id, slot: 'sidepage', name: id, version, author: 'test', license: 'MIT', sdk, page: 'page.js' }));
  fs.writeFileSync(path.join(at, 'page.js'), `// ${id} ${version}`);
  fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: pkgName(id), version, ...pkg }));
}

// 组件项目里已安装的 npm 包；已有的替换
function npmBundle(dir: string, id: string, version: string): string {
  const scope = path.join(dir, 'node_modules', '@test');
  bundle(scope, id, version);
  const target = path.join(dir, 'node_modules', ...pkgName(id).split('/'));
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(path.join(scope, id), target);
  return target;
}

// 使一个组件文件夹不能使用：清单多一个不认识的字段
function spoil(dir: string): void {
  const file = path.join(dir, 'component.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')) as object, unknown: 1 }));
}

interface Rig {
  root: string;
  pre: string;          // 程序带的预装组件
  dir: string;          // 组件项目
  logs: string[];
  install(ids: string[], app?: string): string[];   // 以程序版本 app(默认 APP)启动时的安装
  deps(): Record<string, string>;                 // 组件项目 package.json 的 dependencies
  record(): Record<string, string>;               // preinstalled-versions.json
  installed(id: string): string | undefined;      // node_modules 里这个包的版本
}

function rig(): Rig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-defaults-'));
  const pre = path.join(root, 'pre');
  const dir = path.join(root, 'components');
  const logs: string[] = [];
  const log: Log = (text, level = 'info', source = '') => { logs.push(`${level} ${source} ${text}`); };
  const json = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Record<string, unknown>;
  return {
    root, pre, dir, logs,
    install: (ids, app = APP) => installPreinstalled({ version: app, bundled: pre, packs: NO_PACKS, ids, project: new ComponentProject(dir, log), log }),
    deps: () => json('package.json')['dependencies'] as Record<string, string>,
    record: () => json('preinstalled-versions.json') as Record<string, string>,
    installed: id => readPackage(path.join(dir, 'node_modules', ...pkgName(id).split('/')))?.version,
  };
}

test('预装组件：首次装进 node_modules/<包名>/，依赖清单写精确版本，按默认顺序返回新安装的组件；再次执行时不做任何改动', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.b');
  bundle(r.pre, 'yanuo.a', '2.1.0');
  assert.deepEqual(r.install(['yanuo.b', 'yanuo.a']), ['yanuo.b', 'yanuo.a']);
  assert.deepEqual(r.deps(), { '@test/foxpanel-component-a': '2.1.0', '@test/foxpanel-component-b': '1.0.0' });
  assert.deepEqual(r.record(), { '@test/foxpanel-component-b': '1.0.0', '@test/foxpanel-component-a': '2.1.0' });
  const quiet: Log = text => assert.fail(text);
  assert.deepEqual(preinstalledPackages(projectAt(r.dir), quiet), ['@test/foxpanel-component-b', '@test/foxpanel-component-a']);
  assert.deepEqual(preinstalledPackages(projectAt(path.join(r.root, 'nowhere')), quiet), []);
  assert.equal(r.installed('yanuo.a'), '2.1.0');
  assert.ok(fs.existsSync(path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-b', 'page.js')));
  assert.deepEqual(r.logs, ['info yanuo.b installed 1.0.0', 'info yanuo.a installed 2.1.0']);
  // 用户在包里放的文件还在：没有重新复制
  const mark = path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-b', 'mark');
  fs.writeFileSync(mark, '');
  assert.deepEqual(r.install(['yanuo.b', 'yanuo.a']), []);
  assert.ok(fs.existsSync(mark));
  // 组件目录扫出来的是带包名的 npm 包
  const store = storeOf({ version: APP, project: projectAt(r.dir), preinstalled: r.pre });
  store.scan([], r.deps());
  assert.deepEqual(['yanuo.a', 'yanuo.b'].map(id => store.get(id)?.source), [{ kind: 'npm', name: '@test/foxpanel-component-a' }, { kind: 'npm', name: '@test/foxpanel-component-b' }]);
  assert.equal(store.all.length, 2);
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('预装组件：程序带的版本比上次装的新时更新；用户已改用更高版本的保持不变；改用旧版本的，在随附版本未变时同样保持不变', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.a');
  r.install(['yanuo.a']);
  // 用户改用旧版本且随附版本未变：保持不变
  npmBundle(r.dir, 'yanuo.a', '0.9.0');
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.equal(r.installed('yanuo.a'), '0.9.0');
  // 随附版本升级：执行更新，不计为新安装
  bundle(r.pre, 'yanuo.a', '1.1.0');
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.equal(r.installed('yanuo.a'), '1.1.0');
  assert.deepEqual([r.deps(), r.record()], [{ '@test/foxpanel-component-a': '1.1.0' }, { '@test/foxpanel-component-a': '1.1.0' }]);
  assert.equal(r.logs.at(-1), 'info yanuo.a updated to 1.1.0');
  // yarn 的安装记录只在更换了文件夹时删除：其中写的是更换之前的版本
  const links = path.join(r.dir, 'node_modules', '.yarn-state.yml');
  fs.writeFileSync(links, '');
  r.install(['yanuo.a']);
  assert.equal(fs.existsSync(links), true);
  bundle(r.pre, 'yanuo.a', '1.2.0');
  r.install(['yanuo.a']);
  assert.deepEqual([r.installed('yanuo.a'), fs.existsSync(links)], ['1.2.0', false]);
  // 用户换成了更新的版本：程序带的版本再升、但不比它新，保持不变；记录的版本同步更新
  npmBundle(r.dir, 'yanuo.a', '3.0.0');
  bundle(r.pre, 'yanuo.a', '2.0.0');
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.equal(r.installed('yanuo.a'), '3.0.0');
  assert.deepEqual(r.record(), { '@test/foxpanel-component-a': '2.0.0' });
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('预装组件：用户已卸载的不再重新安装，随附版本升级时亦然；新列入的预装组件正常安装', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.a');
  bundle(r.pre, 'yanuo.b');
  r.install(['yanuo.a', 'yanuo.b']);
  // 卸载 a：依赖清单与文件夹中均已不存在
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: { '@test/foxpanel-component-b': '1.0.0' } }));
  fs.rmSync(path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-a'), { recursive: true });
  assert.deepEqual(r.install(['yanuo.a', 'yanuo.b']), []);
  bundle(r.pre, 'yanuo.a', '1.2.0');
  bundle(r.pre, 'yanuo.c');
  assert.deepEqual(r.install(['yanuo.a', 'yanuo.b', 'yanuo.c']), ['yanuo.c']);
  assert.equal(r.installed('yanuo.a'), undefined);
  assert.deepEqual(r.deps(), { '@test/foxpanel-component-b': '1.0.0', '@test/foxpanel-component-c': '1.0.0' });
  assert.equal(r.record()['@test/foxpanel-component-a'], '1.2.0');
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('预装组件：装着的一份不能使用时，不论版本高低均替换为随附的一份，不计为新安装；用户已卸载的不装回，能使用的保持不变', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const ids = ['yanuo.newer', 'yanuo.same', 'yanuo.gone', 'yanuo.fine'];
  for (const id of ids) bundle(r.pre, id);
  r.install(ids);
  // 用户将两个包换成更高的版本，其中一个不能使用；一个装着的副本损坏；卸载一个
  spoil(npmBundle(r.dir, 'yanuo.newer', '2.0.0'));
  npmBundle(r.dir, 'yanuo.fine', '2.0.0');
  spoil(path.join(r.dir, 'node_modules', pkgName('yanuo.same')));
  fs.rmSync(path.join(r.dir, 'node_modules', pkgName('yanuo.gone')), { recursive: true });
  const { [pkgName('yanuo.gone')]: _gone, ...left } = r.deps();
  projectAt(r.dir).write({ ...left, [pkgName('yanuo.newer')]: '2.0.0', [pkgName('yanuo.fine')]: '2.0.0' });
  r.logs.length = 0;
  assert.deepEqual(r.install(ids), []);
  assert.deepEqual(ids.map(id => r.installed(id)), ['1.0.0', '1.0.0', undefined, '2.0.0']);
  assert.deepEqual(r.deps(), { [pkgName('yanuo.fine')]: '2.0.0', [pkgName('yanuo.newer')]: '1.0.0', [pkgName('yanuo.same')]: '1.0.0' });
  assert.deepEqual(r.logs, ['yanuo.newer', 'yanuo.same'].map(id => `info ${id} updated to 1.0.0 (the installed copy cannot be used: 未知字段 unknown)`));
  const store = storeOf({ version: APP, project: projectAt(r.dir), preinstalled: r.pre });
  store.scan([], r.deps());
  assert.deepEqual([store.all.map(c => c.manifest.id).sort(), store.unusable], [['yanuo.fine', 'yanuo.newer', 'yanuo.same'], []]);
  r.logs.length = 0;
  assert.deepEqual([r.install(ids), r.logs], [[], []]);
});

test('预装组件：程序降级后，装着的一份不适用于当前程序时替换为随附的一份，适用的保持不变，用户已卸载的不装回；程序再升级时更新', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const ids = ['yanuo.a', 'yanuo.wide', 'yanuo.gone'];
  const [a, wide, gone] = ids.map(pkgName) as [string, string, string];
  const bundleNew = (): void => {
    for (const id of ids) bundle(r.pre, id, '2.0.0', {}, id === 'yanuo.wide' ? `>=${APP}` : '^0.6.0-beta.1');
  };
  bundleNew();
  r.install(ids, '0.6.0');
  projectAt(r.dir).write({ [a]: '2.0.0', [wide]: '2.0.0' });
  for (const id of ids) bundle(r.pre, id, '1.0.0');
  r.logs.length = 0;
  assert.deepEqual(r.install(ids, '0.5.3'), []);
  assert.deepEqual([r.deps(), r.record()], [{ [a]: '1.0.0', [wide]: '2.0.0' }, { [a]: '1.0.0', [wide]: '2.0.0', [gone]: '2.0.0' }]);
  assert.deepEqual(ids.slice(0, 2).map(id => r.installed(id)), ['1.0.0', '2.0.0']);
  assert.deepEqual(r.logs, ['info yanuo.a updated to 1.0.0 (the installed copy cannot be used: needs app 0.6.0-beta.1 or later)']);
  bundleNew();
  assert.deepEqual(r.install(ids, '0.6.0'), []);
  assert.deepEqual(r.deps(), { [a]: '2.0.0', [wide]: '2.0.0' });
});

test('预装组件：以 zip 安装的一份不能使用时装回随附的包，保存依赖清单之后才删除该文件夹；能使用的保持不变', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const ids = ['yanuo.bad', 'yanuo.fine'];
  for (const id of ids) bundle(r.pre, id);
  r.install(ids);
  // 卸载两个包，再以 zip 安装
  for (const id of ids) {
    fs.rmSync(path.join(r.dir, 'node_modules', pkgName(id)), { recursive: true });
    bundle(r.dir, id, '0.9.0');
  }
  projectAt(r.dir).write({});
  spoil(path.join(r.dir, 'yanuo.bad'));
  // 保存依赖清单时出错：文件夹仍在，下次启动重试
  const failing = projectAt(r.dir);
  t.mock.method(failing, 'write', () => { throw new Error('EBUSY'); });
  assert.throws(() => installPreinstalled({ version: APP, bundled: r.pre, packs: NO_PACKS, ids, project: failing, log: () => undefined }), /EBUSY/);
  assert.ok(fs.existsSync(path.join(r.dir, 'yanuo.bad')));
  r.install(ids);
  assert.deepEqual(ids.map(id => [r.installed(id), fs.existsSync(path.join(r.dir, id))]), [['1.0.0', false], [undefined, true]]);
  assert.deepEqual(r.deps(), { [pkgName('yanuo.bad')]: '1.0.0' });
});

test('预装组件：第一次装时，依赖清单里已经有同一个包的，较旧的替换为随附版本，不低于随附版本的保留；删除组件目录中同 id 的旧文件夹', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.old', '1.5.0');
  bundle(r.pre, 'yanuo.new', '1.5.0');
  // 之前从市场装过这两个包
  npmBundle(r.dir, 'yanuo.old', '1.0.0');
  npmBundle(r.dir, 'yanuo.new', '2.0.0');
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: { [pkgName('yanuo.old')]: '1.0.0', [pkgName('yanuo.new')]: '2.0.0', 'foxpanel-component-other': '1.0.0' } }));
  // 0.1.0-beta 存放于组件目录中的副本
  fs.mkdirSync(path.join(r.dir, 'yanuo.old'), { recursive: true });
  fs.mkdirSync(path.join(r.dir, 'test.zip-installed'), { recursive: true });
  assert.deepEqual(r.install(['yanuo.old', 'yanuo.new']), []);
  assert.deepEqual(r.logs, ['info yanuo.old updated to 1.5.0', `info yanuo.old component folder replaced by ${pkgName('yanuo.old')}`]);
  assert.deepEqual([r.installed('yanuo.old'), r.installed('yanuo.new')], ['1.5.0', '2.0.0']);
  assert.deepEqual(r.deps(), { [pkgName('yanuo.new')]: '2.0.0', [pkgName('yanuo.old')]: '1.5.0', 'foxpanel-component-other': '1.0.0' });
  assert.ok(!fs.existsSync(path.join(r.dir, 'yanuo.old')));
  assert.ok(fs.existsSync(path.join(r.dir, 'test.zip-installed')));
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('预装组件：更新时复制失败或旧文件夹被占用，旧版本完整保留、不记新版本，下次启动重试', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  bundle(r.pre, 'yanuo.a');
  r.install(['yanuo.a']);
  bundle(r.pre, 'yanuo.a', '1.1.0');
  const page = path.join(r.dir, 'node_modules', pkgName('yanuo.a'), 'page.js');
  const kept = (): void => {
    assert.deepEqual([r.installed('yanuo.a'), fs.readFileSync(page, 'utf8')], ['1.0.0', '// yanuo.a 1.0.0']);
    assert.deepEqual([r.deps(), r.record()], [{ [pkgName('yanuo.a')]: '1.0.0' }, { [pkgName('yanuo.a')]: '1.0.0' }]);
    assert.match(r.logs.at(-1) ?? '', /^error yanuo\.a cannot install /);
  };
  // 复制到一半时磁盘已满：清单已复制，入口尚未复制
  const copy = t.mock.method(fs, 'cpSync', (from: string, to: string) => {
    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(path.join(from, 'package.json'), path.join(to, 'package.json'));
    throw new Error('ENOSPC');
  });
  assert.deepEqual(r.install(['yanuo.a']), []);
  copy.mock.restore();
  kept();
  const held = fs.openSync(page, 'r');
  assert.deepEqual(r.install(['yanuo.a']), []);
  fs.closeSync(held);
  kept();
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.deepEqual([r.installed('yanuo.a'), fs.readFileSync(page, 'utf8'), r.record()], ['1.1.0', '// yanuo.a 1.1.0', { [pkgName('yanuo.a')]: '1.1.0' }]);
  assert.deepEqual(fs.readdirSync(path.join(r.dir, 'node_modules')), ['@test']);
});

test('预装组件：首次安装失败时组件目录里同 id 的文件夹保留，下次启动重试', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  bundle(r.pre, 'yanuo.a');
  bundle(r.dir, 'yanuo.a', '0.9.0');
  const copy = t.mock.method(fs, 'cpSync', () => { throw new Error('ENOSPC'); });
  assert.deepEqual(r.install(['yanuo.a']), []);
  copy.mock.restore();
  assert.equal(readPackage(path.join(r.dir, 'yanuo.a'))?.version, '0.9.0');
  assert.deepEqual([r.deps(), r.record()], [{}, {}]);
  // 由包取代文件夹，不计为新安装
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.deepEqual([r.installed('yanuo.a'), fs.existsSync(path.join(r.dir, 'yanuo.a'))], ['1.0.0', false]);
});

test('预装组件：上次更新中断时挪开的旧版本放回原处再更新，暂存文件夹被清除；已换上而未保存清单的版本补记进清单', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  for (const id of ['yanuo.a', 'yanuo.b']) bundle(r.pre, id);
  r.install(['yanuo.a', 'yanuo.b']);
  for (const id of ['yanuo.a', 'yanuo.b']) bundle(r.pre, id, '1.1.0');
  // a 已换上新版本，b 的旧文件夹已挪开而新的尚未换上，清单和版本记录均未保存
  const modules = path.join(r.dir, 'node_modules');
  fs.rmSync(path.join(modules, pkgName('yanuo.a')), { recursive: true });
  npmBundle(r.dir, 'yanuo.a', '1.1.0');
  const b = path.join(modules, pkgName('yanuo.b'));
  fs.mkdirSync(path.join(modules, '.staging'));
  fs.writeFileSync(path.join(modules, '.staging', 'target'), pkgName('yanuo.b'));
  fs.renameSync(b, path.join(modules, '.staging', 'old'));
  // 这次更新也未成功：旧版本仍完整
  const copy = t.mock.method(fs, 'cpSync', () => { throw new Error('ENOSPC'); });
  r.logs.length = 0;
  assert.deepEqual(r.install(['yanuo.a', 'yanuo.b']), []);
  copy.mock.restore();
  assert.equal(r.installed('yanuo.b'), '1.0.0');
  assert.equal(r.logs[0], `warn  restored ${b} after an interrupted replacement`);
  assert.deepEqual(r.install(['yanuo.a', 'yanuo.b']), []);
  const now = { [pkgName('yanuo.a')]: '1.1.0', [pkgName('yanuo.b')]: '1.1.0' };
  assert.deepEqual([r.installed('yanuo.a'), r.installed('yanuo.b'), r.deps(), r.record()], ['1.1.0', '1.1.0', now, now]);
  assert.deepEqual(fs.readdirSync(modules), ['@test']);
});

test('预装组件：依赖清单无法读取时按 node_modules 里装着的包重建，全部组件仍装着；原文件另存一份', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  bundle(r.pre, 'yanuo.a');
  bundle(r.pre, 'yanuo.b');
  r.install(['yanuo.a', 'yanuo.b']);
  npmBundle(r.dir, 'test.market', '2.0.0');
  // 普通依赖、包名和文件夹不一致的不算组件包
  fs.mkdirSync(path.join(r.dir, 'node_modules', 'left-pad'));
  fs.writeFileSync(path.join(r.dir, 'node_modules', 'left-pad', 'package.json'), JSON.stringify({ name: 'left-pad', version: '1.0.0' }));
  fs.mkdirSync(path.join(r.dir, 'node_modules', 'foxpanel-component-copy'));
  fs.writeFileSync(path.join(r.dir, 'node_modules', 'foxpanel-component-copy', 'package.json'), JSON.stringify({ name: 'foxpanel-component-other', version: '1.0.0' }));
  const file = path.join(r.dir, 'package.json');
  const half = fs.readFileSync(file, 'utf8').slice(0, 60);
  fs.writeFileSync(file, half);
  r.logs.length = 0;
  assert.deepEqual(r.install(['yanuo.a', 'yanuo.b']), []);
  assert.deepEqual(r.deps(), { [pkgName('yanuo.a')]: '1.0.0', [pkgName('yanuo.b')]: '1.0.0', [pkgName('test.market')]: '2.0.0' });
  assert.equal(fs.readFileSync(`${file}.bad`, 'utf8'), half);
  assert.deepEqual(r.logs, [
    `warn market cannot read ${file} (invalid JSON); a copy is kept as ${file}.bad`,
    'warn market package.json rebuilt from node_modules: 3 packages',
  ]);
});

test('预装组件：版本记录无法读取时按装着的重建：旧的更新，相同的不重装，以 zip 安装的文件夹保持不变，未安装的按新预装包安装', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const ids = ['yanuo.same', 'yanuo.old', 'yanuo.zip', 'yanuo.gone'];
  for (const id of ids) bundle(r.pre, id);
  r.install(ids);
  // 卸载两个，其中一个另以 zip 安装；同一次程序更新带来 old 的新版本
  const deps = r.deps();
  for (const id of ['yanuo.zip', 'yanuo.gone']) {
    delete deps[pkgName(id)];
    fs.rmSync(path.join(r.dir, 'node_modules', pkgName(id)), { recursive: true });
  }
  projectAt(r.dir).write(deps);
  bundle(r.dir, 'yanuo.zip', '0.9.0');
  bundle(r.pre, 'yanuo.old', '1.1.0');
  const mark = path.join(r.dir, 'node_modules', pkgName('yanuo.same'), 'mark');
  fs.writeFileSync(mark, '');
  const file = path.join(r.dir, 'preinstalled-versions.json');
  fs.writeFileSync(file, '{');
  assert.deepEqual(r.install(ids), ['yanuo.gone']);
  assert.deepEqual(ids.map(id => r.installed(id)), ['1.0.0', '1.1.0', undefined, '1.0.0']);
  assert.ok(fs.existsSync(mark));
  assert.equal(readPackage(path.join(r.dir, 'yanuo.zip'))?.version, '0.9.0');
  assert.deepEqual(r.record(), { [pkgName('yanuo.same')]: '1.0.0', [pkgName('yanuo.old')]: '1.1.0', [pkgName('yanuo.zip')]: '1.0.0', [pkgName('yanuo.gone')]: '1.0.0' });
  assert.equal(fs.readFileSync(`${file}.bad`, 'utf8'), '{');
  // 重建的记录已写回：再次执行时不做任何改动
  r.logs.length = 0;
  assert.deepEqual([r.install(ids), r.logs], [[], []]);
});

test('预装组件：随附副本的清单不合格、没有 package.json、包名不合规则、两处版本不一样的跳过并记错误日志', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.ok');
  bundle(r.pre, 'yanuo.nopkg');
  fs.rmSync(path.join(r.pre, 'yanuo.nopkg', 'package.json'));
  bundle(r.pre, 'yanuo.badname', '1.0.0', { name: 'left-pad' });
  bundle(r.pre, 'yanuo.mismatch', '1.0.0', { version: '1.0.1' });
  bundle(r.pre, 'yanuo.wrongid');
  fs.renameSync(path.join(r.pre, 'yanuo.wrongid'), path.join(r.pre, 'yanuo.renamed'));
  assert.deepEqual(r.install(['yanuo.nopkg', 'yanuo.badname', 'yanuo.mismatch', 'yanuo.renamed', 'yanuo.missing', 'yanuo.ok']), ['yanuo.ok']);
  assert.deepEqual(r.deps(), { '@test/foxpanel-component-ok': '1.0.0' });
  const skipped = 'bundled package cannot be used:';
  assert.deepEqual(r.logs.filter(l => l.startsWith('error')).map(l => l.replace(/：.*/, '')), [
    ...['yanuo.nopkg', 'yanuo.badname', 'yanuo.mismatch'].map(id => `error ${id} ${skipped} package.json does not match its content`),
    `error yanuo.renamed ${skipped} 文件夹名和 id yanuo.wrongid 不一致`,
    `error yanuo.missing ${skipped} 无法读取 component.json`,
  ]);
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('从源码运行：有效的预装构建优先于同 id 的旧版和新版 npm 包，其他 npm 组件照常加载；安装版使用 npm 包', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  bundle(r.pre, 'yanuo.a', '1.0.0');
  bundle(r.pre, 'yanuo.b', '1.0.0');
  fs.writeFileSync(path.join(r.pre, 'preinstalled.json'), JSON.stringify(['yanuo.a', 'yanuo.b']));
  const store = storeOf({ version: APP, project: projectAt(r.dir), preinstalled: r.pre, workspace: true });
  bundle(r.dir, 'yanuo.a', '0.5.0');
  store.scan([], {});
  assert.deepEqual(store.all.map(c => [c.manifest.id, c.manifest.version, c.source, c.dir]), [
    ['yanuo.a', '1.0.0', { kind: 'built' }, path.join(r.pre, 'yanuo.a')], ['yanuo.b', '1.0.0', { kind: 'built' }, path.join(r.pre, 'yanuo.b')],
  ]);
  assert.ok(!fs.existsSync(path.join(r.dir, 'node_modules')));
  npmBundle(r.dir, 'yanuo.a', '0.9.0');
  npmBundle(r.dir, 'yanuo.b', '2.0.0');
  const thirdParty = npmBundle(r.dir, 'test.other', '3.0.0');
  const npm = { [pkgName('yanuo.a')]: '0.9.0', [pkgName('yanuo.b')]: '2.0.0', [pkgName('test.other')]: '3.0.0' };
  store.scan([], npm);
  for (const id of ['yanuo.a', 'yanuo.b']) {
    const item = store.get(id);
    assert.deepEqual([item?.manifest.version, item?.source], ['1.0.0', { kind: 'built' }]);
    const page = store.resolve(id, 'page.js');
    assert.equal(page, path.join(r.pre, id, 'page.js'));
    assert.equal(fs.readFileSync(page ?? assert.fail('找不到预装页面'), 'utf8'), `// ${id} 1.0.0`);
  }
  assert.deepEqual([store.get('test.other')?.manifest.version, store.get('test.other')?.source], ['3.0.0', { kind: 'npm', name: pkgName('test.other') }]);
  assert.equal(store.resolve('test.other', 'page.js'), path.join(thirdParty, 'page.js'));
  const installed = storeOf({ version: APP, project: projectAt(r.dir), preinstalled: r.pre });
  installed.scan([], npm);
  assert.deepEqual(['yanuo.a', 'yanuo.b'].map(id => installed.get(id)?.manifest.version), ['0.9.0', '2.0.0']);
  const packed = storeOf({ version: APP, project: projectAt(path.join(r.root, 'empty')), preinstalled: r.pre });
  packed.scan([], {});
  assert.deepEqual(packed.all, []);
});

test('从源码运行：缺失或清单损坏的预装构建允许 npm 包兜底，并记录构建错误', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  bundle(r.pre, 'yanuo.bad');
  fs.writeFileSync(path.join(r.pre, 'yanuo.bad', 'component.json'), '{');
  const ids = ['yanuo.missing', 'yanuo.bad'];
  fs.writeFileSync(path.join(r.pre, 'preinstalled.json'), JSON.stringify(ids));
  const dirs = ids.map(id => npmBundle(r.dir, id, '2.0.0'));
  const store = storeOf({ version: APP, project: projectAt(r.dir), preinstalled: r.pre, workspace: true, log: text => { r.logs.push(text); } });
  store.scan([], Object.fromEntries(ids.map(id => [pkgName(id), '2.0.0'])));
  for (const [index, id] of ids.entries()) {
    const item = store.get(id);
    assert.deepEqual([item?.manifest.version, item?.source], ['2.0.0', { kind: 'npm', name: pkgName(id) }]);
    assert.equal(store.resolve(id, 'page.js'), path.join(dirs[index] ?? assert.fail('缺少 npm 目录'), 'page.js'));
    assert.ok(r.logs.some(text => text.startsWith(`${id} cannot be used:`)));
  }
});

test('从源码运行：开发文件夹覆盖预装构建，只在本次运行加载的组件还能覆盖开发文件夹', t => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const ids = ['yanuo.a', 'yanuo.b'];
  const dev = path.join(r.root, 'dev');
  const extra = path.join(r.root, 'extra');
  for (const id of ids) {
    bundle(r.pre, id);
    npmBundle(r.dir, id, '2.0.0');
    bundle(dev, id, '3.0.0');
  }
  bundle(extra, 'yanuo.b', '4.0.0');
  fs.writeFileSync(path.join(r.pre, 'preinstalled.json'), JSON.stringify(ids));
  const store = storeOf({ version: APP, project: projectAt(r.dir), preinstalled: r.pre, workspace: true, extra: [path.join(extra, 'yanuo.b')] });
  store.scan(ids.map(id => path.join(dev, id)), Object.fromEntries(ids.map(id => [pkgName(id), '2.0.0'])));
  const a = store.get('yanuo.a');
  const b = store.get('yanuo.b');
  assert.deepEqual([a?.manifest.version, a?.source], ['3.0.0', { kind: 'dev', root: path.join(dev, 'yanuo.a') }]);
  assert.deepEqual([b?.manifest.version, b?.source], ['4.0.0', { kind: 'session' }]);
  assert.equal(store.resolve('yanuo.a', 'page.js'), path.join(dev, 'yanuo.a', 'page.js'));
  assert.equal(store.resolve('yanuo.b', 'page.js'), path.join(extra, 'yanuo.b', 'page.js'));
});

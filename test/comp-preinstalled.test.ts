// 预装组件装进组件项目(src/main/components/preinstalled.ts)，和从源码运行时直接读构建产物。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installPreinstalled, preinstalledPackages, readPackage } from '../src/main/components/preinstalled.ts';
import { ComponentStore } from '../src/main/components/store.ts';

const pkgName = (id: string): string => `@test/foxpanel-component-${id.split('.')[1] ?? id}`;

// 程序带的一个预装组件：<bundled>/<id>/ 里有清单、入口和 npm 包的 package.json
function bundle(dir: string, id: string, version = '1.0.0', pkg: Record<string, unknown> = {}): void {
  const at = path.join(dir, id);
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, 'component.json'), JSON.stringify({ id, kind: 'sidepage', name: id, version, author: 'test', license: 'MIT', page: 'page.js' }));
  fs.writeFileSync(path.join(at, 'page.js'), `// ${id} ${version}`);
  fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: pkgName(id), version, ...pkg }));
}

interface Rig {
  root: string;
  pre: string;          // 程序带的预装组件
  dir: string;          // 组件项目
  logs: string[];
  install(ids: string[]): string[];
  deps(): Record<string, string>;                 // 组件项目 package.json 的 dependencies
  record(): Record<string, string>;               // preinstalled-versions.json
  installed(id: string): string | undefined;      // node_modules 里这个包的版本
}

function rig(): Rig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-defaults-'));
  const pre = path.join(root, 'pre');
  const dir = path.join(root, 'components');
  const logs: string[] = [];
  const json = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Record<string, unknown>;
  return {
    root, pre, dir, logs,
    install: ids => installPreinstalled({ bundled: pre, ids, dir, log: (text, level = 'info', source = '') => { logs.push(`${level} ${source} ${text}`); } }),
    deps: () => json('package.json')['dependencies'] as Record<string, string>,
    record: () => json('preinstalled-versions.json') as Record<string, string>,
    installed: id => readPackage(path.join(dir, 'node_modules', ...pkgName(id).split('/')))?.version,
  };
}

test('预装组件：首次装进 node_modules/<包名>/，依赖清单写精确版本，按默认顺序返回新装上的；再跑一次什么都不动', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.b');
  bundle(r.pre, 'yanuo.a', '2.1.0');
  assert.deepEqual(r.install(['yanuo.b', 'yanuo.a']), ['yanuo.b', 'yanuo.a']);
  assert.deepEqual(r.deps(), { '@test/foxpanel-component-a': '2.1.0', '@test/foxpanel-component-b': '1.0.0' });
  assert.deepEqual(r.record(), { '@test/foxpanel-component-b': '1.0.0', '@test/foxpanel-component-a': '2.1.0' });
  assert.deepEqual(preinstalledPackages(r.dir), ['@test/foxpanel-component-b', '@test/foxpanel-component-a']);
  assert.deepEqual(preinstalledPackages(path.join(r.root, 'nowhere')), []);
  assert.equal(r.installed('yanuo.a'), '2.1.0');
  assert.ok(fs.existsSync(path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-b', 'page.js')));
  assert.deepEqual(r.logs, ['info yanuo.b installed 1.0.0', 'info yanuo.a installed 2.1.0']);
  // 用户在包里放的文件还在：没有重新复制
  const mark = path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-b', 'mark');
  fs.writeFileSync(mark, '');
  assert.deepEqual(r.install(['yanuo.b', 'yanuo.a']), []);
  assert.ok(fs.existsSync(mark));
  // 组件目录扫出来的是带包名的 npm 包
  const store = new ComponentStore({ dir: r.dir, preinstalled: r.pre, log: () => undefined });
  store.scan([], r.deps());
  assert.deepEqual(store.all.map(c => [c.manifest.id, c.npm]).sort(), [['yanuo.a', '@test/foxpanel-component-a'], ['yanuo.b', '@test/foxpanel-component-b']]);
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('预装组件：程序带的版本比上次装的新时更新；用户换成更新版本的不动，换成旧版本的在程序带的版本没变时也不动', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.a');
  r.install(['yanuo.a']);
  // 用户换成了旧版本：程序带的版本没变，不动
  bundle(path.join(r.dir, 'node_modules', '@test'), 'x', '0.9.0');
  fs.rmSync(path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-a'), { recursive: true });
  fs.renameSync(path.join(r.dir, 'node_modules', '@test', 'x'), path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-a'));
  fs.writeFileSync(path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-a', 'package.json'), JSON.stringify({ name: pkgName('yanuo.a'), version: '0.9.0' }));
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.equal(r.installed('yanuo.a'), '0.9.0');
  // 程序带的版本升了：更新，不算新装上的
  bundle(r.pre, 'yanuo.a', '1.1.0');
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.equal(r.installed('yanuo.a'), '1.1.0');
  assert.deepEqual([r.deps(), r.record()], [{ '@test/foxpanel-component-a': '1.1.0' }, { '@test/foxpanel-component-a': '1.1.0' }]);
  assert.equal(r.logs.at(-1), 'info yanuo.a updated to 1.1.0');
  // 用户换成了更新的版本：程序带的版本再升、但不比它新，不动；记下的版本跟上
  fs.writeFileSync(path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-a', 'package.json'), JSON.stringify({ name: pkgName('yanuo.a'), version: '3.0.0' }));
  bundle(r.pre, 'yanuo.a', '2.0.0');
  assert.deepEqual(r.install(['yanuo.a']), []);
  assert.equal(r.installed('yanuo.a'), '3.0.0');
  assert.deepEqual(r.record(), { '@test/foxpanel-component-a': '2.0.0' });
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('预装组件：用户卸掉的不装回来，程序带的版本升了也不装；新加进列表的预装组件照常装上', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.a');
  bundle(r.pre, 'yanuo.b');
  r.install(['yanuo.a', 'yanuo.b']);
  // 卸掉 a：依赖清单里没有它了，文件夹也没了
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

test('预装组件：第一次装时，依赖清单里已经有同一个包的，旧的换成程序带的、不比它旧的留着；组件目录里同 id 的旧文件夹删掉', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.old', '1.5.0');
  bundle(r.pre, 'yanuo.new', '1.5.0');
  // 之前从市场装过这两个包
  const modules = path.join(r.dir, 'node_modules', '@test');
  for (const [id, version] of [['yanuo.old', '1.0.0'], ['yanuo.new', '2.0.0']] as const) {
    fs.mkdirSync(path.join(modules, `foxpanel-component-${id.split('.')[1]}`), { recursive: true });
    fs.writeFileSync(path.join(modules, `foxpanel-component-${id.split('.')[1]}`, 'package.json'), JSON.stringify({ name: pkgName(id), version }));
  }
  fs.writeFileSync(path.join(r.dir, 'package.json'), JSON.stringify({ dependencies: { [pkgName('yanuo.old')]: '1.0.0', [pkgName('yanuo.new')]: '2.0.0', 'foxpanel-component-other': '1.0.0' } }));
  // 不认包的旧版本程序放在组件目录里的那一份
  fs.mkdirSync(path.join(r.dir, 'yanuo.old'), { recursive: true });
  fs.mkdirSync(path.join(r.dir, 'test.zip-installed'), { recursive: true });
  assert.deepEqual(r.install(['yanuo.old', 'yanuo.new']), []);
  assert.deepEqual([r.installed('yanuo.old'), r.installed('yanuo.new')], ['1.5.0', '2.0.0']);
  assert.deepEqual(r.deps(), { [pkgName('yanuo.new')]: '2.0.0', [pkgName('yanuo.old')]: '1.5.0', 'foxpanel-component-other': '1.0.0' });
  assert.ok(!fs.existsSync(path.join(r.dir, 'yanuo.old')));
  assert.ok(fs.existsSync(path.join(r.dir, 'test.zip-installed')));
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('预装组件：程序带的那一份清单不合格、没有 package.json、包名不合规则、两处版本不一样的跳过并记错误日志', () => {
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
  assert.deepEqual(r.logs.filter(l => l.startsWith('error')).map(l => l.split(' ')[1]), ['yanuo.nopkg', 'yanuo.badname', 'yanuo.mismatch', 'yanuo.renamed', 'yanuo.missing']);
  fs.rmSync(r.root, { recursive: true, force: true });
});

test('从源码运行：预装组件不装进组件项目，直接读构建产物；同 id 的 npm 包盖住它，组件目录里的旧文件夹盖不住', () => {
  const r = rig();
  bundle(r.pre, 'yanuo.a', '1.0.0');
  bundle(r.pre, 'yanuo.b', '1.0.0');
  fs.writeFileSync(path.join(r.pre, 'preinstalled.json'), JSON.stringify(['yanuo.a', 'yanuo.b']));
  const store = new ComponentStore({ dir: r.dir, preinstalled: r.pre, workspace: true, log: () => undefined });
  bundle(r.dir, 'yanuo.a', '0.5.0');
  store.scan([]);
  assert.deepEqual(store.all.map(c => [c.manifest.id, c.manifest.version, c.workspace, c.dir]), [
    ['yanuo.a', '1.0.0', true, path.join(r.pre, 'yanuo.a')], ['yanuo.b', '1.0.0', true, path.join(r.pre, 'yanuo.b')],
  ]);
  // 市场装上的 npm 包盖住构建产物
  bundle(path.join(r.dir, 'node_modules', '@test'), 'yanuo.b', '2.0.0');
  fs.renameSync(path.join(r.dir, 'node_modules', '@test', 'yanuo.b'), path.join(r.dir, 'node_modules', '@test', 'foxpanel-component-b'));
  store.scan([], { [pkgName('yanuo.b')]: '2.0.0' });
  const b = store.get('yanuo.b');
  assert.deepEqual([b?.manifest.version, b?.npm, b?.workspace], ['2.0.0', pkgName('yanuo.b'), undefined]);
  // 不是从源码运行时不读构建产物
  const packed = new ComponentStore({ dir: path.join(r.root, 'empty'), preinstalled: r.pre, log: () => undefined });
  packed.scan([]);
  assert.deepEqual(packed.all, []);
  fs.rmSync(r.root, { recursive: true, force: true });
});

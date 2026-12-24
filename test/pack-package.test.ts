// 组合包的打包(scripts/pack-component.ts)：生成的 package.json、npm 包里带哪些文件、不能打成 zip、按文件夹找出各组件的源文件夹。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { componentSources, pack, packCode, packFiles, packPackageOf, readPack } from '../scripts/pack-component.ts';
import { systemProgram } from '../src/main/paths.ts';
import { KEYWORD, parsePackSummary, SDK_PACKAGE } from '../src/shared/market.ts';
import { writeComponent } from './comp-helpers.ts';
import { writePack } from './pack-helpers.ts';
import { APP, SDK } from './sdk-fixture.ts';

const temp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-packpkg-'));

// 压缩包里的文件(/ 分隔，文件夹不带末尾的 /)
const entries = (file: string): string[] => execFileSync(systemProgram('tar.exe'), ['-tf', file], { encoding: 'utf8' })
  .split(/\r?\n/).map(line => line.trim().replace(/\/$/, '')).filter(Boolean);

// npm 包里 package.json 的 peerDependencies
const peersIn = (file: string): unknown =>
  (JSON.parse(execFileSync(systemProgram('tar.exe'), ['-xOf', file, 'package/package.json'], { encoding: 'utf8' })) as Record<string, unknown>)['peerDependencies'];

// 一个组合包的源文件夹：主组件只有设置，另一个组件带页面入口和源码；根目录有许可证和共用的源码
function source(dir: string, pkg: string | null = '@test/foxpanel-pack-vendor'): string {
  writePack(dir, {
    version: '1.2.0', main: 'test.main', pkg,
    members: [{ id: 'test.main', extra: { page: undefined } }, 'test.tts'],
    pack: { name: { 'zh-Hans': '厂商', en: 'Vendor' }, description: '一个密钥，两个组件', author: 'test', license: 'MIT' },
  });
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'MIT');
  fs.mkdirSync(path.join(dir, 'shared'));
  fs.writeFileSync(path.join(dir, 'shared', 'account.ts'), 'export const A = 1;');
  fs.mkdirSync(path.join(dir, 'tts', 'src'));
  fs.writeFileSync(path.join(dir, 'tts', 'src', 'page.ts'), 'export default {};');
  fs.writeFileSync(path.join(dir, 'tts', 'package.json'), '{}');
  return dir;
}

test('组合包的 package.json：包名、版本和说明取 pack.json，关键词同组件包，SDK 范围照抄 pack.json 的 sdk，foxpanel 字段是组合包的摘要', () => {
  const root = temp();
  const dir = source(path.join(root, 'Vendor'));
  const read = readPack(dir, APP);
  const files = packFiles(dir, read.pack);
  assert.deepEqual(files, ['LICENSE', 'main', 'pack.json', 'tts']);
  const code = packCode(dir, read.members);
  assert.deepEqual([...code], ['test.tts']);
  const own = { name: '@test/foxpanel-pack-vendor', private: true, keywords: ['voice'], scripts: { build: 'x' }, repository: { type: 'git', url: 'u' } };
  const pkg = packPackageOf(own, 'Vendor', read, files, code);
  assert.deepEqual([pkg.name, pkg['version'], pkg['type'], pkg['description'], pkg['author'], pkg['license'], pkg['files']],
    ['@test/foxpanel-pack-vendor', '1.2.0', 'module', '一个密钥，两个组件', 'test', 'MIT', files]);
  assert.deepEqual(pkg['keywords'], [KEYWORD, 'voice']);
  assert.deepEqual(pkg['peerDependencies'], { [SDK_PACKAGE]: SDK });
  assert.deepEqual(pkg['repository'], own.repository);
  for (const k of ['private', 'scripts']) assert.ok(!(k in pkg), k);
  const summary = parsePackSummary(pkg['foxpanel']);
  assert.deepEqual(summary?.pack, { name: { 'zh-Hans': '厂商', en: 'Vendor' }, description: '一个密钥，两个组件', main: 'test.main' });
  assert.deepEqual(summary?.components.map(c => [c.id, c.code]), [['test.main', false], ['test.tts', true]]);
  // 未填写包名时使用文件夹名；组件包的包名及其他名称均不合格
  assert.equal(packPackageOf({}, 'Vendor', read, files, code).name, 'foxpanel-pack-vendor');
  for (const name of ['foxpanel-component-vendor', 'vendor']) {
    assert.throws(() => packPackageOf({ name }, 'Vendor', read, files, code), /foxpanel-pack-<名字>/, name);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('组合包打成 npm 包：带 pack.json、根目录的文件和各组件的文件，不带源码、共用的源码和各组件自己的 package.json；不能打成 zip', () => {
  const root = temp();
  const dir = source(path.join(root, 'vendor'));
  assert.throws(() => pack(dir, false, APP, root), /zip/);
  const file = pack(dir, true, '0.5.3', root);
  assert.equal(path.basename(file), 'test-foxpanel-pack-vendor-1.2.0.tgz');
  assert.deepEqual(entries(file).filter(e => !['package', 'package/main', 'package/tts'].includes(e)).sort(), [
    'package/LICENSE', 'package/main/component.json', 'package/pack.json', 'package/package.json', 'package/tts/component.json', 'package/tts/page.js',
  ]);
  assert.deepEqual(peersIn(file), { [SDK_PACKAGE]: SDK });
  fs.rmSync(root, { recursive: true, force: true });
});

test('单个组件打成 npm 包：peerDependencies 照抄清单的 sdk，与打包时的程序版本无关', () => {
  const root = temp();
  const range = `>=${APP} <0.7.0`;
  const dir = writeComponent(root, 'test.x', { sdk: range });
  for (const app of [APP, '0.6.0']) assert.deepEqual(peersIn(pack(dir, true, app, root)), { [SDK_PACKAGE]: range }, app);
  assert.throws(() => pack(dir, true, '0.7.0', root), /不适用于当前的程序 0\.7\.0/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('组合包打包前的检查：组件的版本和包的不一样、子文件夹里又是组合包时不打包', () => {
  const root = temp();
  const dir = source(path.join(root, 'vendor'));
  const manifest = path.join(dir, 'tts', 'component.json');
  const good = fs.readFileSync(manifest, 'utf8');
  fs.writeFileSync(manifest, good.replace('1.2.0', '1.2.1'));
  assert.throws(() => pack(dir, true, APP, root), /tts：version 1\.2\.1/);
  fs.writeFileSync(manifest, good);
  fs.writeFileSync(path.join(dir, 'tts', 'pack.json'), '{}');
  assert.throws(() => pack(dir, true, APP, root), /tts：组合包里不能再有组合包/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('按文件夹找各组件的源文件夹和清单：带清单的文件夹是一个组件，组合包里列的各子文件夹各是一个组件；别的文件夹不算', () => {
  const root = temp();
  const vendor = source(path.join(root, 'vendor'));
  fs.mkdirSync(path.join(root, 'solo'));
  fs.writeFileSync(path.join(root, 'solo', 'component.json'), JSON.stringify({ id: 'test.solo', name: 'Solo', version: '1.0.0', author: 'test', license: 'MIT', sdk: SDK, skin: 'skin.css' }));
  fs.mkdirSync(path.join(root, '_shared'));
  fs.writeFileSync(path.join(root, 'list.json'), '[]');
  const found = [...componentSources(root, APP)].map(([id, s]) => [id, s.manifest.id, s.dir, s.pack]).sort(([a], [b]) => String(a).localeCompare(String(b)));
  assert.deepEqual(found, [
    ['test.main', 'test.main', path.join(vendor, 'main'), vendor],
    ['test.solo', 'test.solo', path.join(root, 'solo'), undefined],
    ['test.tts', 'test.tts', path.join(vendor, 'tts'), vendor],
  ]);
  assert.throws(() => componentSources(root, '0.6.0'), /不适用于当前的程序 0\.6\.0\(适用范围：\^0\.5\.0-beta\.1\)/);
  fs.writeFileSync(path.join(root, 'solo', 'component.json'), '{}');
  assert.throws(() => componentSources(root, APP), /solo：清单没有写适用的程序版本 sdk/);
  fs.rmSync(root, { recursive: true, force: true });
});

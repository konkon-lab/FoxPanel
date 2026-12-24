// 将组件文件夹打包(打包前校验清单，不包含 src/、node_modules/ 和作者自己的 package.json)：
// 默认打成可安装的 zip，放到 release/components/<id>.zip；
// 加 --npm 打成 npm 包 release/components/<包名>-<版本>.tgz(docs/market.md)，由作者自己 npm publish。
// 文件夹是组合包(根目录有 pack.json)时只能加 --npm：包里是 pack.json、根目录的其余文件和 pack.json 列的各组件的子文件夹，
// 根目录下别的文件夹(各组件共用的源码)不进包。
// 用法：node scripts/pack-component.ts [--npm] <文件夹>…，不写文件夹就打包 examples/ 下全部

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { textOf } from '../src/shared/manifest.ts';
import { KEYWORD, PACK_NAME, PACKAGE_NAME, packSummaryOf, SDK_PACKAGE, summaryOf } from '../src/shared/market.ts';
import { PACK_FILE, type PackManifest, type PackMember } from '../src/shared/pack.ts';
import type { UnusableReason } from '../src/shared/public/components.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import { hasCode, isPack, loadPackage, loadSingle, missingFiles } from '../src/main/components/package.ts';
import { systemProgram } from '../src/main/paths.ts';
import { errorText, isObject } from '../src/shared/util.ts';

const root = path.join(import.meta.dirname, '..');
const out = path.join(root, 'release', 'components');
const examples = path.join(root, 'examples');
const MANIFEST = 'component.json';
// 文件夹里不进包的：源码、依赖、作者自己的 package.json(npm 包里的那份由 packageOf、packPackageOf 生成)
export const SKIP: ReadonlySet<string> = new Set(['src', 'node_modules', 'package.json']);

type Package = Record<string, unknown> & { name: string };

// 组件文件夹里 package.json 的内容(作者可以自己写包名、依赖、存储库)；没有时为空
export function ownPackage(dir: string): Record<string, unknown> {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) return {};
  const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  return isObject(raw) ? raw : {};
}

// 一个组合包文件夹里读到的适用程序版本范围、pack.json 和各组件的清单(按 pack.json 的顺序)
export interface PackSource {
  sdk: string;
  pack: PackManifest;
  members: PackMember[];
}

// 仓库的程序版本
export const APP_VERSION = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;

// 包不能用于程序版本 app 的原因，打包和构建时显示
export function reasonText(reason: UnusableReason, app: string): string {
  switch (reason.kind) {
    case 'missing': return '清单没有写适用的程序版本 sdk';
    case 'appOld': return `至少需要程序 ${reason.needs}，当前为 ${app}`;
    case 'appNew': return `不适用于当前的程序 ${app}(适用范围：${reason.range})`;
    case 'invalid': return reason.errors.join('；');
  }
}

// 读一个组合包文件夹；不能用于程序版本 app 时抛出异常
export function readPack(dir: string, app: string): PackSource {
  const r = loadPackage(dir, app);
  if (!r.ok) throw new Error(reasonText(r.reason, app));
  if (!r.pack) throw new Error(`${dir} 里没有 ${PACK_FILE}`);
  return { sdk: r.sdk, pack: r.pack.manifest, members: r.items.map(item => ({ folder: path.basename(item.dir), manifest: item.manifest })) };
}

// 组合包文件夹最外层进包的名字：根目录的文件(pack.json、许可证等)和各组件的子文件夹
export function packFiles(dir: string, pack: PackManifest): string[] {
  const loose = fs.readdirSync(dir, { withFileTypes: true }).filter(e => !e.isDirectory() && !SKIP.has(e.name)).map(e => e.name);
  return [...loose, ...pack.components].sort();
}

// 组合包里带代码的组件的 id
export function packCode(dir: string, members: readonly PackMember[]): Set<string> {
  const code = new Set<string>();
  for (const m of members) {
    const at = path.join(dir, m.folder);
    if (hasCode(m.manifest, at, fs.readdirSync(at).filter(f => !SKIP.has(f)))) code.add(m.manifest.id);
  }
  return code;
}

// components/ 这样的文件夹里每个组件的源文件夹和清单，属于组合包的组件附带所在包的文件夹
export interface ComponentSource {
  dir: string;
  manifest: Manifest;
  pack?: string;
}

// 扫描 dir 下的各文件夹，返回组件 id → 源文件夹：带 component.json 的是一个组件，带 pack.json 的是组合包(它列的每个子文件夹是一个组件)；
// 有不能用于程序版本 app 的抛出异常
export function componentSources(dir: string, app: string): Map<string, ComponentSource> {
  const sources = new Map<string, ComponentSource>();
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, e.name);
    if (!e.isDirectory() || !(isPack(at) || fs.existsSync(path.join(at, MANIFEST)))) continue;
    const r = loadPackage(at, app);
    if (!r.ok) throw new Error(`${at}：${reasonText(r.reason, app)}`);
    for (const item of r.items) sources.set(item.manifest.id, { dir: item.dir, manifest: item.manifest, ...(r.pack ? { pack: at } : {}) });
  }
  return sources;
}

// 组件包和组合包的 package.json 里写法一样的部分：以 own 为底，meta 里没写的作者和许可证留 own 的；
// peerDependencies 里 SDK 的范围照抄清单的 sdk，市场按它选择能装的版本
function basePackage(
  own: Record<string, unknown>, name: string, meta: { version: string; description: string; author?: string; license?: string },
  files: string[], sdk: string, foxpanel: unknown,
): Package {
  const keywords = Array.isArray(own['keywords']) ? own['keywords'].filter((k): k is string => typeof k === 'string') : [];
  const pkg: Package = {
    ...own,
    name, version: meta.version, type: 'module',
    description: meta.description,
    keywords: [...new Set([KEYWORD, ...keywords])],
    ...(meta.author === undefined ? {} : { author: meta.author }),
    ...(meta.license === undefined ? {} : { license: meta.license }),
    files,
    peerDependencies: { ...(isObject(own['peerDependencies']) ? own['peerDependencies'] : {}), [SDK_PACKAGE]: sdk },
    foxpanel,
  };
  delete pkg['private'];
  delete pkg['devDependencies'];
  delete pkg['scripts'];
  return pkg;
}

// npm 包里的 package.json：own 是作者自己的那份，files 是进包的文件，code = 带代码，sdk 是适用的程序版本范围；包名不合规则时抛出异常
export function packageOf(own: Record<string, unknown>, m: Manifest, files: string[], code: boolean, sdk: string): Package {
  const name = typeof own['name'] === 'string' ? own['name'] : `foxpanel-component-${m.id.replace('.', '-')}`;
  if (!PACKAGE_NAME.test(name)) throw new Error(`包名 ${name} 要写成 foxpanel-component-<名字> 或 @作者/foxpanel-component-<名字>`);
  const meta = { version: m.version, description: textOf(m.description ?? m.name, 'zh-Hans'), author: m.author, license: m.license };
  const pkg = basePackage(own, name, meta, files, sdk, summaryOf(m, code));
  if (m.repository && pkg['repository'] === undefined) pkg['repository'] = m.repository;
  if (m.bugs && pkg['bugs'] === undefined) pkg['bugs'] = m.bugs;
  return pkg;
}

// 组合包的 npm 包里的 package.json：own 没写包名时用 foxpanel-pack-<folder>；code 是带代码的组件 id；包名不合规则时抛出异常
export function packPackageOf(
  own: Record<string, unknown>, folder: string, source: PackSource, files: string[], code: ReadonlySet<string>,
): Package {
  const name = typeof own['name'] === 'string' ? own['name'] : `foxpanel-pack-${folder.toLowerCase()}`;
  if (!PACK_NAME.test(name)) throw new Error(`包名 ${name} 要写成 foxpanel-pack-<名字> 或 @作者/foxpanel-pack-<名字>`);
  const { sdk, pack, members } = source;
  const meta: Parameters<typeof basePackage>[2] = { version: pack.version, description: textOf(pack.description ?? pack.name, 'zh-Hans') };
  if (pack.author !== undefined) meta.author = pack.author;
  if (pack.license !== undefined) meta.license = pack.license;
  return basePackage(own, name, meta, files, sdk, packSummaryOf(pack, members, code));
}

// 打成 npm 包(和 npm pack 一样是 tar.gz，文件在 package/ 下)放进 dest：在临时目录里放 files(dir 里的相对路径)和 pkg
function packNpm(dir: string, files: readonly string[], pkg: Package, version: string, dest: string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-pack-'));
  try {
    const inner = path.join(tmp, 'package');
    for (const f of files) fs.cpSync(path.join(dir, f), path.join(inner, f), { recursive: true });
    fs.writeFileSync(path.join(inner, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    const file = path.join(dest, `${pkg.name.replace('@', '').replace('/', '-')}-${version}.tgz`);
    fs.rmSync(file, { force: true });
    execFileSync(systemProgram('tar.exe'), ['-c', '-z', '-f', file, '-C', tmp, 'package']);
    return file;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// 把一个组合包文件夹打成 npm 包放进 dest：各组件的子文件夹里不带 src/、node_modules/ 和 package.json
function packPack(dir: string, app: string, dest: string): string {
  const source = readPack(dir, app);
  const missing = source.members.flatMap(m => missingFiles(m.manifest, path.join(dir, m.folder)).map(text => `${m.folder}：${text}`));
  if (missing.length) throw new Error(missing.join('；'));
  const pkg = packPackageOf(ownPackage(dir), path.basename(dir), source, packFiles(dir, source.pack), packCode(dir, source.members));
  const loose = packFiles(dir, source.pack).filter(f => !source.pack.components.includes(f));
  const inMembers = source.pack.components.flatMap(folder => fs.readdirSync(path.join(dir, folder)).filter(f => !SKIP.has(f)).map(f => path.join(folder, f)));
  return packNpm(dir, [...loose, ...inMembers], pkg, source.pack.version, dest);
}

// 打包一个组件文件夹或组合包文件夹(npm = 打成 npm 包)放进 dest，返回生成的文件；包不能用于程序版本 app、组合包不加 npm 时抛出异常
export function pack(dir: string, npm: boolean, app: string, dest: string): string {
  if (isPack(dir)) {
    if (!npm) throw new Error('组合包不能打成 zip，加 --npm 打成 npm 包');
    return packPack(dir, app, dest);
  }
  const r = loadSingle(dir, app);
  if (!r.ok) throw new Error(reasonText(r.reason, app));
  const [{ manifest }] = r.items;
  const missing = missingFiles(manifest, dir);
  if (missing.length) throw new Error(missing.join('；'));
  const files = fs.readdirSync(dir).filter(f => !SKIP.has(f));
  if (npm) return packNpm(dir, files, packageOf(ownPackage(dir), manifest, files, hasCode(manifest, dir, files), r.sdk), manifest.version, dest);
  const file = path.join(dest, `${manifest.id}.zip`);
  fs.rmSync(file, { force: true });
  execFileSync(systemProgram('tar.exe'), ['-a', '-c', '-f', file, '-C', dir, ...files]);
  return file;
}

// 按命令行参数打包；一个文件夹失败不影响其余的，有失败的返回退出码 1
function main(args: readonly string[]): number {
  const npm = args.includes('--npm');
  const named = args.filter(a => a !== '--npm');
  const dirs = named.length ? named.map(d => path.resolve(d)) : fs.readdirSync(examples).map(d => path.join(examples, d)).filter(d => fs.statSync(d).isDirectory());
  fs.mkdirSync(out, { recursive: true });
  let failed = false;
  for (const dir of dirs) {
    try {
      const file = pack(dir, npm, APP_VERSION, out);
      console.log(`${file} (${(fs.statSync(file).size / 1024).toFixed(1)} KB)`);
    } catch (e) {
      console.error(`${dir}：${errorText(e)}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) process.exitCode = main(process.argv.slice(2));

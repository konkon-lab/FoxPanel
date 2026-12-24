// 把预装组件发到 npm：dist/components/ 下每个预装组件、dist/packs/ 下每个预装的组合包各是一个 npm 包的内容，仓库里还没有这个版本的打成 .tgz 后 npm publish。
// 安装包中包含的每个版本均须预先发布：程序在组件项目中按精确版本引用它们，yarn 无法从仓库获取时，市场无法安装或切换版本。
// 仓库里已经有这个版本的，将其文件与构建产物比对：不一致即表示内容已变更而版本号未提升，报错(同一版本号无法重复发布)。
// 发布之后确认镜像仓库(程序默认用的组件来源)里有全部预装组件的版本：缺少的请求同步并等待，到时仍缺少的报错。
// 用法：node scripts/publish-components.ts            发布还没发布的版本并确认镜像里都有(要先 npm run build，npm 要已登录或在发版流程里)
//       node scripts/publish-components.ts --dry-run  只列出哪些要发布、哪些内容变了没升版本号
//       node scripts/publish-components.ts --check    只检查：有没发布的版本、有内容变了没升版本号的就报错
//       node scripts/publish-components.ts --sync     只确认镜像里有全部预装组件的版本，缺少的请求同步

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readPackage } from '../src/main/components/preinstalled.ts';
import { readPreinstalled } from '../src/main/components/settings.ts';
import { packageIds, packDirs } from '../src/main/components/package.ts';
import { systemProgram } from '../src/main/paths.ts';
import { SDK_PACKAGE } from '../src/shared/market.ts';
import { errorText, isObject } from '../src/shared/util.ts';
import { fitOf } from '../src/shared/version.ts';
import { pack } from './pack-component.ts';

const root = path.resolve(import.meta.dirname, '..');
const DIR = path.join(root, 'dist', 'components');        // 构建好的预装组件
const PACKS = path.join(root, 'dist', 'packs');           // 构建好的预装组合包
const OUT = path.join(root, 'release', 'components');     // 打出的 .tgz
const REGISTRY = 'https://registry.npmjs.org';
const MIRROR = 'https://registry-direct.npmmirror.com';    // 镜像仓库的源站：接收同步请求，读取时不经过 CDN 的缓存
const MIRROR_CHECKS = 20;                                  // 最多查镜像这么多次
const MIRROR_WAIT_MS = 30_000;                             // 两次查询之间的等待(毫秒)
const FETCH_TIMEOUT_MS = 20_000;                           // 一次网络请求最多等这么久(毫秒)
const FLAGS = ['--dry-run', '--check', '--sync'];
const PACKAGE_JSON = 'package.json';

// 构建产物里的一个预装的包：一个组件，或一个组合包
export interface Bundled {
  ids: string[];     // 包里各组件的 id
  pack: boolean;     // 是组合包
  dir: string;       // 构建产物里它的文件夹
  name: string;      // 包名
  version: string;   // 包的版本(和清单、pack.json 的一样)
}

// 仓库里一个包已有的版本：版本 → 包文件(.tgz)的地址
export type Published = Record<string, string>;

// 查询仓库所需的两项操作，测试中以模拟实现替代
export interface Registry {
  versions(name: string): Promise<Published>;    // 一个包已有的版本；没有这个包时为空
  unpack(url: string): Promise<string>;          // 下载一个包文件并解开，返回包内容所在的文件夹
}

// 对镜像仓库的操作和两次查询之间的等待，测试中以模拟实现替代
export interface Mirror {
  versions(name: string): Promise<Published>;    // 镜像里一个包已有的版本；没有这个包时为空
  sync(name: string): Promise<void>;             // 请求镜像同步一个包
  wait(): Promise<void>;
}

// 构建产物里预装的包(按预装列表的顺序，组合包排在它第一个组件的位置)：dir 下每个预装组件一个文件夹，packs 下每个组合包一个文件夹；
// 任一项无法读取包名和版本时抛出异常
export function bundled(dir: string, packs?: string): Bundled[] {
  const packed = new Map<string, Bundled>();
  for (const at of packDirs(packs)) {
    const pkg = readPackage(at);
    if (!pkg) throw new Error(`${path.basename(at)} 的构建产物里没有合格的 package.json，要先 npm run build`);
    const b: Bundled = { ids: packageIds(at), pack: true, dir: at, ...pkg };
    for (const id of b.ids) packed.set(id, b);
  }
  const all = new Set<Bundled>();
  for (const id of readPreinstalled(dir).ids) {
    const inPack = packed.get(id);
    if (inPack) {
      all.add(inPack);
      continue;
    }
    const pkg = readPackage(path.join(dir, id));
    if (!pkg) throw new Error(`${id} 的构建产物里没有合格的 package.json，要先 npm run build`);
    all.add({ ids: [id], pack: false, dir: path.join(dir, id), ...pkg });
  }
  return [...all];
}

// 一个包文件夹的内容的 sha256：全部文件按相对路径(/ 分隔)排序，路径和内容都算进去。
// 最外层的 package.json 不算：它是按程序版本生成的，程序升版本它就变
export function contentHash(dir: string): string {
  const hash = crypto.createHash('sha256');
  const walk = (rel: string): string[] => fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? walk(`${rel}${e.name}/`) : [`${rel}${e.name}`]));
  for (const file of walk('').filter(f => f !== PACKAGE_JSON).sort()) {
    hash.update(`${file}\0`);
    hash.update(fs.readFileSync(path.join(dir, file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

// 一个包文件夹的 package.json 中要求的宿主版本范围；没有时为空串
function hostRange(dir: string): string {
  const pkg: unknown = JSON.parse(fs.readFileSync(path.join(dir, PACKAGE_JSON), 'utf8'));
  const peers = isObject(pkg) ? pkg['peerDependencies'] : undefined;
  const range = isObject(peers) ? peers[SDK_PACKAGE] : undefined;
  return typeof range === 'string' ? range : '';
}

// 仓库里这个版本能否装进当前版本的程序：构建产物的范围是 ^<程序版本>
function installable(published: string, built: string): boolean {
  const program = hostRange(built).replace(/^\^/, '');
  const range = hostRange(published);
  return !program || !range || fitOf(program, range) === 'fits';
}

// 和仓库比：missing 是仓库里还没有这个版本的；changed 是仓库里有这个版本，但内容和构建产物不一样，
// 或要求的宿主版本范围不含当前程序版本(程序升次版本号后，用户卸载该组件便无法从市场装回)的
export async function review(list: readonly Bundled[], registry: Registry): Promise<{ missing: Bundled[]; changed: Bundled[] }> {
  const missing: Bundled[] = [];
  const changed: Bundled[] = [];
  for (const b of list) {
    const url = (await registry.versions(b.name))[b.version];
    if (url === undefined) {
      missing.push(b);
      continue;
    }
    const published = await registry.unpack(url);
    if (contentHash(published) !== contentHash(b.dir) || !installable(published, b.dir)) changed.push(b);
  }
  return { missing, changed };
}

// 使镜像仓库里有 list 的各个版本：缺少的请求同步，等待后再查，最多查 MIRROR_CHECKS 次；返回仍缺少的。
// npm 上刚发布的版本要过几分钟才能取得，在此之前的同步请求取不到它，因此每次查到缺少都重新请求。
// 各个包同时查询、同时请求，镜像没有响应时一次的耗时也不随包数增加；出错的写进日志，留到下一次
export async function syncMirror(list: readonly Bundled[], mirror: Mirror, log: (text: string) => void): Promise<Bundled[]> {
  const failed = (b: Bundled, e: unknown): void => log(`${b.name}：${errorText(e)}`);
  let left = [...list];
  for (let n = 1; ; n++) {
    const found = await Promise.all(left.map(b => mirror.versions(b.name).catch((e: unknown): Published => {
      failed(b, e);
      return {};
    })));
    left = left.filter((b, i) => found[i]?.[b.version] === undefined);
    if (!left.length || n === MIRROR_CHECKS) return left;
    log(`镜像仓库里还没有，请求同步：${titles(left)}`);
    await Promise.all(left.map(b => mirror.sync(b.name).catch((e: unknown) => failed(b, e))));
    await mirror.wait();
  }
}

// 各个包的包名和版本，列给人看
const titles = (list: readonly Bundled[]): string => list.map(b => `${b.name}@${b.version}`).join(' ');

// 一个仓库里一个包已有的版本：包信息里每个版本的 dist.tarball 是包文件的地址；没有这个包时为空
async function publishedVersions(registry: string, name: string): Promise<Published> {
  const res = await fetch(`${registry}/${name.replace('/', '%2f')}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (res.status === 404) return {};
  if (!res.ok) throw new Error(`无法读取 ${name}：http ${res.status}`);
  const raw: unknown = await res.json();
  const versions = isObject(raw) ? raw['versions'] : undefined;
  const out: Published = {};
  for (const [version, info] of Object.entries(isObject(versions) ? versions : {})) {
    const dist = isObject(info) ? info['dist'] : undefined;
    if (isObject(dist) && typeof dist['tarball'] === 'string') out[version] = dist['tarball'];
  }
  return out;
}

// npmmirror 的镜像仓库
const npmMirror: Mirror = {
  versions: name => publishedVersions(MIRROR, name),
  async sync(name) {
    const res = await fetch(`${MIRROR}/-/package/${name}/syncs`, { method: 'PUT', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`无法请求同步：http ${res.status}`);
  },
  wait: () => sleep(MIRROR_WAIT_MS),
};

// npm 仓库；包文件解在 tmp 下，包内容在解出的 package/ 里
function npmRegistry(tmp: string): Registry {
  let n = 0;
  return {
    versions: name => publishedVersions(REGISTRY, name),
    async unpack(url) {
      const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`无法下载 ${url}：http ${res.status}`);
      const dir = path.join(tmp, String(++n));
      fs.mkdirSync(dir);
      const file = path.join(dir, 'package.tgz');
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      execFileSync(systemProgram('tar.exe'), ['-xzf', file, '-C', dir], { windowsHide: true });
      return path.join(dir, 'package');
    },
  };
}

// 使镜像仓库里有 list 的各个版本，返回是否都有；仍缺少的报出来
async function mirrored(list: readonly Bundled[]): Promise<boolean> {
  const left = await syncMirror(list, npmMirror, text => console.log(text));
  if (left.length) console.error(`镜像仓库里仍没有 ${titles(left)}，稍后运行 node scripts/publish-components.ts --sync 再次确认`);
  else console.log(`镜像仓库里有这 ${list.length} 个包的版本`);
  return !left.length;
}

// 发布 list 里的各个版本，返回发布成功的
function publish(list: readonly Bundled[]): Bundled[] {
  fs.mkdirSync(OUT, { recursive: true });
  const done: Bundled[] = [];
  for (const b of list) {
    const file = pack(b.dir, true, OUT);
    // npm 在 Windows 上是 npm.cmd，须经 shell 才能执行；经 shell 时整条命令写成一个字符串
    const r = spawnSync(`npm publish ${JSON.stringify(file)} --access public`, { stdio: 'inherit', shell: true });
    if (r.status === 0) done.push(b);
    else console.error(`${b.name}@${b.version} 发布失败`);
  }
  return done;
}

async function main(args: readonly string[]): Promise<number> {
  const unknown = args.filter(a => !FLAGS.includes(a));
  if (unknown.length) {
    console.error(`不认识的参数 ${unknown.join(' ')}\n用法：node scripts/publish-components.ts [--dry-run | --check | --sync]`);
    return 1;
  }
  const all = bundled(DIR, PACKS);
  if (args.includes('--sync')) return await mirrored(all) ? 0 : 1;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-publish-'));
  try {
    const { missing, changed } = await review(all, npmRegistry(tmp));
    for (const b of changed) console.error(`${b.name} 的内容和 npm 上的 ${b.version} 不一样，或 npm 上的这个版本装不进当前版本的程序：升 ${b.pack ? 'pack.json 和包里各 component.json' : 'component.json'} 的 version`);
    for (const b of missing) console.log(`${b.name}@${b.version} 还没发布`);
    if (!missing.length && !changed.length) console.log('预装组件的版本都已经在 npm 上，内容一致');
    if (args.includes('--dry-run')) return 0;
    if (args.includes('--check')) return missing.length || changed.length ? 1 : 0;
    const done = publish(missing);
    const synced = await mirrored(all.filter(b => !missing.includes(b) || done.includes(b)));
    return done.length === missing.length && !changed.length && synced ? 0 : 1;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (path.resolve(process.argv[1] ?? '') === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(errorText(e));
    return 1;
  });
}

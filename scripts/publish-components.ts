// 把预装组件发到 npm：dist/components/ 下每个预装组件、dist/packs/ 下每个预装的组合包各是一个 npm 包的内容，仓库里还没有这个版本的打成 .tgz 后 npm publish。
// 安装包中包含的每个版本均须预先发布：程序在组件项目中按精确版本引用它们，yarn 无法从仓库获取时，市场无法安装或切换版本。
// 仓库里已经有这个版本的，将其文件与构建产物比对：不一致即表示内容已变更而版本号未提升，报错(同一版本号无法重复发布)。
// 发布之后让镜像仓库(程序默认用的组件来源)同步这些包，镜像里才取得到新版本。
// 用法：node scripts/publish-components.ts            发布还没发布的版本并让镜像同步(要先 npm run build，npm 要已登录或在发版流程里)
//       node scripts/publish-components.ts --dry-run  只列出哪些要发布、哪些内容变了没升版本号
//       node scripts/publish-components.ts --check    只检查：有没发布的版本、有内容变了没升版本号的就报错
//       node scripts/publish-components.ts --sync     只让镜像同步全部预装组件的包

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPackage } from '../src/main/components/preinstalled.ts';
import { readPreinstalled } from '../src/main/components/settings.ts';
import { ComponentStore, packDirs, TAR } from '../src/main/components/store.ts';
import { SDK_PACKAGE } from '../src/shared/market.ts';
import { errorText, isObject } from '../src/shared/util.ts';
import { satisfies } from '../src/shared/version.ts';
import { pack } from './pack-component.ts';

const root = path.resolve(import.meta.dirname, '..');
const DIR = path.join(root, 'dist', 'components');        // 构建好的预装组件
const PACKS = path.join(root, 'dist', 'packs');           // 构建好的预装组合包
const OUT = path.join(root, 'release', 'components');     // 打出的 .tgz
const REGISTRY = 'https://registry.npmjs.org';
const MIRROR_SYNC = 'https://registry-direct.npmmirror.com';   // 镜像仓库接收同步请求的地址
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

// 构建产物里预装的包(按预装列表的顺序，组合包排在它第一个组件的位置)：dir 下每个预装组件一个文件夹，packs 下每个组合包一个文件夹；
// 任一项无法读取包名和版本时抛出异常
export function bundled(dir: string, packs?: string): Bundled[] {
  const packed = new Map<string, Bundled>();
  for (const at of packDirs(packs)) {
    const pkg = readPackage(at);
    if (!pkg) throw new Error(`${path.basename(at)} 的构建产物里没有合格的 package.json，要先 npm run build`);
    const b: Bundled = { ids: ComponentStore.idsIn(at), pack: true, dir: at, ...pkg };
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
  return !program || !range || satisfies(program, range);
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

// 让镜像仓库同步这些包；request 发一个 PUT，返回状态码。返回没请求成功的包名
export async function syncMirror(names: readonly string[], request: (url: string) => Promise<number> = putStatus): Promise<string[]> {
  const failed: string[] = [];
  for (const name of names) {
    const ok = await request(`${MIRROR_SYNC}/-/package/${name}/syncs`).then(status => status >= 200 && status < 300, () => false);
    if (!ok) failed.push(name);
  }
  return failed;
}

// 发一个 PUT 请求，返回状态码
async function putStatus(url: string): Promise<number> {
  return (await fetch(url, { method: 'PUT', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })).status;
}

// npm 仓库：包信息里每个版本的 dist.tarball 是包文件的地址；包文件解在 tmp 下，包内容在解出的 package/ 里
function npmRegistry(tmp: string): Registry {
  let n = 0;
  return {
    async versions(name) {
      const res = await fetch(`${REGISTRY}/${name.replace('/', '%2f')}`, { headers: { accept: 'application/vnd.npm.install-v1+json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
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
    },
    async unpack(url) {
      const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`无法下载 ${url}：http ${res.status}`);
      const dir = path.join(tmp, String(++n));
      fs.mkdirSync(dir);
      const file = path.join(dir, 'package.tgz');
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      execFileSync(TAR, ['-xzf', file, '-C', dir], { windowsHide: true });
      return path.join(dir, 'package');
    },
  };
}

// 让镜像同步并报出没请求成功的；镜像同步失败不视为发布失败
async function sync(list: readonly Bundled[]): Promise<void> {
  const failed = await syncMirror(list.map(b => b.name));
  console.log(`镜像仓库同步：请求了 ${list.length - failed.length} 个包${failed.length ? `，${failed.length} 个没请求成功：${failed.join(' ')}` : ''}`);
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
  if (args.includes('--sync')) {
    await sync(all);
    return 0;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-publish-'));
  try {
    const { missing, changed } = await review(all, npmRegistry(tmp));
    for (const b of changed) console.error(`${b.name} 的内容和 npm 上的 ${b.version} 不一样，或 npm 上的这个版本装不进当前版本的程序：升 ${b.pack ? 'pack.json 和包里各 component.json' : 'component.json'} 的 version`);
    for (const b of missing) console.log(`${b.name}@${b.version} 还没发布`);
    if (!missing.length && !changed.length) console.log('预装组件的版本都已经在 npm 上，内容一致');
    if (args.includes('--dry-run')) return 0;
    if (args.includes('--check')) return missing.length || changed.length ? 1 : 0;
    const done = publish(missing);
    if (done.length) await sync(done);
    return done.length === missing.length && !changed.length ? 0 : 1;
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

// 组件目录：userData/components/。它是一个组件项目，组件是 node_modules/<包名>/ 里的 npm 包(见 yarn.ts)：
// 预装组件(见 preinstalled.ts)和从市场装的都在这里；装 zip 得到的组件在 <id>/ 文件夹里，同 id 时 npm 包优先；
// 开发者模式下另外读登记的文件夹，同 id 时文件夹里的优先。从源码运行时预装组件直接读构建产物，优先于已安装的 npm 包。
// 一个包文件夹是一个组件(根目录有 component.json)，或一个组合包(根目录有 pack.json，各组件在子文件夹里；见 loadPackage)。

import fs from 'node:fs';
import path from 'node:path';
import { everyServices } from '../../shared/manifest.ts';
import type { PackInfo } from '../../shared/public/components.ts';
import type { Log } from '../logs.ts';
import { insideDir } from '../paths.ts';
import {
  isPack, loadComponent, loadPackage, NO_PACK_HERE, packDirs, packName, withoutSession,
  type Installed, type InstallSource, type LoadedPackage, type PackageContent,
} from './package.ts';
import { readPreinstalled } from './settings.ts';

export interface ComponentStoreDeps {
  dir: string;           // 组件目录
  preinstalled: string;  // 预装组件(构建产物，每个一个 <id>/ 文件夹)，含 preinstalled.json 列出的顺序和分组
  packs?: string;        // 预装的组合包(构建产物，每个一个文件夹)
  workspace?: boolean;   // 从源码运行：预装组件不装进组件项目，直接读 preinstalled、packs 下的文件夹，构建后的改动下次启动就生效
  // 只在这次运行加载的组件文件夹(开发用的显示方)：不放入组件目录，始终启用、排在全部组件之前，不出现在组件列表和应用信息里
  extra?: readonly string[];
  log: Log;
}

// 不能加载的一个包文件夹
export interface BrokenPackage {
  folder: string;
  name: string;          // 包名(npm 包)，其他来源是文件夹名
  errors: string[];
  source: InstallSource;
}

const NODE_MODULES = 'node_modules';   // 组件目录下 npm 包所在的文件夹

// 读一个只能放单个组件的文件夹；id 有值时组件的 id 须与它一致
function loadSingle(dir: string, id?: string): LoadedPackage {
  const r = loadComponent(dir);
  if (!r.ok) return r;
  const own = r.item.manifest.id;
  return id === undefined || own === id ? { ok: true, items: [r.item], pack: null } : { ok: false, errors: [`文件夹名和 id ${own} 不一致`] };
}

export class ComponentStore {
  private readonly deps: ComponentStoreDeps;
  private list: Installed[] = [];
  private byId = new Map<string, Installed>();   // list 按 id 查
  private bad: BrokenPackage[] = [];
  private packList: PackInfo[] = [];
  // 组件 id → 组件目录里的各份(zip 装的文件夹、npm 包)，被其他来源取代的也在内
  private held = new Map<string, Installed[]>();

  constructor(deps: ComponentStoreDeps) {
    this.deps = deps;
    fs.mkdirSync(deps.dir, { recursive: true });
  }

  // 装着的组件(不含只在这次运行加载的)
  get all(): readonly Installed[] {
    return withoutSession(this.list);
  }

  // 装着的组件，加上只在这次运行加载的
  get loaded(): readonly Installed[] {
    return this.list;
  }

  // 装着的一个组件；没装时为 undefined
  get(id: string): Installed | undefined {
    return this.byId.get(id);
  }

  // 不能加载的包文件夹，按读取的次序
  get broken(): readonly BrokenPackage[] {
    return this.bad;
  }

  // 装着的组合包；ids 只有列表里算这个包的组件(不含被其他来源覆盖的组件)
  get packs(): readonly PackInfo[] {
    return this.packList;
  }

  // ids 里已经由组件目录里的文件夹(zip 装的)或 npm 包 except 以外的包提供的
  taken(ids: readonly string[], except: string): string[] {
    return ids.filter(id => this.held.get(id)?.some(({ source }) => source.kind !== 'npm' || source.name !== except));
  }

  // ids 里已经由 npm 包 except 以外的 npm 组合包提供的
  packed(ids: readonly string[], except: string): string[] {
    return ids.filter(id => this.packOf(id, except) !== undefined);
  }

  // 提供组件 id 的 npm 组合包(except 以外的)的包名；没有时为 undefined
  packOf(id: string, except?: string): string | undefined {
    return this.held.get(id)?.find(c => c.pack !== undefined && c.pack !== except)?.pack;
  }

  // 预装组件的 id(按默认顺序)
  preinstalledIds(): string[] {
    return readPreinstalled(this.deps.preinstalled).ids;
  }

  // 扫描各来源，按优先级从低到高读取：组件目录里的文件夹、npm 包、预装的构建产物(从源码运行时)、开发文件夹、
  // 只在这次运行加载的。同一 id 取后读取的一份；不合格的包里的组件一个都不加载，也不取代先读取的
  scan(devDirs: readonly string[], npm: Readonly<Record<string, string>> = {}): void {
    const byId = new Map<string, Installed>();
    const bad: BrokenPackage[] = [];
    const held = new Map<string, Installed[]>();
    const packs: { name: string; pack: NonNullable<PackageContent['pack']>; items: Installed[] }[] = [];
    // 登记从文件夹 dir 读取的包，返回其中的组件；不合格时记录错误，返回空列表
    const put = (dir: string, source: InstallSource, r: LoadedPackage): Installed[] => {
      if (!r.ok) {
        const name = source.kind === 'npm' ? source.name : path.basename(dir);
        this.deps.log(`${name} cannot load: ${r.errors.join('; ')}`, 'error');
        // 构建产物和只在这次运行加载的不由用户安装，仅记录日志
        if (source.kind !== 'built' && source.kind !== 'session') bad.push({ folder: dir, name, errors: r.errors, source });
        return [];
      }
      const items = r.items.map((item): Installed => ({ ...item, source }));
      if (r.pack) {
        const name = source.kind === 'npm' ? source.name : packName(dir);
        for (const item of items) item.pack = name;
        packs.push({ name, pack: r.pack, items });
      }
      for (const item of items) {
        const { id } = item.manifest;
        byId.set(id, item);
        if (source.kind === 'zip' || source.kind === 'npm') held.set(id, [...held.get(id) ?? [], item]);
      }
      return items;
    };
    for (const name of fs.readdirSync(this.deps.dir)) {
      const dir = path.join(this.deps.dir, name);
      if (name.startsWith('.') || name === NODE_MODULES || !fs.statSync(dir).isDirectory()) continue;
      put(dir, { kind: 'zip' }, isPack(dir) ? { ok: false, errors: [NO_PACK_HERE] } : loadSingle(dir, name));
    }
    for (const name of Object.keys(npm)) {
      const dir = path.join(this.deps.dir, NODE_MODULES, ...name.split('/'));
      put(dir, { kind: 'npm', name }, loadPackage(dir));
    }
    if (this.deps.workspace) {
      const packed = new Set(packDirs(this.deps.packs).flatMap(dir => put(dir, { kind: 'built' }, loadPackage(dir))).map(c => c.manifest.id));
      for (const id of this.preinstalledIds()) {
        if (packed.has(id)) continue;
        const dir = path.join(this.deps.preinstalled, id);
        put(dir, { kind: 'built' }, loadSingle(dir, id));
      }
    }
    for (const dir of devDirs) put(dir, { kind: 'dev', root: dir }, loadPackage(dir));
    for (const dir of this.deps.extra ?? []) put(dir, { kind: 'session' }, loadSingle(dir));
    // 各组合包里未被其他来源覆盖的组件；同一标识读取到多份时信息以后读取的一份为准，组件合并
    const infos = new Map<string, PackInfo>();
    for (const { name, pack, items } of packs) {
      const ids = items.filter(item => byId.get(item.manifest.id) === item).map(item => item.manifest.id);
      const first = ids[0];
      if (first === undefined) continue;
      const earlier = infos.get(name);
      const { name: title, description, version, license } = pack.manifest;
      const main = pack.main !== null && ids.includes(pack.main) ? pack.main : earlier?.main ?? null;
      infos.set(name, {
        name, title, ...(description === undefined ? {} : { description }), version, ...(license === undefined ? {} : { license }),
        main,
        ids: [...ids, ...earlier?.ids ?? []],
        lead: main ?? first,
      });
    }
    this.list = [...byId.values()];
    this.byId = byId;
    this.bad = bad;
    this.held = held;
    this.packList = [...infos.values()];
    const every = everyServices(this.list.map(c => c.manifest));
    for (const { manifest: m } of this.list) {
      for (const d of m.settings) {
        if (d.type === 'provider' && every.has(d.service)) this.deps.log(`setting ${d.key} selects a provider of ${d.service}, but all its providers are used`, 'error', m.id);
      }
    }
  }

  // fox://component/<id>/<路径> → 文件；越出组件目录时为 null
  resolve(id: string, rel: string): string | null {
    const c = this.byId.get(id);
    return c ? insideDir(c.dir, rel) : null;
  }
}

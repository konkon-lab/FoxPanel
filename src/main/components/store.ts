// 组件目录：userData/components/。它是一个组件项目，组件是 node_modules/<包名>/ 里的 npm 包(见 project.ts)：
// 预装组件(见 preinstalled.ts)和从市场装的都在这里；装 zip 得到的组件在 <id>/ 文件夹里，同 id 时 npm 包优先；
// 开发者模式下另外读登记的文件夹，同 id 时文件夹里的优先。从源码运行时预装组件直接读构建产物，优先于已安装的 npm 包。
// 一个包文件夹是一个组件(根目录有 component.json)，或一个组合包(根目录有 pack.json，各组件在子文件夹里；见 loadPackage)。

import fs from 'node:fs';
import path from 'node:path';
import { isGroup, rewrite } from '../../shared/groups.ts';
import { everyServices } from '../../shared/manifest.ts';
import { isPackName } from '../../shared/market.ts';
import type { GroupItem, PackInfo, UnusablePackage } from '../../shared/public/components.ts';
import type { Log } from '../logs.ts';
import { insideDir } from '../paths.ts';
import {
  loadNamed, loadPackage, packDirs, packName, unusableOf, withoutSession,
  type Installed, type InstallSource, type LoadedPackage, type PackContent,
} from './package.ts';
import { NODE_MODULES, type ComponentProject } from './project.ts';
import { reasonLog } from './sdk-range.ts';
import { readPreinstalled } from './settings.ts';

export interface ComponentStoreDeps {
  version: string;       // 程序版本；清单的 sdk 不含它的包不能使用
  project: ComponentProject;   // 组件项目，它的文件夹即组件目录
  preinstalled: string;  // 预装组件(构建产物，每个一个 <id>/ 文件夹)，含 preinstalled.json 列出的顺序和分组
  packs: string;         // 预装的组合包(构建产物，每个一个文件夹)
  workspace: boolean;    // 从源码运行：预装组件不装进组件项目，直接读 preinstalled、packs 下的文件夹，构建后的改动下次启动就生效
  // 只在这次运行加载的组件文件夹(开发用的显示方)：不放入组件目录，始终启用、排在全部组件之前，不出现在组件列表和应用信息里
  extra: readonly string[];
  log: Log;
}

// 不能使用的一个包文件夹
export interface UnusableFolder extends UnusablePackage {
  folder: string;
  source: InstallSource;
}

export class ComponentStore {
  private readonly deps: ComponentStoreDeps;
  private list: Installed[] = [];
  private byId = new Map<string, Installed>();   // list 按 id 查
  private bad: UnusableFolder[] = [];
  private packList: PackInfo[] = [];
  // 组件 id → 组件目录里的各份(zip 装的文件夹、npm 包)，被其他来源取代的也在内
  private held = new Map<string, Installed[]>();

  constructor(deps: ComponentStoreDeps) {
    this.deps = deps;
    fs.mkdirSync(deps.project.dir, { recursive: true });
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

  // 不能使用的包文件夹，按读取的次序
  get unusable(): readonly UnusableFolder[] {
    return this.bad;
  }

  // 组件 id 已安装，不论能否使用；不能使用的包按能读出的 id 计
  has(id: string): boolean {
    return this.all.some(c => c.manifest.id === id) || this.bad.some(u => u.ids.includes(id));
  }

  // npm 包 name 里的组件的 id：在用的来自该包的，包不能使用时是全部成员
  packageIds(name: string): string[] {
    const from = ({ source }: { source: InstallSource }): boolean => source.kind === 'npm' && source.name === name;
    return [...this.all.filter(from).map(c => c.manifest.id), ...this.bad.filter(from).flatMap(u => u.ids)];
  }

  // 装着的组合包；ids 只有列表里算这个包的组件(不含被其他来源覆盖的组件)
  get packs(): readonly PackInfo[] {
    return this.packList;
  }

  // npm 包 name 里的组件 ids 中已由别的来源安装、使该包不能安装的：组合包看其他 npm 包和组件目录里的文件夹(zip 装的)，
  // 组件包只看其他 npm 组合包
  duplicates(name: string, ids: readonly string[]): string[] {
    if (!isPackName(name)) return ids.filter(id => this.packOf(id, name) !== undefined);
    return ids.filter(id => this.held.get(id)?.some(({ source }) => source.kind !== 'npm' || source.name !== name));
  }

  // 提供组件 id 的 npm 组合包(except 以外的)的包名；没有时为 undefined
  packOf(id: string, except?: string): string | undefined {
    return this.held.get(id)?.find(c => c.pack !== undefined && c.pack !== except)?.pack;
  }

  // 预装组件的 id(按默认顺序)
  preinstalledIds(): string[] {
    return readPreinstalled(this.deps.preinstalled).ids;
  }

  // 预装列表的分组树，只含装着的组件
  preinstalledGroups(): GroupItem[] {
    return rewrite(readPreinstalled(this.deps.preinstalled).groups, list => list.filter(it => isGroup(it) || this.byId.has(it)));
  }

  // 扫描各来源，按优先级从低到高读取：组件目录里的文件夹、npm 包(npm 是依赖清单：包名 → 版本范围)、预装的构建产物(从源码运行时)、
  // 开发文件夹、只在这次运行加载的。同一 id 取后读取的一份；不能使用的包里的组件一个都不加载，也不取代先读取的
  scan(devDirs: readonly string[], npm: Readonly<Record<string, string>>): void {
    const { version, project } = this.deps;
    const byId = new Map<string, Installed>();
    const bad: UnusableFolder[] = [];
    const held = new Map<string, Installed[]>();
    const built = new Set<string>();   // 构建产物提供的组件 id
    const packs: { name: string; pack: PackContent['pack']; items: Installed[] }[] = [];
    // 包的称呼：npm 包是包名，其余是文件夹名
    const nameOf = (dir: string, source: InstallSource): string => (source.kind === 'npm' ? source.name : path.basename(dir));
    // 登记从文件夹 dir 读取的包，返回其中的组件；不能使用时返回空列表
    const put = (dir: string, source: InstallSource, r: LoadedPackage): Installed[] => {
      if (!r.ok) {
        bad.push({ ...unusableOf(r, nameOf(dir, source)), folder: dir, source });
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
        if (source.kind === 'built') built.add(id);
      }
      return items;
    };
    for (const name of fs.readdirSync(project.dir)) {
      const dir = path.join(project.dir, name);
      if (name.startsWith('.') || name === NODE_MODULES || !fs.statSync(dir).isDirectory()) continue;
      put(dir, { kind: 'zip' }, loadNamed(dir, name, version));
    }
    for (const name of Object.keys(npm)) {
      const dir = project.folderOf(name);
      put(dir, { kind: 'npm', name }, loadPackage(dir, version));
    }
    if (this.deps.workspace) {
      const packed = new Set(packDirs(this.deps.packs).flatMap(dir => put(dir, { kind: 'built' }, loadPackage(dir, version))).map(c => c.manifest.id));
      for (const id of this.preinstalledIds()) {
        if (packed.has(id)) continue;
        const dir = path.join(this.deps.preinstalled, id);
        put(dir, { kind: 'built' }, loadNamed(dir, id, version));
      }
    }
    for (const dir of devDirs) put(dir, { kind: 'dev', root: dir }, loadPackage(dir, version));
    for (const dir of this.deps.extra) put(dir, { kind: 'session' }, loadPackage(dir, version));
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
    // 从源码运行时，安装版装进组件项目的预装包由构建产物取代，不能使用时也不列出、不记录
    const issues = bad.filter(({ source, ids }) => source.kind !== 'npm' || !ids.length || !ids.every(id => built.has(id)));
    for (const { folder, source, reason } of issues) this.deps.log(`${nameOf(folder, source)} cannot be used: ${reasonLog(reason)}`, 'error');
    this.list = [...byId.values()];
    this.byId = byId;
    // 构建产物和只在这次运行加载的不由用户安装，仅记录日志
    this.bad = issues.filter(({ source }) => source.kind !== 'built' && source.kind !== 'session');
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

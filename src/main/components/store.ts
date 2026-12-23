// 组件目录：userData/components/。它是一个组件项目，组件是 node_modules/<包名>/ 里的 npm 包(见 yarn.ts)：
// 预装组件(见 preinstalled.ts)和从市场装的都在这里；装 zip 得到的组件在 <id>/ 文件夹里，同 id 时 npm 包优先；
// 开发者模式下另外读登记的文件夹，同 id 时文件夹里的优先。从源码运行时预装组件直接读构建产物，优先于已安装的 npm 包。
// 一个包文件夹是一个组件(根目录有 component.json)，或一个组合包(根目录有 pack.json，各组件在子文件夹里；见 loadPackage)。

import fs from 'node:fs';
import path from 'node:path';
import { everyServices } from '../../shared/manifest.ts';
import type { BrokenComponent, PackInfo } from '../../shared/public/components.ts';
import type { Log } from '../logs.ts';
import { insideDir } from '../paths.ts';
import { isPack, loadComponent, loadPackage, NO_PACK_HERE, packDirs, packName, type Installed, type PackageContent } from './package.ts';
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

const NODE_MODULES = 'node_modules';   // 组件目录下 npm 包所在的文件夹

export class ComponentStore {
  private readonly deps: ComponentStoreDeps;
  private list: Installed[] = [];
  private byId = new Map<string, Installed>();   // list 按 id 查
  private bad: BrokenComponent[] = [];
  private packList: PackInfo[] = [];
  // 组件 id → 组件目录里提供它的来源：npm 包名，文件夹(zip 装的)是空串；被其他来源覆盖的也一并记录
  private held = new Map<string, string[]>();
  private npmPacks = new Set<string>();   // 组件项目里是组合包的 npm 包的包名

  constructor(deps: ComponentStoreDeps) {
    this.deps = deps;
    fs.mkdirSync(deps.dir, { recursive: true });
  }

  // 装着的组件(不含只在这次运行加载的)
  get all(): readonly Installed[] {
    return this.list.filter(c => !c.extra);
  }

  // 装着的组件，加上只在这次运行加载的
  get loaded(): readonly Installed[] {
    return this.list;
  }

  // 装着的一个组件；没装时为 undefined
  get(id: string): Installed | undefined {
    return this.byId.get(id);
  }

  get broken(): readonly BrokenComponent[] {
    return this.bad;
  }

  // 装着的组合包；ids 只有列表里算这个包的组件(不含被其他来源覆盖的组件)
  get packs(): readonly PackInfo[] {
    return this.packList;
  }

  // ids 里已经由组件目录里的文件夹(zip 装的)或 npm 包 except 以外的包提供的
  taken(ids: readonly string[], except: string): string[] {
    return ids.filter(id => this.held.get(id)?.some(source => source !== except));
  }

  // ids 里已经由 npm 包 except 以外的 npm 组合包提供的
  packed(ids: readonly string[], except: string): string[] {
    return ids.filter(id => this.packOf(id, except) !== undefined);
  }

  // 提供组件 id 的 npm 组合包(except 以外的)的包名；没有时为 undefined
  packOf(id: string, except = ''): string | undefined {
    return this.held.get(id)?.find(source => source !== except && this.npmPacks.has(source));
  }

  // 预装组件的 id(按默认顺序)
  preinstalledIds(): string[] {
    return readPreinstalled(this.deps.preinstalled).ids;
  }

  // 扫描组件目录、预装的构建产物(从源码运行时)、npm 包和开发文件夹；组件目录里文件夹名要和 id 一致。
  // 同一 id 后读取的覆盖先读取的，仅构建产物不被 npm 包覆盖。不合格的组合包里的组件一个都不加载
  scan(devDirs: readonly string[], npm: Readonly<Record<string, string>> = {}): void {
    const byId = new Map<string, Installed>();
    const bad: BrokenComponent[] = [];
    const held = new Map<string, string[]>();
    const npmPacks = new Set<string>();
    const packs: { name: string; pack: NonNullable<PackageContent['pack']>; items: Installed[] }[] = [];
    // 一个包文件夹里读到的组件放进表里；name 是组合包的标识，mark 是这个来源的标记
    const put = (content: PackageContent, name: string, mark: Pick<Installed, 'npm' | 'workspace'>): void => {
      const items = content.items.map((item): Installed => ({ ...item, ...mark, ...(content.pack ? { pack: name } : {}) }));
      for (const item of items) {
        if (mark.npm === undefined || !byId.get(item.manifest.id)?.workspace) byId.set(item.manifest.id, item);
      }
      if (content.pack) packs.push({ name, pack: content.pack, items });
    };
    for (const name of fs.readdirSync(this.deps.dir)) {
      const dir = path.join(this.deps.dir, name);
      if (name.startsWith('.') || name === NODE_MODULES || !fs.statSync(dir).isDirectory()) continue;
      const r: ReturnType<typeof loadComponent> = isPack(dir) ? { ok: false, errors: [NO_PACK_HERE] } : loadComponent(dir, false);
      if (!r.ok) bad.push({ folder: dir, name, errors: r.errors, dev: false });
      else if (r.item.manifest.id !== name) bad.push({ folder: dir, name, errors: [`文件夹名和 id ${r.item.manifest.id} 不一致`], dev: false });
      else {
        byId.set(name, r.item);
        held.set(name, ['']);
      }
    }
    if (this.deps.workspace) {
      const packed = new Set<string>();
      for (const dir of packDirs(this.deps.packs)) {
        const r = loadPackage(dir, false);
        if (!r.ok) {
          this.deps.log(`${path.basename(dir)} cannot load: ${r.errors.join('; ')}`, 'error');
          continue;
        }
        put(r, packName(dir), { workspace: true });
        for (const item of r.items) packed.add(item.manifest.id);
      }
      for (const id of this.preinstalledIds()) {
        if (packed.has(id)) continue;
        const r = loadComponent(path.join(this.deps.preinstalled, id), false);
        if (r.ok && r.item.manifest.id === id) byId.set(id, { ...r.item, workspace: true });
        else this.deps.log(`${id} cannot load: ${r.ok ? 'folder name and id differ' : r.errors.join('; ')}`, 'error');
      }
    }
    for (const pkg of Object.keys(npm)) {
      const dir = path.join(this.deps.dir, NODE_MODULES, ...pkg.split('/'));
      const r = loadPackage(dir, false);
      if (!r.ok) {
        bad.push({ folder: dir, name: pkg, errors: r.errors, dev: false });
        continue;
      }
      for (const item of r.items) held.set(item.manifest.id, [...held.get(item.manifest.id) ?? [], pkg]);
      if (r.pack) npmPacks.add(pkg);
      put(r, pkg, { npm: pkg });
    }
    for (const dir of devDirs) {
      const r = loadPackage(dir, true);
      if (r.ok) put(r, packName(dir), {});
      else bad.push({ folder: dir, name: path.basename(dir), errors: r.errors, dev: true });
    }
    for (const b of bad) this.deps.log(`${b.name} cannot load: ${b.errors.join('; ')}`, 'error');
    for (const dir of this.deps.extra ?? []) {
      const r = loadComponent(dir, false);
      if (r.ok) byId.set(r.item.manifest.id, { ...r.item, extra: true });
      else this.deps.log(`${path.basename(dir)} cannot load: ${r.errors.join('; ')}`, 'error');
    }
    // 各组合包里未被其他来源覆盖的组件；同一标识读取到多份时以后读取的信息为准，组件合并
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
    this.npmPacks = npmPacks;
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

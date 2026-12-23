// 组件目录：userData/components/。它是一个组件项目，组件是 node_modules/<包名>/ 里的 npm 包(见 yarn.ts)：
// 预装组件(见 preinstalled.ts)和从市场装的都在这里；装 zip 得到的组件在 <id>/ 文件夹里，同 id 时 npm 包优先；
// 开发者模式下另外读登记的文件夹，同 id 时文件夹里的优先。从源码运行时预装组件直接读构建产物，优先于已安装的 npm 包。
// 一个包文件夹是一个组件(根目录有 component.json)，或一个组合包(根目录有 pack.json，各组件在子文件夹里；见 loadPackage)。
// 按设置里的开关和顺序给出各种页面和组件进程要加载的组件。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { everyServices, isComponentId, needsOf, shapeOf, singleKey, singleSlots, type ComponentShape, type Manifest, type Text } from '../../shared/manifest.ts';
import type { BrokenComponent, ComponentPreview, ComponentRow, ComponentSettings, Log, PackInfo } from '../../shared/types.ts';
import { errorText } from '../../shared/util.ts';
import { insideDir } from '../paths.ts';
import { Active, inOrder } from './active.ts';
import { isPack, loadComponent, loadPackage, MANIFEST, missingFiles, NO_PACK_HERE, packDirs, packName, readManifest, TAR, type Installed, type PackageContent } from './package.ts';
import { componentUrl, secretsOf } from './plans.ts';
import { configOf, isPick, readPreinstalled, sortByOrder } from './settings.ts';

export interface ComponentStoreDeps {
  dir: string;           // 组件目录
  preinstalled: string;  // 预装组件(构建产物，每个一个 <id>/ 文件夹)，含 preinstalled.json 列出的顺序和分组
  packs?: string;        // 预装的组合包(构建产物，每个一个文件夹)
  workspace?: boolean;   // 从源码运行：预装组件不装进组件项目，直接读 preinstalled、packs 下的文件夹，构建后的改动下次启动就生效
  // 只在这次运行加载的组件文件夹(开发用的显示方)：不放入组件目录，始终启用、排在全部组件之前，不出现在组件列表和应用信息里
  extra?: readonly string[];
  log: Log;
}

const STAGING = '.staging';            // 组件目录下存放待确认 zip 解压内容的文件夹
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
  private staged: { root: string; manifest: Manifest } | null = null;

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
  private packOf(id: string, except = ''): string | undefined {
    return this.held.get(id)?.find(source => source !== except && this.npmPacks.has(source));
  }

  // 组件 id 由装着的 npm 组合包提供时抛出异常：这样的组件不能再以 zip 装一份
  private refusePacked(id: string): void {
    const pack = this.packOf(id);
    if (pack !== undefined) throw new Error(`${id} 属于已安装的组合包 ${pack}，不能以 zip 安装；需先卸载该组合包`);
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

  // 组件页里显示的提供某个服务的组件：正在提供着的(不止一个时取最前者)；没有时依次取选用记录中的、已启用的、已安装的，按设置顺序
  private provider(name: string, a: Active): Installed | null {
    const [first] = a.effective(name);
    if (first) return first;
    const s = a.settings;
    const all = inOrder(this.list.filter(c => c.manifest.provides?.includes(name)), s.order);
    return all.find(c => c.manifest.id === s.chosen[name]) ?? all.find(c => !s.off.includes(c.manifest.id)) ?? all[0] ?? null;
  }

  // 一个组件必需的服务：服务名、提供它的组件 id、它是否生效着
  private services(m: Manifest, a: Active): { name: string; id: string | null; on: boolean }[] {
    return needsOf(m).map(name => {
      const p = this.provider(name, a);
      return { name, id: p?.manifest.id ?? null, on: p !== null && a.effective(name).includes(p) };
    });
  }

  // 组件列表里 provider 设置项的值：只在这次运行加载的组件不能选，不显示
  private listedPicks(m: Manifest, a: Active): Record<string, string> {
    return Object.fromEntries(m.settings.flatMap(d => (d.type === 'provider' ? [[d.key, a.selected(d.service, m.id)]] : [])));
  }

  // 一个组件选用的组件：清单里每个 provider 设置项一条，服务名、选中的组件 id(没选、值不是能选的组件(见 isPick)时为 null)、
  // 它是否在用；config = 这个组件的设置
  private picks(m: Manifest, config: Readonly<Record<string, unknown>>, a: Active): { name: string; id: string | null; on: boolean }[] {
    return m.settings.flatMap(d => {
      if (d.type !== 'provider') return [];
      const id = String(config[d.key] ?? '');
      const c = a.get(id);
      const chosen = c !== undefined && isPick(c, d.service, m.id);
      return [{ name: d.service, id: chosen ? id : null, on: chosen && a.has(id) }];
    });
  }

  // 部件挂进的插槽、数据给的服务的名字：由声明该扩展点的组件命名(面板清单 panel.slots 里的 name、服务提供者清单的 accepts)，
  // 多个组件均有命名时取设置顺序最前者；均未命名时为 undefined
  private labelOf(shape: ComponentShape, s: ComponentSettings): Text | undefined {
    const { form, of } = shape;
    if (of === undefined) return undefined;
    for (const { manifest: m } of sortByOrder(this.all, s.order)) {
      const text = form === 'part' ? m.panel?.names[of] : form === 'data' ? m.accepts?.[of] : undefined;
      if (text !== undefined) return text;
    }
    return undefined;
  }

  // 组件管理里的列表，按设置顺序
  rows(s: ComponentSettings, secretSet: (id: string, key: string) => boolean, secretHint: (id: string, key: string) => string = () => ''): ComponentRow[] {
    const a = new Active(this.list, s);
    const singles = singleSlots(this.list.map(c => c.manifest));
    return sortByOrder(this.all, s.order).map(({ dir, manifest: m, dev, npm, pack, code }) => {
      const secrets = secretsOf(m.id, m.settings);
      const shape = shapeOf(m);
      const label = this.labelOf(shape, s);
      const single = singleKey(m, singles);
      const row: ComponentRow = {
        id: m.id, ...shape, ...(label === undefined ? {} : { label }), ...(single === null ? {} : { single }), name: m.name, version: m.version, author: m.author, license: m.license, folder: dir,
        active: a.has(m.id), on: !s.off.includes(m.id), code, dev,
        settings: m.settings, sections: m.sections, config: { ...configOf(m, s), ...this.listedPicks(m, a) },
        secrets: Object.fromEntries(secrets.map(x => [x.key, secretSet(...x.at)])),
        secretHints: Object.fromEntries(secrets.map(x => [x.key, secretHint(...x.at)])),
      };
      if (npm) row.npm = npm;
      if (pack !== undefined) row.pack = pack;
      if (m.description !== undefined) row.description = m.description;
      if (m.icon) row.icon = componentUrl(m.id, m.icon);
      if (m.contributes) row.contributes = m.contributes;
      if (m.repository) row.repository = m.repository;
      if (m.bugs) row.bugs = m.bugs;
      if (m.provides) row.provides = m.provides;
      if (m.provides?.length) {
        row.serves = m.provides.map(name => ({
          name, serving: a.effective(name).some(c => c.manifest.id === m.id),
          rivals: a.list.filter(c => c.manifest.id !== m.id && c.manifest.provides?.includes(name)).length,
        }));
      }
      const requires = this.services(m, a);
      if (requires.length) row.requires = requires;
      const picks = this.picks(m, row.config, a);
      if (picks.length) row.picks = picks;
      return row;
    });
  }

  // fox://component/<id>/<路径> → 文件；越出组件目录时为 null
  resolve(id: string, rel: string): string | null {
    const c = this.byId.get(id);
    return c ? insideDir(c.dir, rel) : null;
  }

  // 解压 .zip 并检查，确认后安装；component.json 可以在最外层或唯一的子文件夹里。
  // 组合包不支持以此方式安装；id 属于装着的 npm 组合包的组件也不能
  stage(zip: string): ComponentPreview {
    this.discard();
    const tmp = path.join(this.deps.dir, STAGING);
    try {
      fs.mkdirSync(tmp, { recursive: true });
      execFileSync(TAR, ['-xf', zip, '-C', tmp], { windowsHide: true });
      let root = tmp;
      if (isPack(root)) throw new Error(NO_PACK_HERE);
      if (!fs.existsSync(path.join(root, MANIFEST))) {
        const [sub, ...more] = fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory());
        if (sub && !more.length && isPack(path.join(root, sub.name))) throw new Error(NO_PACK_HERE);
        if (!sub || more.length || !fs.existsSync(path.join(root, sub.name, MANIFEST))) throw new Error(`包里没有 ${MANIFEST}`);
        root = path.join(root, sub.name);
      }
      const r = loadComponent(root, false);
      if (!r.ok) throw new Error(r.errors.join('；'));
      const m = r.item.manifest;
      this.refusePacked(m.id);
      const [missing] = missingFiles(m, root);
      if (missing !== undefined) throw new Error(missing);
      const old = readManifest(path.join(this.deps.dir, m.id));
      this.staged = { root, manifest: m };
      return { ok: true, manifest: m, code: r.item.code, replaces: old.ok ? old.manifest.version : null };
    } catch (e) {
      this.discard();
      return { ok: false, error: errorText(e) };
    }
  }

  // 已选择、待确认的组件 id
  get stagedId(): string | null {
    return this.staged?.manifest.id ?? null;
  }

  discard(): void {
    this.staged = null;
    fs.rmSync(path.join(this.deps.dir, STAGING), { recursive: true, force: true });
  }

  // 安装已选择的组件：删除同 id 的旧版本；返回已安装组件的清单。id 属于装着的 npm 组合包时不装
  install(): Manifest {
    const s = this.staged;
    if (!s) throw new Error('尚未选择组件');
    try {
      this.refusePacked(s.manifest.id);
      const dest = path.join(this.deps.dir, s.manifest.id);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(s.root, dest, { recursive: true });
      return s.manifest;
    } finally {
      this.discard();
    }
  }

  // 卸载组件目录里的组件(不动开发文件夹和 npm 包)；id 格式无效时不构造路径
  remove(id: string): void {
    if (!isComponentId(id)) throw new Error('组件不存在');
    const dir = path.join(this.deps.dir, id);
    if (!readManifest(dir).ok && !this.bad.some(b => b.folder === dir)) throw new Error('组件不存在');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 删掉组件目录里一个不能加载的文件夹
  removeBroken(folder: string): void {
    const b = this.bad.find(x => x.folder === folder && !x.dev);
    if (!b) throw new Error('文件夹不存在');
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// 组件目录：userData/components/。它是一个组件项目，组件是 node_modules/<包名>/ 里的 npm 包(见 yarn.ts)：
// 预装组件(见 preinstalled.ts)和从市场装的都在这里；装 zip 得到的组件在 <id>/ 文件夹里，同 id 时 npm 包优先；
// 开发者模式下另外读登记的文件夹，同 id 时文件夹里的优先。从源码运行时预装组件直接读构建产物，优先于已安装的 npm 包。
// 一个包文件夹是一个组件(根目录有 component.json)，或一个组合包(根目录有 pack.json，各组件在子文件夹里；见 loadPackage)。
// 按设置里的开关和顺序给出各种页面和组件进程要加载的组件。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ENTRIES, entryFile, LISTED_ENTRIES } from '../../shared/entries.ts';
import { everyServices, isComponentId, isInnerPath, needsOf, ownerKey, parseManifest, shapeOf, singleKey, singleSlots, wantsOf, type ComponentShape, type Manifest, type SettingDef, type Text } from '../../shared/manifest.ts';
import type { AppInfo } from '../../shared/host-protocol.ts';
import { PACK_FILE, packMembers, parsePack, type PackManifest } from '../../shared/pack.ts';
import type { BrokenComponent, CanvasPlan, CodeComponent, ComponentPreview, ComponentRow, ComponentSettings, Log, MediaPlan, PackInfo, PageComponent, PanelInfo, PanelPlan } from '../../shared/types.ts';
import { errorText, isObject } from '../../shared/util.ts';
import type { XrFragment } from '../../shared/xr-thread.ts';
import { configOf, isPick, readPreinstalled, secretKey, sortByOrder } from './settings.ts';

export interface Installed {
  dir: string;
  manifest: Manifest;
  dev: boolean;
  code: boolean;         // 带代码(见 hasCode)
  extra?: true;          // 只在这次运行加载的(见 ComponentStoreDeps.extra)
  npm?: string;          // npm 包：包名
  workspace?: true;      // 直接读的构建产物(见 ComponentStoreDeps.workspace)
  pack?: string;         // 属于组合包：包的标识(见 PackInfo.name)；dir 是包文件夹里的子文件夹
  data?: unknown;        // 读好的数据文件(清单的 data；格式由画它的服务校验)
}

// 从一个包文件夹读取的内容：一个组件，或组合包里的全部组件(按 pack.json 的顺序)
export interface PackageContent {
  items: Installed[];
  pack: { manifest: PackManifest; main: string | null } | null;   // 组合包的 pack.json 和主组件的 id；不是组合包时为 null
}

// 一个 secret 设置项：设置的 key 和它在 SecretStore 里的位置
export interface SecretRef {
  key: string;
  at: [string, string];
}

// 一份设置：config 不含 secret，secrets 列出要填进 config 的
export interface SettingsPart {
  config: Record<string, unknown>;
  secrets: SecretRef[];
}

// 组件进程要加载的一个组件：config、secrets 是它自己的设置，
// exposed 是清单 requires 的服务交出的设置(服务名 → 对应的设置；生效的提供者一项都没写 expose 的服务名不在里面)
export interface MainComponent extends SettingsPart {
  id: string;
  file: string;      // main 入口的绝对路径
  mtime: number;     // 入口文件的修改时间(毫秒)，读不到时 0
  group: string;     // 所在进程的键：空串表示共用进程，清单写 process: "own" 的为组件 id，指定了进程名的为该进程名
  exposed: Record<string, SettingsPart>;
}

export interface ComponentStoreDeps {
  dir: string;           // 组件目录
  preinstalled: string;  // 预装组件(构建产物，每个一个 <id>/ 文件夹)，含 preinstalled.json 列出的顺序和分组
  packs?: string;        // 预装的组合包(构建产物，每个一个文件夹)
  workspace?: boolean;   // 从源码运行：预装组件不装进组件项目，直接读 preinstalled、packs 下的文件夹，构建后的改动下次启动就生效
  // 只在这次运行加载的组件文件夹(开发用的显示方)：不放入组件目录，始终启用、排在全部组件之前，不出现在组件列表和应用信息里
  extra?: readonly string[];
  log: Log;
}

const MANIFEST = 'component.json';
const STAGING = '.staging';            // 组件目录下存放待确认 zip 解压内容的文件夹
const NODE_MODULES = 'node_modules';   // 组件目录下 npm 包所在的文件夹
const NO_PACK_HERE = '暂不支持以 zip 安装组合包';
const XR_ACTIONS = path.join('vr', 'actions.json');   // 组件包里的动作声明

// 一个 JSON 文件的内容；无法读取时为 undefined
function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

// root 下带 pack.json 的文件夹(组合包)，按文件夹名排；未提供 root 或无法读取时为空
export function packDirs(root: string | undefined): string[] {
  if (root === undefined) return [];
  try {
    return fs.readdirSync(root).sort().map(name => path.join(root, name)).filter(dir => ComponentStore.isPack(dir));
  } catch {
    return [];
  }
}

// 从文件夹读的组合包的标识：它 package.json 里的包名，没有时是文件夹名
function packName(dir: string): string {
  const pkg = readJson(path.join(dir, 'package.json'));
  const name = isObject(pkg) ? pkg['name'] : undefined;
  return typeof name === 'string' && name ? name : path.basename(dir);
}
// Windows 自带的 bsdtar：可解压 zip(不会解压出 .. 和绝对路径)，-a 按扩展名打包
export const TAR = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');

// 组件里一个文件(包内路径)的 fox:// 地址
const componentUrl = (id: string, file: string): string => `fox://component/${id}/${file.split(path.sep).join('/')}`;

// 文件的修改时间(毫秒)；读不到时 0
const mtimeOf = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

// 目录内的文件 root/rel；越出目录时为 null
export function insideDir(root: string, rel: string): string | null {
  const file = path.resolve(root, rel);
  return file.startsWith(root + path.sep) ? file : null;
}

// 文件夹里有 Lua 脚本(rime 用)；only = 最外层只看这些名字
function hasLua(dir: string, only?: readonly string[]): boolean {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (only && !only.includes(e.name)) continue;
    if (e.isDirectory() ? hasLua(path.join(dir, e.name)) : e.name.toLowerCase().endsWith('.lua')) return true;
  }
  return false;
}

// 清单里指向包内文件的各项(各入口、图标、皮肤、数据)：[字段, 包内路径]，没写的不在里面
export function fileRefs(m: Manifest): [field: string, file: string][] {
  const refs = [...LISTED_ENTRIES.map(name => [ENTRIES[name], entryFile(m, name)] as const), ['icon', m.icon], ['skin', m.skin], ['data', m.data]] as const;
  return refs.flatMap(([field, file]) => (file === undefined ? [] : [[field, file]]));
}

// 清单指向的文件里不在 dir 下的：每项一句「字段 指向的 路径 不在包里」；都在时为空
export const missingFiles = (m: Manifest, dir: string): string[] =>
  fileRefs(m).flatMap(([field, file]) => (fs.existsSync(path.join(dir, file)) ? [] : [`${field} 指向的 ${file} 不在包里`]));

// 带代码：清单里写了入口，或包里有 Lua 脚本；only = 包里只有最外层的这些文件和文件夹(打包脚本用)
export const hasCode = (m: Manifest, dir: string, only?: readonly string[]): boolean =>
  LISTED_ENTRIES.some(name => entryFile(m, name) !== undefined) || hasLua(dir, only);

// 一个组件的 provider 设置项的值(见 ComponentStore.pickValues)
type Picks = (m: Manifest) => Record<string, string>;

// 页面要加载的一个组件里和入口无关的部分
const pageEntry = (m: Manifest, s: ComponentSettings, picks: Picks): Pick<CodeComponent, 'id' | 'name' | 'config'> =>
  ({ id: m.id, name: m.name, config: { ...configOf(m, s), ...picks(m) } });

// 组件里一个入口文件的地址，带文件的修改时间(毫秒)：文件变化时地址随之变化
const entryUrl = (c: Installed, file: string): string => `${componentUrl(c.manifest.id, file)}?t=${Math.trunc(mtimeOf(path.join(c.dir, file)))}`;

// 面板页面、媒体页面、画布页面要加载的一个带入口的组件
function codeEntry(c: Installed, file: string, s: ComponentSettings, picks: Picks): CodeComponent {
  const m = c.manifest;
  return { ...pageEntry(m, s, picks), ...(m.icon ? { icon: componentUrl(m.id, m.icon) } : {}), url: entryUrl(c, file) };
}

// 组件 id 的设置项 defs 里的 secret
const secretsOf = (id: string, defs: readonly SettingDef[]): SecretRef[] =>
  defs.flatMap(d => (d.type === 'secret' ? [{ key: d.key, at: secretKey(id, d) }] : []));

// 组件的设置里 defs 这几项
function partOf(m: Manifest, s: ComponentSettings, defs: readonly SettingDef[]): SettingsPart {
  const all = configOf(m, s);
  return { config: Object.fromEntries(defs.flatMap(d => (d.type === 'secret' ? [] : [[d.key, all[d.key]]]))), secrets: secretsOf(m.id, defs) };
}

export class ComponentStore {
  private readonly deps: ComponentStoreDeps;
  private list: Installed[] = [];
  private byId = new Map<string, Installed>();   // list 按 id 查
  private bad: BrokenComponent[] = [];
  private packList: PackInfo[] = [];
  // 全部提供者都用的服务名(见 everyServices)：看装着的全部组件的清单，停用的也算，开关一个组件不改变选用记录的含义
  private everyNames: ReadonlySet<string> = new Set();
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

  // 按设置顺序排；只在这次运行加载的排在最前
  private sorted(list: readonly Installed[], order: readonly string[]): Installed[] {
    return [...list.filter(c => c.extra), ...sortByOrder(list.filter(c => !c.extra), order)];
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

  // 文件夹是组合包(根目录有 pack.json)
  static isPack(dir: string): boolean {
    return fs.existsSync(path.join(dir, PACK_FILE));
  }

  // 一个包文件夹里各组件的 id，不校验清单；读不出 id 的不算
  static idsIn(dir: string): string[] {
    const pack = readJson(path.join(dir, PACK_FILE));
    const folders = isObject(pack) && Array.isArray(pack['components']) ? pack['components'].filter((x): x is string => typeof x === 'string') : null;
    return (folders ? folders.map(folder => insideDir(dir, folder)) : [dir]).flatMap(at => {
      const manifest = at === null ? undefined : readJson(path.join(at, MANIFEST));
      return isObject(manifest) && isComponentId(manifest['id']) ? [manifest['id']] : [];
    });
  }

  // 读一个组件文件夹的清单；不合格时返回错误
  static read(dir: string): { ok: true; manifest: Manifest } | { ok: false; errors: string[] } {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
    } catch (e) {
      return { ok: false, errors: [`无法读取 ${MANIFEST}：${errorText(e)}`] };
    }
    return parseManifest(raw);
  }

  // 读一个组件：清单 + 清单 data 指向的数据文件(须为 JSON)；不合格或文件夹无法读取时返回错误
  static load(dir: string, dev: boolean): { ok: true; item: Installed } | { ok: false; errors: string[] } {
    const r = ComponentStore.read(dir);
    if (!r.ok) return r;
    let code: boolean;
    try {
      code = hasCode(r.manifest, dir);
    } catch (e) {
      return { ok: false, errors: [`无法读取组件文件夹：${errorText(e)}`] };
    }
    const item: Installed = { dir, manifest: r.manifest, dev, code };
    if (r.manifest.data) {
      let raw: unknown;
      try {
        raw = JSON.parse(fs.readFileSync(path.join(dir, r.manifest.data), 'utf8'));
      } catch (e) {
        return { ok: false, errors: [`无法读取 ${r.manifest.data}：${errorText(e)}`] };
      }
      item.data = raw;
    }
    return { ok: true, item };
  }

  // 读一个包文件夹：根目录有 pack.json 的是组合包，给出包里的全部组件；否则是一个组件。
  // 组合包的 pack.json 或任一个组件不合格(见 packMembers)时整包不合格
  static loadPackage(dir: string, dev: boolean): ({ ok: true } & PackageContent) | { ok: false; errors: string[] } {
    if (!ComponentStore.isPack(dir)) {
      const r = ComponentStore.load(dir, dev);
      return r.ok ? { ok: true, items: [r.item], pack: null } : r;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, PACK_FILE), 'utf8'));
    } catch (e) {
      return { ok: false, errors: [`无法读取 ${PACK_FILE}：${errorText(e)}`] };
    }
    const parsed = parsePack(raw);
    if (!parsed.ok) return { ok: false, errors: parsed.errors.map(e => `${PACK_FILE}：${e}`) };
    const members = packMembers(parsed.pack, folder => ({
      manifest: readJson(path.join(dir, folder, MANIFEST)), nested: ComponentStore.isPack(path.join(dir, folder)),
    }));
    if (!members.ok) return members;
    const items: Installed[] = [];
    const errors: string[] = [];
    for (const { folder } of members.members) {
      const r = ComponentStore.load(path.join(dir, folder), dev);
      if (r.ok) items.push(r.item);
      else errors.push(...r.errors.map(e => `${folder}：${e}`));
    }
    return errors.length ? { ok: false, errors } : { ok: true, items, pack: { manifest: parsed.pack, main: members.main } };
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
      const r: ReturnType<typeof ComponentStore.load> = ComponentStore.isPack(dir) ? { ok: false, errors: [NO_PACK_HERE] } : ComponentStore.load(dir, false);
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
        const r = ComponentStore.loadPackage(dir, false);
        if (!r.ok) {
          this.deps.log(`${path.basename(dir)} cannot load: ${r.errors.join('; ')}`, 'error');
          continue;
        }
        put(r, packName(dir), { workspace: true });
        for (const item of r.items) packed.add(item.manifest.id);
      }
      for (const id of this.preinstalledIds()) {
        if (packed.has(id)) continue;
        const r = ComponentStore.load(path.join(this.deps.preinstalled, id), false);
        if (r.ok && r.item.manifest.id === id) byId.set(id, { ...r.item, workspace: true });
        else this.deps.log(`${id} cannot load: ${r.ok ? 'folder name and id differ' : r.errors.join('; ')}`, 'error');
      }
    }
    for (const pkg of Object.keys(npm)) {
      const dir = path.join(this.deps.dir, NODE_MODULES, ...pkg.split('/'));
      const r = ComponentStore.loadPackage(dir, false);
      if (!r.ok) {
        bad.push({ folder: dir, name: pkg, errors: r.errors, dev: false });
        continue;
      }
      for (const item of r.items) held.set(item.manifest.id, [...held.get(item.manifest.id) ?? [], pkg]);
      if (r.pack) npmPacks.add(pkg);
      put(r, pkg, { npm: pkg });
    }
    for (const dir of devDirs) {
      const r = ComponentStore.loadPackage(dir, true);
      if (r.ok) put(r, packName(dir), {});
      else bad.push({ folder: dir, name: path.basename(dir), errors: r.errors, dev: true });
    }
    for (const b of bad) this.deps.log(`${b.name} cannot load: ${b.errors.join('; ')}`, 'error');
    for (const dir of this.deps.extra ?? []) {
      const r = ComponentStore.load(dir, false);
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
    this.everyNames = everyServices(this.list.map(c => c.manifest));
    for (const { manifest: m } of this.list) {
      for (const d of m.settings) {
        if (d.type === 'provider' && this.isEvery(d.service)) this.deps.log(`setting ${d.key} selects a provider of ${d.service}, but all its providers are used`, 'error', m.id);
      }
    }
  }

  // 服务 name 的提供者全部都用：在用的均生效，没有选用记录
  isEvery(name: string): boolean {
    return this.everyNames.has(name);
  }

  // list 里必需的服务都有提供者的组件(提供者因缺少服务而被排除时，依赖它的组件同样排除)
  private static supplied(list: readonly Installed[]): Installed[] {
    let left = [...list];
    for (;;) {
      const provided = new Set(left.flatMap(c => c.manifest.provides ?? []));
      const kept = left.filter(c => needsOf(c.manifest).every(x => provided.has(x)));
      if (kept.length === left.length) return kept;
      left = kept;
    }
  }

  // 已启用且必需服务均有提供者的组件，按设置顺序；皮肤和单选插槽的部件尚未按选用记录筛选
  private open(s: ComponentSettings): Installed[] {
    return ComponentStore.supplied(this.sorted(this.list.filter(c => c.extra || !s.off.includes(c.manifest.id)), s.order));
  }

  // 同类里只用一个的组件(皮肤、单选插槽的部件)：选用记录的键 → list 中对应该键的组件。
  // 插槽是否单选依据全部已安装面板的清单判断，面板停用时同样计入
  private singles(list: readonly Installed[]): Map<string, Installed[]> {
    const single = singleSlots(this.list.map(c => c.manifest));
    const out = new Map<string, Installed[]>();
    for (const c of list) {
      const key = singleKey(c.manifest, single);
      if (key !== null) out.set(key, [...out.get(key) ?? [], c]);
    }
    return out;
  }

  // 几个候选里选用的组件：选用记录中的组件，它不在候选里时没有；没有记录时候选恰为一个时取该候选，不止一个时没有
  private static picked(s: ComponentSettings, key: string, candidates: readonly Installed[]): Installed | null {
    const id = s.chosen[key];
    if (id !== undefined) return candidates.find(c => c.manifest.id === id) ?? null;
    return candidates.length === 1 ? candidates[0] ?? null : null;
  }

  // 在用的组件，按设置顺序：开着、必需的服务都有在用的提供者；皮肤和单选插槽的部件仅计入选用的一个
  // (同一类里有只在这次运行加载的组件时是它)。
  // 有选用记录的类里非记录中组件的排除，因其排除而缺少必需服务的组件同样排除，如此迭代直至结果稳定；
  // 剩下的没有记录的类里还不止一个时都不算
  active(s: ComponentSettings): Installed[] {
    let list = this.open(s);
    for (;;) {
      const out = new Set<Installed>();
      for (const [key, group] of this.singles(list)) {
        const one = group.find(c => c.extra) ?? (s.chosen[key] === undefined ? undefined : group.find(c => c.manifest.id === s.chosen[key]) ?? null);
        if (one !== undefined) for (const c of group) if (c !== one) out.add(c);
      }
      if (!out.size) break;
      list = ComponentStore.supplied(list.filter(c => !out.has(c)));
    }
    const rivals = [...this.singles(list).values()].filter(group => group.length > 1).flat();
    return rivals.length ? ComponentStore.supplied(list.filter(c => !rivals.includes(c))) : list;
  }

  // 各插槽所属的面板：active 里清单 panel.slots 写了这个插槽名的面板里选用的面板(只在这次运行加载的优先；
  // 无记录时仅当恰有一块面板才归属于它)；没有归属的插槽不在里面
  private owners(s: ComponentSettings, active: readonly Installed[]): Map<string, Installed> {
    const out = new Map<string, Installed>();
    for (const slot of new Set(active.flatMap(c => c.manifest.panel?.slots ?? []))) {
      const panels = active.filter(c => c.manifest.panel?.slots.includes(slot));
      const owner = panels.find(c => c.extra) ?? ComponentStore.picked(s, ownerKey(slot), panels.filter(c => !c.extra));
      if (owner) out.set(slot, owner);
    }
    return out;
  }

  // 服务 name 生效的提供者(active = 在用的组件)：只在这次运行加载的提供者；否则为选用记录中的组件，该组件未启用时不存在；
  // 没有记录时，启用中的提供者恰为一个时取该提供者，不止一个时没有。没有时为 null；全部提供者都用的名字没有唯一的一个，同样为 null。
  // 交出设置的、带进面板页面的提供者，provider 设置项的值，用 use 的使用方取得的提供者均以此为准
  private serving(name: string, s: ComponentSettings, active: readonly Installed[]): Installed | null {
    if (this.isEvery(name)) return null;
    const providers = active.filter(c => c.manifest.provides?.includes(name));
    return providers.find(c => c.extra) ?? ComponentStore.picked(s, name, providers);
  }

  // 服务 name 正在提供着的组件(active = 在用的组件)，按设置顺序：全部提供者都用的名字是在用的全部提供者，别的名字是 serving 给的那一个
  private effective(name: string, s: ComponentSettings, active: readonly Installed[]): Installed[] {
    if (this.isEvery(name)) return active.filter(c => c.manifest.provides?.includes(name));
    const one = this.serving(name, s, active);
    return one ? [one] : [];
  }

  // 同类里只用一个的组件(皮肤、单选插槽的部件)在选用记录里的键；别的组件为 null
  singleOf(m: Manifest): string | null {
    return singleKey(m, singleSlots(this.list.map(c => c.manifest)));
  }

  // 选用记录的各个键下的候选：服务名 → 在用的提供者(全部提供者都用的名字没有选用记录，不在里面)；
  // 皮肤、单选插槽 → 已启用的组件(都不算只在这次运行加载的)
  private candidates(s: ComponentSettings): Map<string, Installed[]> {
    const out = new Map<string, Installed[]>();
    const active = this.active(s).filter(c => !c.extra);
    for (const name of new Set(active.flatMap(c => c.manifest.provides ?? []))) if (!this.isEvery(name)) out.set(name, active.filter(c => c.manifest.provides?.includes(name)));
    for (const [key, group] of this.singles(this.open(s))) out.set(key, group.filter(c => !c.extra));
    for (const slot of new Set(active.flatMap(c => c.manifest.panel?.slots ?? []))) {
      out.set(ownerKey(slot), active.filter(c => c.manifest.panel?.slots.includes(slot)));
    }
    return out;
  }

  // 移除全部提供者都用的服务名的选用记录；没有这样的记录时返回原 s
  withoutEvery(s: ComponentSettings): ComponentSettings {
    if (!Object.keys(s.chosen).some(key => this.isEvery(key))) return s;
    return { ...s, chosen: Object.fromEntries(Object.entries(s.chosen).filter(([key]) => !this.isEvery(key))) };
  }

  // 服务 name 生效的提供者的组件 id；没有、或这个名字的提供者全部都用时为 undefined
  servingId(name: string, s: ComponentSettings): string | undefined {
    return this.serving(name, s, this.active(s))?.manifest.id;
  }

  // 没有选用记录、候选恰好一个的键(服务名、皮肤、单选插槽) → 该组件
  sole(s: ComponentSettings): Map<string, string> {
    const out = new Map<string, string>();
    for (const [key, group] of this.candidates(s)) {
      if (s.chosen[key] === undefined && group.length === 1 && group[0]) out.set(key, group[0].manifest.id);
    }
    return out;
  }

  // before 是改动之前 sole 给的：其中的键候选多出来了、仍没有选用记录时，将此前唯一的组件登记为选用项；无需登记时返回原 s
  kept(before: ReadonlyMap<string, string>, s: ComponentSettings): ComponentSettings {
    const now = this.candidates(s);
    const added: Record<string, string> = {};
    for (const [key, id] of before) {
      if (s.chosen[key] !== undefined) continue;
      const group = now.get(key) ?? [];
      if (group.length > 1 && group.some(c => c.manifest.id === id)) added[key] = id;
    }
    return Object.keys(added).length ? { ...s, chosen: { ...s.chosen, ...added } } : s;
  }

  // 组件页里显示的提供某个服务的组件：正在提供着的(不止一个时取最前者)；没有时依次取选用记录中的、已启用的、已安装的，按设置顺序。active = 在用的组件
  private provider(name: string, s: ComponentSettings, active: readonly Installed[]): Installed | null {
    const [first] = this.effective(name, s, active);
    if (first) return first;
    const all = this.sorted(this.list.filter(c => c.manifest.provides?.includes(name)), s.order);
    return all.find(c => c.manifest.id === s.chosen[name]) ?? all.find(c => !s.off.includes(c.manifest.id)) ?? all[0] ?? null;
  }

  // 一个组件必需的服务：服务名、提供它的组件 id、它是否生效着；active = 在用的组件
  private services(m: Manifest, s: ComponentSettings, active: readonly Installed[]): { name: string; id: string | null; on: boolean }[] {
    return needsOf(m).map(name => {
      const p = this.provider(name, s, active);
      return { name, id: p?.manifest.id ?? null, on: p !== null && this.effective(name, s, active).includes(p) };
    });
  }

  // 按这份设置和在用的组件给出各组件的 provider 设置项的值
  private picksIn(s: ComponentSettings, active: readonly Installed[]): Picks {
    return m => this.pickValues(m, s, active);
  }

  // 组件 owner 为服务 service 选用的组件 id：选用记录中的组件(装着、能选的，见 isPick)；没有记录时是生效的提供者；都没有时是空串
  private selected(service: string, owner: string, s: ComponentSettings, active: readonly Installed[]): string {
    const p = this.byId.get(s.chosen[service] ?? '') ?? this.serving(service, s, active);
    return p && isPick(p, service, owner) ? p.manifest.id : '';
  }

  // 交给组件代码的 provider 设置项的值：生效的提供者是只在这次运行加载的组件(不是自己)时为它，与 serving 一致；别的时候是 selected
  private pickValues(m: Manifest, s: ComponentSettings, active: readonly Installed[]): Record<string, string> {
    return Object.fromEntries(m.settings.flatMap(d => {
      if (d.type !== 'provider') return [];
      const serving = this.serving(d.service, s, active);
      return [[d.key, serving?.extra && serving.manifest.id !== m.id ? serving.manifest.id : this.selected(d.service, m.id, s, active)]];
    }));
  }

  // 组件列表里 provider 设置项的值：selected(只在这次运行加载的组件不能选，不显示)
  private listedPicks(m: Manifest, s: ComponentSettings, active: readonly Installed[]): Record<string, string> {
    return Object.fromEntries(m.settings.flatMap(d => (d.type === 'provider' ? [[d.key, this.selected(d.service, m.id, s, active)]] : [])));
  }

  // 一个组件选用的组件：清单里每个 provider 设置项一条，服务名、选中的组件 id(没选、值不是能选的组件(见 isPick)时为 null)、
  // 它是否在用；config = 这个组件的设置，active = 在用的组件 id
  private picks(m: Manifest, config: Readonly<Record<string, unknown>>, active: ReadonlySet<string>): { name: string; id: string | null; on: boolean }[] {
    return m.settings.flatMap(d => {
      if (d.type !== 'provider') return [];
      const id = String(config[d.key] ?? '');
      const c = this.byId.get(id);
      const chosen = c !== undefined && isPick(c, d.service, m.id);
      return [{ name: d.service, id: chosen ? id : null, on: chosen && active.has(id) }];
    });
  }

  // 远程服务 name 的全部提供者：在用的组件里清单 provides 有这个名字的，按设置顺序
  providers(name: string, s: ComponentSettings): string[] {
    return this.active(s).filter(c => c.manifest.provides?.includes(name)).map(c => c.manifest.id);
  }

  // 这些组件可访问的远程服务名：各自清单 requires 中名字的并集，可选的也算
  remotesOf(ids: Iterable<string>): string[] {
    const names = new Set<string>();
    for (const id of ids) {
      const m = this.byId.get(id)?.manifest;
      for (const name of m ? wantsOf(m) : []) names.add(name);
    }
    return [...names];
  }

  // 应用信息里的组件一栏：装着的全部组件，按设置顺序
  appComponents(s: ComponentSettings): AppInfo['components'] {
    const list = this.active(s);
    const active = new Set(list.map(c => c.manifest.id));
    return sortByOrder(this.all, s.order).map(({ dir, manifest: m }) => ({
      id: m.id, name: m.name, dir, manifest: m, on: !s.off.includes(m.id), active: active.has(m.id),
      serves: (m.provides ?? []).filter(name => this.effective(name, s, list).some(c => c.manifest.id === m.id)),
    }));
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

  // 组件进程要加载的组件：开着的、有 main 入口的(设置不含 secret，由调用方填)；mtime 是入口文件的修改时间。
  // exposed：必需的每个服务名(见 needsOf)下，生效的提供者写了 expose 的设置项；它一项都没写时没有这个服务名
  mainComponents(s: ComponentSettings): MainComponent[] {
    const list = this.active(s);
    return list.flatMap(({ dir, manifest: m }): MainComponent[] => {
      if (!m.main) return [];
      const file = path.join(dir, m.main);
      const exposed: Record<string, SettingsPart> = {};
      for (const name of needsOf(m)) {
        const p = this.serving(name, s, list)?.manifest;
        const defs = p?.settings.filter(d => d.expose) ?? [];
        if (p && defs.length) exposed[name] = partOf(p, s, defs);
      }
      const own = partOf(m, s, m.settings);
      return [{ id: m.id, file, mtime: mtimeOf(file), group: m.process === 'own' ? m.id : m.process ?? '', config: { ...own.config, ...this.pickValues(m, s, list) }, secrets: own.secrets, exposed }];
    });
  }

  // 这些组件要用的服务，沿提供者的 requires 逐层取，其中有页面入口的提供者，按组件顺序。
  // 每个服务名取生效的提供者。部件(清单写了 slot)的页面代码只在所属面板的插槽里加载：不作为服务带进页面，也不沿它的 requires 往下取
  private pageServices(users: readonly Installed[], active: readonly Installed[], s: ComponentSettings): CodeComponent[] {
    const names = users.flatMap(c => needsOf(c.manifest));
    const seen = new Set<string>();
    const found = new Set<Installed>();
    for (let name = names.shift(); name !== undefined; name = names.shift()) {
      if (seen.has(name)) continue;
      seen.add(name);
      const p = this.serving(name, s, active);
      if (!p || p.manifest.slot !== undefined) continue;
      found.add(p);
      names.push(...needsOf(p.manifest));
    }
    const picks = this.picksIn(s, active);
    return active.flatMap(c => (found.has(c) && c.manifest.page !== undefined ? [codeEntry(c, c.manifest.page, s, picks)] : []));
  }

  // 面板目录：开着的组件声明的面板，按组件顺序
  panelInfos(s: ComponentSettings): PanelInfo[] {
    return this.active(s).flatMap(({ manifest: m }): PanelInfo[] => {
      if (!m.panel) return [];
      const { width, height, scale, fps, meters, minMeters, maxMeters, anchor, spawn, glance, keep, pieces } = m.panel;
      return [{
        id: m.id, name: m.name, ...(m.icon ? { icon: componentUrl(m.id, m.icon) } : {}),
        width, height, scale, fps, meters, minMeters, maxMeters, anchor, spawn, glance, keep, pieces,
      }];
    });
  }

  // 各块面板页面需加载的内容，按组件顺序。根 = 清单的 panel.page；各插槽的部件 = 在用的、清单 slot 等于插槽名的组件
  // (有页面入口的，或只有数据、交由服务绘制的)，几块面板写了同一个插槽名时仅归属选用的面板(见 owners)，别的面板的这个插槽是空的
  panelPlans(s: ComponentSettings): PanelPlan[] {
    const active = this.active(s);
    const picks = this.picksIn(s, active);
    const skin = active.find(c => c.manifest.skin !== undefined);
    const skinUrl = skin?.manifest.skin ? entryUrl(skin, skin.manifest.skin) : null;
    const owners = this.owners(s, active);
    return active.flatMap((c): PanelPlan[] => {
      const panel = c.manifest.panel;
      if (!panel) return [];
      const users = [c];
      const parts: Record<string, PageComponent[]> = {};
      for (const slot of panel.slots) {
        parts[slot] = (owners.get(slot) === c ? active : []).flatMap((x): PageComponent[] => {
          if (x.manifest.slot !== slot) return [];
          if (x.manifest.page) {
            users.push(x);
            return [codeEntry(x, x.manifest.page, s, picks)];
          }
          if (x.data === undefined || x.manifest.renderer === undefined) return [];
          users.push(x);
          return [{ ...pageEntry(x.manifest, s, picks), ...(x.manifest.icon ? { icon: componentUrl(x.manifest.id, x.manifest.icon) } : {}), data: x.data, renderer: x.manifest.renderer }];
        });
      }
      const services = this.pageServices(users, active, s);
      return [{
        kind: 'panel', id: c.manifest.id, size: { width: panel.width, height: panel.height },
        root: codeEntry(c, panel.page, s, picks), parts, services,
        remotes: this.remotesOf([...users.map(x => x.manifest.id), ...services.map(x => x.id)]),
        skin: skinUrl, sound: panel.sound, focusable: panel.focusable, preview: false, pieced: panel.pieces.length > 0,
      }];
    });
  }

  // 媒体页面需加载的内容：开着的组件里有 media 入口的，按组件顺序
  mediaPlan(s: ComponentSettings): MediaPlan {
    const active = this.active(s);
    const picks = this.picksIn(s, active);
    const components = active.flatMap(c => (c.manifest.media ? [codeEntry(c, c.manifest.media, s, picks)] : []));
    return { kind: 'media', components, remotes: this.remotesOf(components.map(c => c.id)) };
  }

  // 装着的组件(不管开关，含只在这次运行加载的)里带动作声明(包里有 vr/actions.json)的，按组件顺序；VR 运行时据此合成动作清单
  xrFragments(s: ComponentSettings): XrFragment[] {
    return this.sorted(this.list, s.order)
      .filter(c => fs.existsSync(path.join(c.dir, XR_ACTIONS)))
      .map(c => ({ component: c.manifest.id, dir: c.dir }));
  }

  // 组件自行打开的画布页面需加载的内容：包里 entry 这个入口。组件没在用、没有 main 入口、
  // entry 不是包内的相对路径或文件不在包里时为 null
  canvasPlan(id: string, entry: string, s: ComponentSettings): CanvasPlan | null {
    const active = this.active(s);
    const c = active.find(x => x.manifest.id === id);
    if (!c || c.manifest.main === undefined || !isInnerPath(entry)) return null;
    const file = insideDir(c.dir, entry);
    if (file === null || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
    return { kind: 'canvas', id, component: codeEntry(c, entry, s, this.picksIn(s, active)), remotes: this.remotesOf([id]) };
  }

  // 主窗口要加载的代码：在用的组件的 window 入口(登记页面、提供服务、往主窗口的插槽放内容)
  windowComponents(s: ComponentSettings): CodeComponent[] {
    const active = this.active(s);
    const picks = this.picksIn(s, active);
    return active.flatMap(({ manifest: m }) => (m.window ? [{ ...pageEntry(m, s, picks), url: componentUrl(m.id, m.window) }] : []));
  }

  // 组件管理里的列表，按设置顺序
  rows(s: ComponentSettings, secretSet: (id: string, key: string) => boolean, secretHint: (id: string, key: string) => string = () => ''): ComponentRow[] {
    const list = this.active(s);
    const active = new Set(list.map(c => c.manifest.id));
    const singles = singleSlots(this.list.map(c => c.manifest));
    return sortByOrder(this.all, s.order).map(({ dir, manifest: m, dev, npm, pack, code }) => {
      const secrets = secretsOf(m.id, m.settings);
      const shape = shapeOf(m);
      const label = this.labelOf(shape, s);
      const single = singleKey(m, singles);
      const row: ComponentRow = {
        id: m.id, ...shape, ...(label === undefined ? {} : { label }), ...(single === null ? {} : { single }), name: m.name, version: m.version, author: m.author, license: m.license, folder: dir,
        active: active.has(m.id), on: !s.off.includes(m.id), code, dev,
        settings: m.settings, sections: m.sections, config: { ...configOf(m, s), ...this.listedPicks(m, s, list) },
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
          name, serving: this.effective(name, s, list).some(c => c.manifest.id === m.id),
          rivals: list.filter(c => c.manifest.id !== m.id && c.manifest.provides?.includes(name)).length,
        }));
      }
      const requires = this.services(m, s, list);
      if (requires.length) row.requires = requires;
      const picks = this.picks(m, row.config, active);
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
      if (ComponentStore.isPack(root)) throw new Error(NO_PACK_HERE);
      if (!fs.existsSync(path.join(root, MANIFEST))) {
        const [sub, ...more] = fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory());
        if (sub && !more.length && ComponentStore.isPack(path.join(root, sub.name))) throw new Error(NO_PACK_HERE);
        if (!sub || more.length || !fs.existsSync(path.join(root, sub.name, MANIFEST))) throw new Error(`包里没有 ${MANIFEST}`);
        root = path.join(root, sub.name);
      }
      const r = ComponentStore.load(root, false);
      if (!r.ok) throw new Error(r.errors.join('；'));
      const m = r.item.manifest;
      this.refusePacked(m.id);
      const [missing] = missingFiles(m, root);
      if (missing !== undefined) throw new Error(missing);
      const old = ComponentStore.read(path.join(this.deps.dir, m.id));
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
    if (!ComponentStore.read(dir).ok && !this.bad.some(b => b.folder === dir)) throw new Error('组件不存在');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 删掉组件目录里一个不能加载的文件夹
  removeBroken(folder: string): void {
    const b = this.bad.find(x => x.folder === folder && !x.dev);
    if (!b) throw new Error('文件夹不存在');
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

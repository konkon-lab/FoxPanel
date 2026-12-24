// 包文件夹的读取与校验：一个包文件夹是一个组件(根目录有 component.json)，或一个组合包(根目录有 pack.json，各组件在子文件夹里)。
// 组件目录、预装组件的安装、构建和打包脚本均经此读包。

import fs from 'node:fs';
import path from 'node:path';
import { ENTRIES, entryFile, LISTED_ENTRIES } from '../../shared/entries.ts';
import { isComponentId, parseManifest } from '../../shared/manifest.ts';
import { isPackageName } from '../../shared/market.ts';
import type { Text } from '../../shared/public/base.ts';
import type { UnusablePackage, UnusableReason } from '../../shared/public/components.ts';
import type { Manifest } from '../../shared/public/manifest.ts';
import { PACK_FILE, packMembers, parsePack, type PackManifest } from '../../shared/pack.ts';
import { isText } from '../../shared/schema.ts';
import { errorText, isObject } from '../../shared/util.ts';
import { isRange, isVersion, lowestOf } from '../../shared/version.ts';
import { insideDir } from '../paths.ts';
import { checkSdk } from './sdk-range.ts';

// 从一个文件夹读取的组件
export interface ComponentContent {
  dir: string;
  manifest: Manifest;
  code: boolean;         // 带代码(见 hasCode)
  data?: unknown;        // 读好的数据文件(清单的 data；格式由画它的服务校验)
}

// 从一个包文件夹读取的内容：一个组件，或组合包里的全部组件(按 pack.json 的顺序)；sdk 是适用的程序版本范围
export interface SingleContent {
  sdk: string;
  items: [ComponentContent];
  pack: null;
}
export interface PackContent {
  sdk: string;
  items: ComponentContent[];
  pack: { manifest: PackManifest; main: string | null };   // pack.json 的内容和主组件的 id
}

// 包文件夹的来源(各来源的优先级见 ComponentStore.scan)
export type InstallSource =
  | { kind: 'zip' }                 // 组件目录里的文件夹，由 zip 安装
  | { kind: 'npm'; name: string }   // 组件项目里的 npm 包；name 是包名
  | { kind: 'built' }               // 从源码运行时直接读的构建产物(见 ComponentStoreDeps.workspace)
  | { kind: 'dev'; root: string }   // 开发文件夹；root 是登记的文件夹，组合包时是包的根目录
  | { kind: 'session' };            // 只在这次运行加载的(见 ComponentStoreDeps.extra)

// 装着的一个组件
export interface Installed extends ComponentContent {
  source: InstallSource;
  pack?: string;         // 属于组合包：包的标识(见 PackInfo.name)；dir 是包文件夹里的子文件夹
}

// 内容不合格：错误每项一句
interface Failed {
  ok: false;
  errors: string[];
}

// 不能使用的一个包文件夹：原因，和清单里的名称、版本、各组件的 id(无法读取时为 null、不在里面)
export interface Refused {
  ok: false;
  reason: UnusableReason;
  name: Text | null;
  version: string | null;
  ids: string[];
}

export type LoadedSingle = ({ ok: true } & SingleContent) | Refused;
export type LoadedPackage = LoadedSingle | ({ ok: true } & PackContent);

// 是否为只在这次运行加载的组件：不能停用、不能选用，不出现在组件列表里
export const isSession = (c: Installed): boolean => c.source.kind === 'session';

// list 里只在这次运行加载的以外的组件
export const withoutSession = (list: readonly Installed[]): Installed[] => list.filter(c => !isSession(c));

export const MANIFEST = 'component.json';

// 一个 JSON 文件的内容；无法读取时为 undefined
function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

// 文件夹是组合包(根目录有 pack.json)
export const isPack = (dir: string): boolean => fs.existsSync(path.join(dir, PACK_FILE));

// root 下带 pack.json 的文件夹(组合包)，按文件夹名排；未提供 root 或无法读取时为空
export function packDirs(root: string | undefined): string[] {
  if (root === undefined) return [];
  try {
    return fs.readdirSync(root).sort().map(name => path.join(root, name)).filter(isPack);
  } catch {
    return [];
  }
}

// 从文件夹读的组合包的标识：它 package.json 里的包名，没有时是文件夹名
export function packName(dir: string): string {
  const pkg = readJson(path.join(dir, 'package.json'));
  const name = isObject(pkg) ? pkg['name'] : undefined;
  return typeof name === 'string' && name ? name : path.basename(dir);
}

// 一个包文件夹里 package.json 写的包名和版本；无法读取、包名不合规则(不是组件包也不是组合包的)时为 null
export function readPackage(dir: string): { name: string; version: string } | null {
  const pkg = readJson(path.join(dir, 'package.json'));
  if (!isObject(pkg)) return null;
  const { name, version } = pkg;
  return isPackageName(name) && typeof version === 'string' ? { name, version } : null;
}

// 一个包文件夹的 package.json 写有它用到的 npm 包(dependencies)
export function hasDependencies(dir: string): boolean {
  const pkg = readJson(path.join(dir, 'package.json'));
  return isObject(pkg) && isObject(pkg['dependencies']) && Object.keys(pkg['dependencies']).length > 0;
}

// 一个 node_modules 文件夹里装着的组件包和组合包：包名 → 版本；包名和所在文件夹不一致的不算
export function installedPackages(modules: string): Record<string, string> {
  const inside = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  // 带作用域的包多一层文件夹
  const names = inside(modules).flatMap(name => (name.startsWith('@') ? inside(path.join(modules, name)).map(sub => `${name}/${sub}`) : [name]));
  return Object.fromEntries(names.flatMap(name => {
    const pkg = readPackage(path.join(modules, name));
    return pkg?.name === name ? [[name, pkg.version]] : [];
  }));
}

// 一个包文件夹里各组件的 id，不校验清单；读不出 id 的不算
export function packageIds(dir: string): string[] {
  const pack = readJson(path.join(dir, PACK_FILE));
  const folders = isObject(pack) && Array.isArray(pack['components']) ? pack['components'].filter((x): x is string => typeof x === 'string') : null;
  return (folders ? folders.map(folder => insideDir(dir, folder)) : [dir]).flatMap(at => {
    const manifest = at === null ? undefined : readJson(path.join(at, MANIFEST));
    return isObject(manifest) && isComponentId(manifest['id']) ? [manifest['id']] : [];
  });
}

// 文件夹里有 Lua 脚本(rime 用)；only = 最外层只看这些名字
function hasLua(dir: string, only?: readonly string[]): boolean {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (only && !only.includes(e.name)) continue;
    if (e.isDirectory() ? hasLua(path.join(dir, e.name)) : e.name.toLowerCase().endsWith('.lua')) return true;
  }
  return false;
}

// 带代码：清单里写了入口，或包里有 Lua 脚本；only = 包里只有最外层的这些文件和文件夹(打包脚本用)
export const hasCode = (m: Manifest, dir: string, only?: readonly string[]): boolean =>
  LISTED_ENTRIES.some(name => entryFile(m, name) !== undefined) || hasLua(dir, only);

// 清单里指向包内文件的各项(各入口、图标、皮肤、数据)：[字段, 包内路径]，没写的不在里面
export function fileRefs(m: Manifest): [field: string, file: string][] {
  const refs = [...LISTED_ENTRIES.map(name => [ENTRIES[name], entryFile(m, name)] as const), ['icon', m.icon], ['skin', m.skin], ['data', m.data]] as const;
  return refs.flatMap(([field, file]) => (file === undefined ? [] : [[field, file]]));
}

// 清单指向的文件里不在 dir 下的：每项一句「字段 指向的 路径 不在包里」；都在时为空
export const missingFiles = (m: Manifest, dir: string): string[] =>
  fileRefs(m).flatMap(([field, file]) => (fs.existsSync(path.join(dir, file)) ? [] : [`${field} 指向的 ${file} 不在包里`]));

// dir 里的一个 JSON 文件；无法读取时返回错误
function readFile(dir: string, name: string): { ok: true; raw: unknown } | Failed {
  try {
    return { ok: true, raw: JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) };
  } catch (e) {
    return { ok: false, errors: [`无法读取 ${name}：${errorText(e)}`] };
  }
}

// 读一个组件文件夹的清单；不合格时返回错误
export function readManifest(dir: string): { ok: true; manifest: Manifest } | Failed {
  const r = readFile(dir, MANIFEST);
  return r.ok ? parseManifest(r.raw) : r;
}

// 清单里写法不合格的服务版本和版本范围，每项一句
function versionErrors(m: Manifest): string[] {
  const errors: string[] = [];
  for (const [name, { version }] of Object.entries(m.provides ?? {})) {
    if (version !== undefined && !isVersion(version)) errors.push(`provides 中 ${name} 的 version 应为 x.y.z 格式`);
  }
  for (const [name, { version: range }] of Object.entries(m.requires ?? {})) {
    if (range === undefined) continue;
    if (!isRange(range)) errors.push(`requires 中 ${name} 的 version 应为版本范围(如 ^1.2.0)`);
    else if (lowestOf(range) === null) errors.push(`requires 中 ${name} 的范围 ${range} 不含任何版本`);
  }
  return errors;
}

// 清单为 manifest 的组件在文件夹 dir 里的内容：是否带代码，清单 data 指向的数据文件(须为 JSON)；
// 服务的版本或版本范围不合格、文件夹或数据文件无法读取时返回错误
function contentOf(dir: string, manifest: Manifest): { ok: true; item: ComponentContent } | Failed {
  const errors = versionErrors(manifest);
  if (errors.length) return { ok: false, errors };
  let code: boolean;
  try {
    code = hasCode(manifest, dir);
  } catch (e) {
    return { ok: false, errors: [`无法读取组件文件夹：${errorText(e)}`] };
  }
  const item: ComponentContent = { dir, manifest, code };
  if (manifest.data) {
    const data = readFile(dir, manifest.data);
    if (!data.ok) return data;
    item.data = data.raw;
  }
  return { ok: true, item };
}

// 按原因 reason 不能使用的包文件夹：名称、版本、id 不校验清单地读
function refused(dir: string, reason: UnusableReason): Refused {
  const root = readJson(path.join(dir, isPack(dir) ? PACK_FILE : MANIFEST));
  const [name, version] = isObject(root) ? [root['name'], root['version']] : [];
  return { ok: false, reason, name: isText(name) ? name : null, version: typeof version === 'string' ? version : null, ids: packageIds(dir) };
}

// 不能使用的包交给界面的写法；清单里没有名称时用 fallback
export const unusableOf = ({ reason, name, version, ids }: Refused, fallback: string): UnusablePackage => ({ name: name ?? fallback, version, ids, reason });

// 单个组件的包文件夹的内容；raw 是 component.json 的内容
function singleContent(dir: string, raw: unknown): ({ ok: true } & Omit<SingleContent, 'sdk'>) | Failed {
  const r = parseManifest(raw);
  if (!r.ok) return r;
  const content = contentOf(dir, r.manifest);
  return content.ok ? { ok: true, items: [content.item], pack: null } : content;
}

// 组合包文件夹的内容；raw 是 pack.json 的内容。pack.json 或任一个组件不合格(见 packMembers)时整包不合格
function packContent(dir: string, raw: unknown): ({ ok: true } & Omit<PackContent, 'sdk'>) | Failed {
  const parsed = parsePack(raw);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.map(e => `${PACK_FILE}：${e}`) };
  const members = packMembers(parsed.pack, folder => ({
    manifest: readJson(path.join(dir, folder, MANIFEST)), nested: isPack(path.join(dir, folder)),
  }));
  if (!members.ok) return members;
  const items: ComponentContent[] = [];
  const errors: string[] = [];
  for (const { folder, manifest } of members.members) {
    const r = contentOf(path.join(dir, folder), manifest);
    if (r.ok) items.push(r.item);
    else errors.push(...r.errors.map(e => `${folder}：${e}`));
  }
  return errors.length ? { ok: false, errors } : { ok: true, items, pack: { manifest: parsed.pack, main: members.main } };
}

// 读包文件夹 dir 的根清单 file，按其中的 sdk 判断能否用于程序版本 app，适用时用 parse 校验其余内容。
// 版本不适用的包只报版本：为别的程序版本写的清单里，不认识的字段不是错误
function load<T>(
  dir: string, app: string, file: string, parse: (dir: string, raw: unknown) => ({ ok: true } & T) | Failed,
): ({ ok: true; sdk: string } & T) | Refused {
  const root = readFile(dir, file);
  if (!root.ok) return refused(dir, { kind: 'invalid', errors: root.errors });
  if (!isObject(root.raw)) return refused(dir, { kind: 'invalid', errors: [`${file} 不是对象`] });
  const range = checkSdk(root.raw['sdk'], app);
  if (!range.ok) return refused(dir, range.reason);
  const r = parse(dir, root.raw);
  return r.ok ? { ...r, sdk: range.sdk } : refused(dir, { kind: 'invalid', errors: r.errors });
}

// 读一个包文件夹，判断能否用于程序版本 app，各处读包均经此处：根目录有 pack.json 的是组合包，给出包里的全部组件；否则是一个组件
export const loadPackage = (dir: string, app: string): LoadedPackage => (
  isPack(dir) ? load(dir, app, PACK_FILE, packContent) : load(dir, app, MANIFEST, singleContent)
);

// 读一个只能放单个组件的包文件夹(以 zip 安装的)；是组合包时不能使用
export const loadSingle = (dir: string, app: string): LoadedSingle => (
  isPack(dir) ? refused(dir, { kind: 'invalid', errors: ['暂不支持以 zip 安装组合包'] }) : load(dir, app, MANIFEST, singleContent)
);

// 读一个以组件 id 命名的文件夹：里面的组件须为该 id。清单里读不出 id 时以文件夹名为准
export function loadNamed(dir: string, id: string, app: string): LoadedSingle {
  const r = loadSingle(dir, app);
  if (!r.ok) return r.ids.length || !isComponentId(id) ? r : { ...r, ids: [id] };
  const own = r.items[0].manifest.id;
  return own === id ? r : refused(dir, { kind: 'invalid', errors: [`文件夹名和 id ${own} 不一致`] });
}

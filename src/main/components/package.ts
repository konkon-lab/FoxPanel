// 包文件夹的读取与校验：一个包文件夹是一个组件(根目录有 component.json)，或一个组合包(根目录有 pack.json，各组件在子文件夹里)。
// 组件目录、预装组件的安装、构建和打包脚本均经此读包。

import fs from 'node:fs';
import path from 'node:path';
import { ENTRIES, entryFile, LISTED_ENTRIES } from '../../shared/entries.ts';
import { isComponentId, parseManifest } from '../../shared/manifest.ts';
import type { Manifest } from '../../shared/public/manifest.ts';
import { PACK_FILE, packMembers, parsePack, type PackManifest } from '../../shared/pack.ts';
import { errorText, isObject } from '../../shared/util.ts';
import { insideDir } from '../paths.ts';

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

interface Failed {
  ok: false;
  errors: string[];
}

export const MANIFEST = 'component.json';
export const NO_PACK_HERE = '暂不支持以 zip 安装组合包';
// Windows 自带的 bsdtar：可解压 zip(不会解压出 .. 和绝对路径)，-a 按扩展名打包
export const TAR = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');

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

// 读一个组件文件夹的清单；不合格时返回错误
export function readManifest(dir: string): { ok: true; manifest: Manifest } | Failed {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
  } catch (e) {
    return { ok: false, errors: [`无法读取 ${MANIFEST}：${errorText(e)}`] };
  }
  return parseManifest(raw);
}

// 读一个组件：清单 + 清单 data 指向的数据文件(须为 JSON)；不合格或文件夹无法读取时返回错误
export function loadComponent(dir: string, dev: boolean): { ok: true; item: Installed } | Failed {
  const r = readManifest(dir);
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
export function loadPackage(dir: string, dev: boolean): ({ ok: true } & PackageContent) | Failed {
  if (!isPack(dir)) {
    const r = loadComponent(dir, dev);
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
    manifest: readJson(path.join(dir, folder, MANIFEST)), nested: isPack(path.join(dir, folder)),
  }));
  if (!members.ok) return members;
  const items: Installed[] = [];
  const errors: string[] = [];
  for (const { folder } of members.members) {
    const r = loadComponent(path.join(dir, folder), dev);
    if (r.ok) items.push(r.item);
    else errors.push(...r.errors.map(e => `${folder}：${e}`));
  }
  return errors.length ? { ok: false, errors } : { ok: true, items, pack: { manifest: parsed.pack, main: members.main } };
}

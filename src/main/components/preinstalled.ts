// 预装组件：随程序附带的一组包(单个组件的 dist/components/<id>/，组合包的 dist/packs/<包文件夹>/，每个都是一个 npm 包的内容)。
// 程序启动时把它们装进组件项目：复制到 node_modules/<包名>/，在 package.json 的 dependencies 里写上精确版本，
// 之后和从市场装的包一样换版本、卸载。
// preinstalled-versions.json 记录每个包上次安装的版本：未记录的为新预装包，予以安装；已记录的仅在程序附带的版本较新时更新；
// 用户已卸载或自行更换过版本的保持不变。
// 装上一个组合包时，组件项目里别的包提供了它里面的组件的，移除这些包(组件的设置和数据保持不变)。
// 预装列表的 replaces 列出组合包取代的包：这些包均有记录、依赖清单中均不存在(均已被用户卸载)时，组合包不装、只记版本；
// 处理过组合包之后，它取代的包的记录都删掉。

import fs from 'node:fs';
import path from 'node:path';
import { isPackageName, isPackName } from '../../shared/market.ts';
import type { Log } from '../../shared/types.ts';
import { errorText, isObject } from '../../shared/util.ts';
import { compareVersions } from '../../shared/version.ts';
import { ComponentStore, packDirs } from './store.ts';

const RECORD = 'preinstalled-versions.json';        // 组件项目里记「上次按哪个版本装的」的文件：包名 → 版本
const PACKAGE_JSON = 'package.json';   // 组件项目和每个包里都有的 package.json
const NODE_MODULES = 'node_modules';   // 组件项目里放包的文件夹

export interface PreinstalledDeps {
  bundled: string;                 // 程序附带的预装组件所在目录(每个预装组件一个文件夹，文件夹名是组件 id)
  packs?: string;                  // 程序带的组合包所在的目录(每个包一个文件夹)
  ids: readonly string[];          // 预装组件的 id，按默认顺序
  replaces?: Readonly<Record<string, readonly string[]>>;   // 组合包的包名 → 它取代的包的包名(预装列表的 replaces)
  dir: string;                     // 组件项目(数据文件夹的 components/)
  log: Log;
}

// 程序带的一个包：单个组件，或一个组合包
interface Unit {
  src: string;
  label: string;        // 日志里的来源：组件 id，组合包是文件夹名
  name: string;         // 包名
  version: string;
  ids: string[];        // 包里各组件的 id
  pack: boolean;
}

// 一个 JSON 文件里的「字符串 → 字符串」表；无法读取或不是对象时为空
function readMap(file: string, key?: string): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    const o = key === undefined ? raw : isObject(raw) ? raw[key] : undefined;
    if (!isObject(o)) return {};
    return Object.fromEntries(Object.entries(o).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return {};
  }
}

// 组件项目里装过的预装包的包名(preinstalled-versions.json 里记着的)
export function preinstalledPackages(dir: string): string[] {
  return Object.keys(readMap(path.join(dir, RECORD)));
}

// 一个包文件夹里 package.json 写的包名和版本；读不了、包名不合规则(不是组件包也不是组合包的)时为 null
export function readPackage(dir: string): { name: string; version: string } | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, PACKAGE_JSON), 'utf8'));
    if (!isObject(raw)) return null;
    const { name, version } = raw;
    return isPackageName(name) && typeof version === 'string' ? { name, version } : null;
  } catch {
    return null;
  }
}

// 程序带的包：组合包(按文件夹名)在前，再是不在组合包里的预装组件(按默认顺序)；不合格的跳过并记错误日志。
// 组合包要 pack.json 和里面每个组件都合格、包名是组合包的、package.json 的版本等于 pack.json 的；
// 单个组件要清单合格、文件夹名等于 id、包名是组件包的、package.json 的版本等于清单的
function bundledUnits(deps: PreinstalledDeps): Unit[] {
  const units: Unit[] = [];
  const packed = new Set<string>();
  for (const src of packDirs(deps.packs)) {
    const label = path.basename(src);
    const content = ComponentStore.loadPackage(src, false);
    const pkg = readPackage(src);
    if (!content.ok || !content.pack || !pkg || !isPackName(pkg.name) || pkg.version !== content.pack.manifest.version) {
      deps.log('bundled package is invalid', 'error', label);
      continue;
    }
    const ids = content.items.map(item => item.manifest.id);
    for (const id of ids) packed.add(id);
    units.push({ src, label, ...pkg, ids, pack: true });
  }
  for (const id of deps.ids) {
    if (packed.has(id)) continue;
    const src = path.join(deps.bundled, id);
    const manifest = ComponentStore.read(src);
    const pkg = readPackage(src);
    if (!manifest.ok || manifest.manifest.id !== id || !pkg || isPackName(pkg.name) || pkg.version !== manifest.manifest.version) {
      deps.log('bundled package is invalid', 'error', id);
      continue;
    }
    units.push({ src, label: id, ...pkg, ids: [id], pack: false });
  }
  return units;
}

// 装一次预装的包的结果
export interface PreinstallResult {
  added: string[];      // 新装上的组件 id(按默认顺序，不在预装列表里的排在后面)
  replaced: string[];   // 安装时移除了其他包的组合包的包名
}

// 把预装的包装进组件项目
export function installPreinstalled(deps: PreinstalledDeps): PreinstallResult {
  const modules = path.join(deps.dir, NODE_MODULES);
  const recordFile = path.join(deps.dir, RECORD);
  const projectFile = path.join(deps.dir, PACKAGE_JSON);
  const record = readMap(recordFile);
  const wanted = readMap(projectFile, 'dependencies');
  const folderOf = (name: string): string => path.join(modules, ...name.split('/'));
  const added: string[] = [];
  const replacing: string[] = [];
  let changed = false;
  for (const unit of bundledUnits(deps)) {
    const dest = folderOf(unit.name);
    const recorded = record[unit.name];
    const fresh = recorded === undefined;
    if (!fresh && compareVersions(unit.version, recorded) <= 0) continue;
    const listed = Object.hasOwn(wanted, unit.name);
    const cur = readPackage(dest);
    const replaced = unit.pack ? deps.replaces?.[unit.name] ?? [] : [];
    // 没记过的组合包，其取代的包均有记录、依赖清单里一个都没有：表明用户已卸载这些包，组合包视同已被卸载
    const removed = fresh && !listed && replaced.length > 0
      && replaced.every(name => Object.hasOwn(record, name)) && !replaced.some(name => Object.hasOwn(wanted, name));
    try {
      // 组件目录里同 id 的文件夹删掉：预装组件只以包的形式装着，若保留该文件夹，卸载包后它会被视为仍已安装的组件
      if (fresh && !removed) for (const id of unit.ids) fs.rmSync(path.join(deps.dir, id), { recursive: true, force: true });
      // 有记录而依赖清单中没有的为用户已卸载的包，不重新安装；装着的版本不比程序带的旧时不动
      const keep = removed || (!fresh && !listed) || (listed && cur !== null && compareVersions(unit.version, cur.version) <= 0);
      if (!keep) {
        // 组合包里的组件在组件项目里由其他包提供时，从 node_modules 和依赖清单中移除这些包
        let dropped = false;
        for (const other of unit.pack ? Object.keys(wanted) : []) {
          if (other === unit.name || !ComponentStore.idsIn(folderOf(other)).some(id => unit.ids.includes(id))) continue;
          fs.rmSync(folderOf(other), { recursive: true, force: true });
          delete wanted[other];
          delete record[other];
          changed = true;
          dropped = true;
          deps.log(`${other} replaced by ${unit.name}`, 'info', unit.label);
        }
        // 更新组合包时，新版本中增加的组件同样计为新装上的
        const had = !listed ? [] : unit.pack ? ComponentStore.idsIn(dest) : unit.ids;
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(unit.src, dest, { recursive: true });
        wanted[unit.name] = unit.version;
        added.push(...unit.ids.filter(id => !had.includes(id)));
        if (dropped) replacing.push(unit.name);
        deps.log(`${listed ? 'updated to' : 'installed'} ${unit.version}`, 'info', unit.label);
      }
    } catch (e) {
      deps.log(`cannot install ${unit.name}: ${errorText(e)}`, 'error', unit.label);
      continue;
    }
    record[unit.name] = unit.version;
    // 组合包取代的包的记录由组合包这一条接替
    for (const name of replaced) delete record[name];
    changed = true;
  }
  // 依赖清单只写 dependencies：项目名等别的字段由 Yarn.prepare 写(组件管理启动时随即调用)
  if (changed) {
    const sorted = Object.fromEntries(Object.entries(wanted).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(projectFile, JSON.stringify({ dependencies: sorted }, null, 2) + '\n');
    fs.writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n');
  }
  // 默认顺序里的位置；不在里面的排最后
  const rank = (id: string): number => {
    const at = deps.ids.indexOf(id);
    return at < 0 ? deps.ids.length : at;
  };
  return { added: added.map((id, at) => ({ id, at })).sort((a, b) => rank(a.id) - rank(b.id) || a.at - b.at).map(x => x.id), replaced: replacing };
}

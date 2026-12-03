// 预装组件：随程序带着的一组组件包(dist/components/<id>/，每个都是一个 npm 包的内容)。程序启动时把它们装进组件项目：
// 复制到 node_modules/<包名>/，在 package.json 的 dependencies 里写上精确版本，之后和从市场装的包一样换版本、卸载。
// preinstalled-versions.json 记着每个包上次是按哪个版本装的：没记过的是新的预装组件，装上；记着的只在程序带的版本比记的新时更新；
// 用户卸掉的、自己换过版本的不动。

import fs from 'node:fs';
import path from 'node:path';
import { PACKAGE_NAME } from '../../shared/market.ts';
import type { Log } from '../../shared/types.ts';
import { errorText, isObject } from '../../shared/util.ts';
import { compareVersions } from '../../shared/version.ts';
import { ComponentStore } from './store.ts';

const RECORD = 'preinstalled-versions.json';        // 组件项目里记「上次按哪个版本装的」的文件：包名 → 版本
const PACKAGE_JSON = 'package.json';   // 组件项目和每个包里都有的 package.json
const NODE_MODULES = 'node_modules';   // 组件项目里放包的文件夹

export interface PreinstalledDeps {
  bundled: string;                 // 程序带的预装组件所在的目录(每个预装组件一个文件夹，文件夹名是组件 id)
  ids: readonly string[];          // 预装组件的 id，按默认顺序
  dir: string;                     // 组件项目(数据文件夹的 components/)
  log: Log;
}

// 一个 JSON 文件里的「字符串 → 字符串」表；读不了、不是对象时为空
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

// 组件项目里装过的预装组件的包名(preinstalled-versions.json 里记着的)
export function preinstalledPackages(dir: string): string[] {
  return Object.keys(readMap(path.join(dir, RECORD)));
}

// 一个包文件夹里 package.json 写的包名和版本；读不了、包名不合规则时为 null
export function readPackage(dir: string): { name: string; version: string } | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, PACKAGE_JSON), 'utf8'));
    if (!isObject(raw)) return null;
    const { name, version } = raw;
    return typeof name === 'string' && PACKAGE_NAME.test(name) && typeof version === 'string' ? { name, version } : null;
  } catch {
    return null;
  }
}

// 把预装组件装进组件项目；返回这次新装上的组件 id(按默认顺序)
export function installPreinstalled(deps: PreinstalledDeps): string[] {
  const modules = path.join(deps.dir, NODE_MODULES);
  const recordFile = path.join(deps.dir, RECORD);
  const projectFile = path.join(deps.dir, PACKAGE_JSON);
  const record = readMap(recordFile);
  const wanted = readMap(projectFile, 'dependencies');
  const added: string[] = [];
  let changed = false;
  for (const id of deps.ids) {
    const src = path.join(deps.bundled, id);
    const manifest = ComponentStore.read(src);
    const pkg = readPackage(src);
    if (!manifest.ok || manifest.manifest.id !== id || !pkg || pkg.version !== manifest.manifest.version) {
      deps.log('bundled package is invalid', 'error', id);
      continue;
    }
    const dest = path.join(modules, ...pkg.name.split('/'));
    const recorded = record[pkg.name];
    const fresh = recorded === undefined;
    if (!fresh && compareVersions(pkg.version, recorded) <= 0) continue;
    const listed = Object.hasOwn(wanted, pkg.name);
    const cur = readPackage(dest);
    try {
      // 组件目录里同 id 的文件夹删掉：预装组件只以包的形式装着，留着它，卸掉包之后它会被当成还装着的组件
      if (fresh) fs.rmSync(path.join(deps.dir, id), { recursive: true, force: true });
      // 记着、而依赖清单里没有的是用户卸掉的，不装回来；装着的版本不比程序带的旧时不动
      const keep = (!fresh && !listed) || (listed && cur !== null && compareVersions(pkg.version, cur.version) <= 0);
      if (!keep) {
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(src, dest, { recursive: true });
        wanted[pkg.name] = pkg.version;
        if (!listed) added.push(id);
        deps.log(`${listed ? 'updated to' : 'installed'} ${pkg.version}`, 'info', id);
      }
    } catch (e) {
      deps.log(`cannot install ${pkg.name}: ${errorText(e)}`, 'error', id);
      continue;
    }
    record[pkg.name] = pkg.version;
    changed = true;
  }
  // 依赖清单只写 dependencies：项目名等别的字段由 Yarn.prepare 写(组件管理启动时紧接着调)
  if (changed) {
    const sorted = Object.fromEntries(Object.entries(wanted).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(projectFile, JSON.stringify({ dependencies: sorted }, null, 2) + '\n');
    fs.writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n');
  }
  return added;
}

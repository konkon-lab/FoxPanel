// 预装组件：随程序附带的一组包(单个组件的 dist/components/<id>/，组合包的 dist/packs/<包文件夹>/，每个都是一个 npm 包的内容)。
// 程序启动时把它们装进组件项目：复制到 node_modules/<包名>/，在依赖清单里写上精确版本，
// 之后和从市场装的包一样换版本、卸载。
// preinstalled-versions.json 记录每个包上次安装的版本：未记录的为新预装包，予以安装；已记录的仅在程序附带的版本较新时更新；
// 用户已卸载或自行更换过版本的保持不变。装着的一份不能使用时，不论版本高低均替换为程序附带的一份。
// 这份记录无法读取时按实际装着的包重建。
// 装上一个组合包时，组件项目里别的包提供了它里面的组件的，移除这些包(组件的设置和数据保持不变)。

import fs from 'node:fs';
import path from 'node:path';
import { readDataFile, replaceFile } from '../../shared/data-file.ts';
import { isPackName } from '../../shared/market.ts';
import type { Log } from '../logs.ts';
import { errorText, stringMap } from '../../shared/util.ts';
import { compareVersions } from '../../shared/version.ts';
import { loadNamed, loadPackage, packageIds, packDirs, readPackage, type LoadedPackage } from './package.ts';
import type { ComponentProject } from './project.ts';
import { reasonLog } from './sdk-range.ts';
import { Staging } from './staging.ts';

const RECORD = 'preinstalled-versions.json';        // 组件项目里记「上次按哪个版本装的」的文件：包名 → 版本

export interface PreinstalledDeps {
  version: string;                 // 程序版本
  bundled: string;                 // 程序附带的预装组件所在目录(每个预装组件一个文件夹，文件夹名是组件 id)
  packs: string;                   // 程序带的组合包所在的目录(每个包一个文件夹)
  ids: readonly string[];          // 预装组件的 id，按默认顺序
  project: ComponentProject;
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

// 组件项目里装过的预装包的包名(preinstalled-versions.json 里记着的)
export function preinstalledPackages(project: ComponentProject, log: Log): string[] {
  return Object.keys(stringMap(readDataFile(path.join(project.dir, RECORD), log).data));
}

// 按实际装着的重建版本记录：依赖清单里装着的包记装着的版本；组件由组件目录里的文件夹提供的(用户以 zip 安装)记程序带的版本，
// 使该文件夹保持不变；其余没有记录，按新预装包安装
function rebuildRecord(project: ComponentProject, units: readonly Unit[], wanted: Record<string, string>): Record<string, string> {
  const record: Record<string, string> = {};
  for (const unit of units) {
    const cur = Object.hasOwn(wanted, unit.name) ? readPackage(project.folderOf(unit.name)) : null;
    if (cur) record[unit.name] = cur.version;
    else if (unit.ids.some(id => fs.existsSync(path.join(project.dir, id)))) record[unit.name] = unit.version;
  }
  return record;
}

// 装着的一份：依赖清单里的包(listed)；不在清单里时是用户以 zip 安装的同 id 文件夹，组合包里的组件只随整个包安装，不看文件夹。
// 没有装着的为 null
function installedCopy({ project, version }: PreinstalledDeps, unit: Unit, listed: boolean): LoadedPackage | null {
  if (listed) return loadPackage(project.folderOf(unit.name), version);
  const [id] = unit.ids;
  if (unit.pack || id === undefined || !fs.existsSync(path.join(project.dir, id))) return null;
  return loadNamed(path.join(project.dir, id), id, version);
}

// 程序带的包：组合包(按文件夹名)在前，再是不在组合包里的预装组件(按默认顺序)；不能使用的跳过并记错误日志。
// 组合包要能使用、包名是组合包的、package.json 的版本等于 pack.json 的；
// 单个组件要能使用、文件夹名等于 id、包名是组件包的、package.json 的版本等于清单的
function bundledUnits(deps: PreinstalledDeps): Unit[] {
  const units: Unit[] = [];
  const packed = new Set<string>();
  const skip = (content: LoadedPackage, label: string): void => {
    deps.log(`bundled package cannot be used: ${content.ok ? 'package.json does not match its content' : reasonLog(content.reason)}`, 'error', label);
  };
  for (const src of packDirs(deps.packs)) {
    const label = path.basename(src);
    const content = loadPackage(src, deps.version);
    const pkg = readPackage(src);
    if (!content.ok || !content.pack || !pkg || !isPackName(pkg.name) || pkg.version !== content.pack.manifest.version) {
      skip(content, label);
      continue;
    }
    const ids = content.items.map(item => item.manifest.id);
    for (const id of ids) packed.add(id);
    units.push({ src, label, ...pkg, ids, pack: true });
  }
  for (const id of deps.ids) {
    if (packed.has(id)) continue;
    const src = path.join(deps.bundled, id);
    const content = loadNamed(src, id, deps.version);
    const pkg = readPackage(src);
    if (!content.ok || !pkg || isPackName(pkg.name) || pkg.version !== content.items[0].manifest.version) {
      skip(content, id);
      continue;
    }
    units.push({ src, label: id, ...pkg, ids: [id], pack: false });
  }
  return units;
}

// 把预装的包装进组件项目；返回新装上的组件 id：装上之前组件项目里没有的，包括用户卸载过的(按默认顺序，不在预装列表里的排在后面)
export function installPreinstalled(deps: PreinstalledDeps): string[] {
  const { project } = deps;
  const recordFile = path.join(project.dir, RECORD);
  const staging = new Staging(project.modules, deps.log);
  staging.dispose();   // 上次替换中断时旧文件夹放回原处，再查看装着什么
  const units = bundledUnits(deps);
  const wanted = project.dependencies();
  const { data, bad } = readDataFile(recordFile, deps.log);
  const record = bad ? rebuildRecord(project, units, wanted) : stringMap(data);
  const added: string[] = [];
  const replaced: { name: string; dir: string }[] = [];   // 由程序带的包取代的包和以 zip 安装的文件夹
  let changed = bad;   // 重建的记录要写回
  for (const unit of units) {
    const dest = project.folderOf(unit.name);
    const recorded = record[unit.name];
    const fresh = recorded === undefined;
    const listed = Object.hasOwn(wanted, unit.name);
    const copy = installedCopy(deps, unit, listed);
    const unusable = copy && !copy.ok ? copy.reason : null;
    if (!fresh && !unusable && compareVersions(unit.version, recorded) <= 0) continue;
    const cur = listed ? readPackage(dest) : null;
    changed = true;
    // 有记录而没有装着的为用户已卸载的包：不重新安装，只记下版本
    try {
      if (cur && !unusable && compareVersions(unit.version, cur.version) <= 0) {
        // 装着的版本不比程序带的旧：保持不变。清单里写的版本和装着的不同时(换好文件夹之后、保存清单之前中断)以装着的为准
        wanted[unit.name] = cur.version;
      } else if (fresh || listed || unusable) {
        // 组合包里的组件在组件项目里由其他包提供时，由组合包取代这些包；从 0.2、0.3 升级时必需：这些版本的各预装组件单独成包
        const others = unit.pack ? Object.keys(wanted).filter(name => name !== unit.name && packageIds(project.folderOf(name)).some(id => unit.ids.includes(id))) : [];
        // 装上之前已有的组件不计为新装上的：装着的这个包里的(无法读出 id 时视为全部已有)，被取代的包里的，组件目录里有同 id 文件夹的
        const own = listed ? packageIds(dest) : [];
        const had = new Set([
          ...(listed && !own.length ? unit.ids : own),
          ...others.flatMap(name => packageIds(project.folderOf(name))),
          ...unit.ids.filter(id => fs.existsSync(path.join(project.dir, id))),
        ]);
        staging.clear();
        fs.cpSync(unit.src, staging.fresh, { recursive: true });
        project.forgetLinks();
        staging.swapIn(dest);
        for (const name of others) {
          delete wanted[name];
          delete record[name];
          deps.log(`${name} replaced by ${unit.name}`, 'info', unit.label);
        }
        replaced.push(...others.map(name => ({ name, dir: project.folderOf(name) })));
        // 依赖清单中没有该包而有记录时按已卸载处理，所以文件夹在清单保存之后才删除
        if (unusable && !listed) replaced.push(...unit.ids.map(id => ({ name: id, dir: path.join(project.dir, id) })));
        wanted[unit.name] = unit.version;
        added.push(...unit.ids.filter(id => !had.has(id)));
        const why = unusable ? ` (the installed copy cannot be used: ${reasonLog(unusable)})` : '';
        deps.log(`${listed ? 'updated to' : 'installed'} ${unit.version}${why}`, 'info', unit.label);
      }
      // 用于从 0.1.0-beta 升级：该版本的预装组件是组件目录里的文件夹。预装组件只以包的形式安装，
      // 若保留同 id 的文件夹，卸载包后它会被视为仍已安装的组件，更新组合包时会被判为和已安装的组件重复
      const folders = fresh ? unit.ids.map(id => ({ id, dir: path.join(project.dir, id) })).filter(({ dir }) => fs.existsSync(dir)) : [];
      for (const { id, dir } of folders) {
        deps.log(`component folder replaced by ${unit.name}`, 'info', id);
        fs.rmSync(dir, { recursive: true, force: true });
      }
      record[unit.name] = unit.version;
    } catch (e) {
      // 没有记录新的版本，下次启动时重试
      deps.log(`cannot install ${unit.name}: ${errorText(e)}`, 'error', unit.label);
    }
  }
  staging.dispose();
  // 依赖清单在前、版本记录在后：两者之间中断时，下次按「清单里有、装着的版本不比程序带的旧」补记
  if (changed) {
    project.write(wanted);
    replaceFile(recordFile, JSON.stringify(record, null, 2) + '\n');
  }
  // 清单里已没有被取代的包，最后删除被取代的文件夹；残留的包不会被读取，残留的以 zip 安装的文件夹由包覆盖
  for (const { name, dir } of replaced) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      deps.log(`cannot remove ${name}: ${errorText(e)}`, 'warn');
    }
  }
  // 默认顺序里的位置；不在里面的排最后
  const rank = (id: string): number => {
    const at = deps.ids.indexOf(id);
    return at < 0 ? deps.ids.length : at;
  };
  return added.map((id, at) => ({ id, at })).sort((a, b) => rank(a.id) - rank(b.id) || a.at - b.at).map(x => x.id);
}

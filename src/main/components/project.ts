// 组件项目：数据文件夹的 components/，组件包和组合包以 npm 包的形式安装在其中的 node_modules/ 里(见 docs/market.md)。
// 包的位置、package.json 的读写和卸载均在这里；运行 yarn 见 yarn.ts。

import fs from 'node:fs';
import path from 'node:path';
import type { Log } from '../logs.ts';
import { readDataFile, replaceFile } from '../../shared/data-file.ts';
import { stringMap } from '../../shared/util.ts';
import { installedPackages } from './package.ts';

export const NODE_MODULES = 'node_modules';   // 组件项目里放包的文件夹
export const PACKAGE_JSON = 'package.json';
const LINKS = '.yarn-state.yml';              // NODE_MODULES 里 yarn 的安装记录：各文件夹装着哪个包的哪个版本
const NAME = 'foxpanel-components';           // package.json 的 name
const SOURCE = 'market';                      // 运行日志里的来源

export class ComponentProject {
  readonly dir: string;       // 组件项目的文件夹
  readonly modules: string;   // 放包的文件夹
  private readonly log: Log;

  constructor(dir: string, log: Log) {
    this.dir = dir;
    this.modules = path.join(dir, NODE_MODULES);
    this.log = (text, level) => log(text, level, SOURCE);
  }

  // 一个包所在的文件夹
  folderOf(name: string): string {
    return path.join(this.modules, name);
  }

  // 装着的组件包：包名 → 版本范围。package.json 存在而无法读取时，按 node_modules 里装着的包重建并写回
  dependencies(): Record<string, string> {
    const { data, bad } = readDataFile(path.join(this.dir, PACKAGE_JSON), this.log);
    if (!bad) return stringMap(data['dependencies']);
    const found = installedPackages(this.modules);
    this.write(found);
    this.log(`${PACKAGE_JSON} rebuilt from ${NODE_MODULES}: ${Object.keys(found).length} packages`, 'warn');
    return found;
  }

  // 替换依赖清单：写出完整的 package.json，各包按名字排序，与 yarn 写出的次序一致
  write(dependencies: Readonly<Record<string, string>>): void {
    const sorted = Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : 1)));
    // type: module：组件文件夹里的入口文件是 ES 模块
    this.put(PACKAGE_JSON, JSON.stringify({ name: NAME, private: true, type: 'module', dependencies: sorted }, null, 2) + '\n');
  }

  // 删除 yarn 的安装记录，不经 yarn 更换包的文件夹时调用：yarn 不写入记录中已有的版本，没有记录时下次运行重写全部包的文件夹
  forgetLinks(): void {
    fs.rmSync(path.join(this.modules, LINKS), { force: true });
  }

  // 移除一个包：删除它的文件夹，再从依赖清单中移除；文件夹无法删除时抛出异常，依赖清单不变
  drop(name: string): void {
    fs.rmSync(this.folderOf(name), { recursive: true, force: true });
    const { [name]: _, ...rest } = this.dependencies();
    this.write(rest);
  }

  // 写一个项目文件；内容没有变化时不写
  put(name: string, text: string): void {
    const file = path.join(this.dir, name);
    try {
      if (fs.readFileSync(file, 'utf8') === text) return;
    } catch {
      // 不存在或无法读取：写入一份
    }
    fs.mkdirSync(this.dir, { recursive: true });
    replaceFile(file, text);
  }
}

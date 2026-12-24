// 以 zip 安装的组件：在组件目录里各占一个 <id>/ 文件夹。选择 zip 后解压到暂存文件夹并检查，确认后安装；
// 卸载和移除不能使用的组件时删除对应的文件夹。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isComponentId } from '../../shared/manifest.ts';
import type { ComponentPreview } from '../../shared/public/components.ts';
import type { Manifest } from '../../shared/public/manifest.ts';
import { errorText } from '../../shared/util.ts';
import type { Log } from '../logs.ts';
import { systemProgram } from '../paths.ts';
import { isPack, loadSingle, MANIFEST, missingFiles, readManifest, unusableOf } from './package.ts';
import { Staging } from './staging.ts';
import type { ComponentStore } from './store.ts';

// 解压出的内容里的包文件夹(带 component.json 或 pack.json)：最外层，或唯一的子文件夹；没有时为 null
function rootOf(dir: string): string | null {
  const holds = (at: string): boolean => fs.existsSync(path.join(at, MANIFEST)) || isPack(at);
  if (holds(dir)) return dir;
  const [sub, ...more] = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(dir, e.name));
  return sub !== undefined && !more.length && holds(sub) ? sub : null;
}

export class ZipComponents {
  private readonly dir: string;   // 组件目录
  private readonly catalog: Pick<ComponentStore, 'packOf' | 'unusable'>;
  private readonly staging: Staging;   // 待确认的 zip 解压在组件目录下的暂存文件夹里
  private readonly version: string;    // 程序版本
  private staged: { root: string; manifest: Manifest } | null = null;

  constructor(dir: string, catalog: Pick<ComponentStore, 'packOf' | 'unusable'>, version: string, log: Log) {
    this.dir = dir;
    this.catalog = catalog;
    this.version = version;
    this.staging = new Staging(dir, log);
  }

  // 组件 id 由装着的 npm 组合包提供时抛出异常：这样的组件不能再以 zip 装一份
  private refusePacked(id: string): void {
    const pack = this.catalog.packOf(id);
    if (pack !== undefined) throw new Error(`${id} 属于已安装的组合包 ${pack}，不能以 zip 安装；需先卸载该组合包`);
  }

  // 解压 .zip 并检查，确认后安装；component.json 可以在最外层或唯一的子文件夹里。
  // 组合包不支持以此方式安装；id 属于装着的 npm 组合包的组件也不能
  stage(zip: string): ComponentPreview {
    this.staged = null;
    const tmp = this.staging.fresh;
    try {
      this.staging.clear();
      fs.mkdirSync(tmp, { recursive: true });
      // bsdtar 可解压 zip，不会解压出 .. 和绝对路径
      execFileSync(systemProgram('tar.exe'), ['-xf', zip, '-C', tmp], { windowsHide: true });
      const root = rootOf(tmp);
      if (root === null) throw new Error(`包里没有 ${MANIFEST}`);
      const r = loadSingle(root, this.version);
      if (!r.ok) {
        this.discard();
        return { ok: false, unusable: unusableOf(r, path.basename(zip)) };
      }
      const [{ manifest: m, code }] = r.items;
      this.refusePacked(m.id);
      const [missing] = missingFiles(m, root);
      if (missing !== undefined) throw new Error(missing);
      const old = readManifest(path.join(this.dir, m.id));
      this.staged = { root, manifest: m };
      return { ok: true, manifest: m, code, replaces: old.ok ? old.manifest.version : null };
    } catch (e) {
      this.discard();
      return { ok: false, error: errorText(e) };
    }
  }

  // 已选择、待确认的组件 id
  get stagedId(): string | null {
    return this.staged?.manifest.id ?? null;
  }

  // 放弃已选择的组件，删除暂存文件夹；启动时也调用：放回上次替换中断时挪开的旧版本，清除遗留的内容
  discard(): void {
    this.staged = null;
    this.staging.dispose();
  }

  // 安装已选择的组件：整个文件夹替换同 id 的旧版本，失败时旧版本保持不变；返回已安装组件的清单。id 属于装着的 npm 组合包时不装
  install(): Manifest {
    const s = this.staged;
    if (!s) throw new Error('尚未选择组件');
    try {
      this.refusePacked(s.manifest.id);
      this.staging.swapIn(path.join(this.dir, s.manifest.id), s.root);
      return s.manifest;
    } finally {
      this.discard();
    }
  }

  // 卸载组件目录里的组件(不动开发文件夹和 npm 包)；id 格式无效时不构造路径
  remove(id: string): void {
    if (!isComponentId(id)) throw new Error('组件不存在');
    const dir = path.join(this.dir, id);
    if (!readManifest(dir).ok && !this.catalog.unusable.some(u => u.folder === dir)) throw new Error('组件不存在');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 删除组件目录里一个不能使用的文件夹
  removeUnusable(folder: string): void {
    if (!this.catalog.unusable.some(u => u.folder === folder && u.source.kind === 'zip')) throw new Error('文件夹不存在');
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// 以 zip 安装的组件：在组件目录里各占一个 <id>/ 文件夹。选择 zip 后解压到暂存文件夹并检查，确认后安装；
// 卸载和移除不能加载的组件时删除对应的文件夹。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isComponentId } from '../../shared/manifest.ts';
import type { ComponentPreview } from '../../shared/public/components.ts';
import type { Manifest } from '../../shared/public/manifest.ts';
import { errorText } from '../../shared/util.ts';
import type { Log } from '../logs.ts';
import { systemProgram } from '../paths.ts';
import { isPack, loadComponent, MANIFEST, missingFiles, NO_PACK_HERE, readManifest } from './package.ts';
import { Staging } from './staging.ts';
import type { ComponentStore } from './store.ts';

export class ZipComponents {
  private readonly dir: string;   // 组件目录
  private readonly catalog: Pick<ComponentStore, 'packOf' | 'broken'>;
  private readonly staging: Staging;   // 待确认的 zip 解压在组件目录下的暂存文件夹里
  private staged: { root: string; manifest: Manifest } | null = null;

  constructor(dir: string, catalog: Pick<ComponentStore, 'packOf' | 'broken'>, log: Log) {
    this.dir = dir;
    this.catalog = catalog;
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
      let root = tmp;
      if (isPack(root)) throw new Error(NO_PACK_HERE);
      if (!fs.existsSync(path.join(root, MANIFEST))) {
        const [sub, ...more] = fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory());
        if (sub && !more.length && isPack(path.join(root, sub.name))) throw new Error(NO_PACK_HERE);
        if (!sub || more.length || !fs.existsSync(path.join(root, sub.name, MANIFEST))) throw new Error(`包里没有 ${MANIFEST}`);
        root = path.join(root, sub.name);
      }
      const r = loadComponent(root);
      if (!r.ok) throw new Error(r.errors.join('；'));
      const m = r.item.manifest;
      this.refusePacked(m.id);
      const [missing] = missingFiles(m, root);
      if (missing !== undefined) throw new Error(missing);
      const old = readManifest(path.join(this.dir, m.id));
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

  // 放弃已选择的组件，删除暂存文件夹；启动时也调用，清除上次中断时遗留的内容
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
    if (!readManifest(dir).ok && !this.catalog.broken.some(b => b.folder === dir)) throw new Error('组件不存在');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // 删掉组件目录里一个不能加载的文件夹
  removeBroken(folder: string): void {
    const b = this.catalog.broken.find(x => x.folder === folder && x.source.kind === 'zip');
    if (!b) throw new Error('文件夹不存在');
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

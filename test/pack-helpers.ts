// 组合包测试共用：在临时文件夹里写一个组合包。

import fs from 'node:fs';
import path from 'node:path';
import { SDK } from './sdk-fixture.ts';

export interface PackFixture {
  version?: string;                       // 包和各组件的版本，默认 1.0.0
  members: readonly (string | { id: string; folder?: string; extra?: Record<string, unknown> })[];   // 各组件；只写 id 时子文件夹名取 id 的后一段
  main?: string;                          // 主组件的 id
  pkg?: string | null;                    // package.json 的包名；null = 不写 package.json
  pack?: Record<string, unknown>;         // 覆盖 pack.json 的字段
}

// id 的后一段(子文件夹名)
export const folderOf = (id: string): string => id.split('.')[1] ?? id;

// 写一个组合包 dir：pack.json、package.json 和各组件的子文件夹(清单 + 入口；默认是带 page 入口、提供同名服务的服务组件)
export function writePack(dir: string, f: PackFixture): string {
  const version = f.version ?? '1.0.0';
  const members = f.members.map(m => (typeof m === 'string' ? { id: m } : m)).map(m => ({ folder: folderOf(m.id), extra: {}, ...m }));
  fs.mkdirSync(dir, { recursive: true });
  for (const m of members) {
    const at = path.join(dir, m.folder);
    const manifest: Record<string, unknown> = { id: m.id, name: m.id, version, author: 'test', license: 'MIT', provides: { [folderOf(m.id)]: {} }, page: 'page.js', ...m.extra };
    fs.mkdirSync(at, { recursive: true });
    fs.writeFileSync(path.join(at, 'component.json'), JSON.stringify(manifest));
    for (const k of ['page', 'main', 'window']) {
      const entry = manifest[k];
      if (typeof entry === 'string') fs.writeFileSync(path.join(at, entry), `// ${m.id} ${version}`);
    }
  }
  const main = members.find(m => m.id === f.main)?.folder;
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({
    name: 'Pack', version, sdk: SDK, components: members.map(m => m.folder), ...(main === undefined ? {} : { main }), ...f.pack,
  }));
  if (f.pkg !== null) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: f.pkg ?? 'foxpanel-pack-x', version }));
  return dir;
}

// 组合包的市场摘要(package.json 的 foxpanel 字段)
export function packSummary(ids: readonly string[], main?: string): object {
  return { pack: { name: 'Pack', ...(main === undefined ? {} : { main }) }, components: ids.map(id => ({ id, form: 'service', name: id, code: true })) };
}

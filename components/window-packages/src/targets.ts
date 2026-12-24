// 依赖管理页的各行和每行「目标版本」下拉能选的值：一个组件一行，一个组合包的全部组件合成一行；
// 从 npm 安装的可选择仓库中的各版本(新版本在前)，其余仅有当前版本；末项为「移除」，含保护名单内组件的行不提供该项。
import { compareVersions } from '@konkon-lab/foxpanel-window';
import type { ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { packKey, packOf } from '../../_shared/window/packs.ts';
import { isProtected } from '../../_shared/window/protect.ts';

export const REMOVE = '__remove';   // 「移除」项的值(不与任何版本号重复)

// 表格里的一行：一个组件，或一个组合包
export interface Entry {
  key: string;             // 组件 id；组合包取其在组件页所在层级的 key
  pack?: PackInfo;         // 组合包
  rows: ComponentRow[];    // 这一行的组件；组合包按包里的顺序
  ids: string[];
  npm?: string;            // 从 npm 装的：包名
  version: string;
  dev: boolean;            // 开发者模式从文件夹加载的
}

// 将组件列表归并为各行：组合包位于其首个组件的位置
export function entriesOf(rows: readonly ComponentRow[], packs: readonly PackInfo[]): Entry[] {
  const entries = new Map<string, Entry>();
  for (const r of rows) {
    const pack = packOf(r, packs);
    const key = pack ? packKey(pack.name) : r.id;
    const e = entries.get(key);
    if (e) {
      e.rows.push(r);
      continue;
    }
    entries.set(key, { key, rows: [r], ids: [], version: pack?.version ?? r.version, dev: r.dev, ...(pack ? { pack } : {}), ...(r.npm === undefined ? {} : { npm: r.npm }) });
  }
  return [...entries.values()].map(e => {
    const order = e.pack?.ids ?? [];
    const sorted = [...e.rows].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    return { ...e, rows: sorted, ids: sorted.map(r => r.id) };
  });
}

// 可更新到的版本：仓库中最新的版本，比已装的新时才有
export function updateOf(e: Pick<Entry, 'npm' | 'version'>, versions: Readonly<Record<string, string[]>>): string | null {
  const latest = e.npm ? versions[e.npm]?.[0] : undefined;
  return latest !== undefined && compareVersions(latest, e.version) > 0 ? latest : null;
}

// versions：包名 → 仓库中的版本；尚未读取时仅提供当前版本
export function targetValues(e: Pick<Entry, 'ids' | 'npm' | 'version'>, versions: Readonly<Record<string, string[]>>): string[] {
  const list = e.npm ? versions[e.npm] ?? [e.version] : [e.version];
  return e.ids.some(isProtected) ? list : [...list, REMOVE];
}

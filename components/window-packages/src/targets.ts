// 依赖管理页的各行和每行「目标版本」下拉能选的值：一个组件一行，一个组合包的全部组件合成一行，不能使用的包各一行；
// 从 npm 安装的列出仓库中的各版本(新版本在前)，不能用于当前程序的附原因；其余仅有当前版本；末项为「移除」，含保护名单内组件的行不提供该项。
import { compareVersions, fox } from '@konkon-lab/foxpanel-window';
import type { ComponentRow, InstallResult, MarketVersion, PackInfo, UnusableInstalled, UnusableReason } from '@konkon-lab/foxpanel-sdk';
import { packKey, packOf } from '../../_shared/window/packs.ts';
import { isProtected } from '../../_shared/window/protect.ts';
import { canUpdate } from '../../_shared/window/unusable.ts';

export const REMOVE = '__remove';   // 「移除」项的值(不与任何版本号重复)

// 表格里的一行：一个组件，或一个组合包；不能使用的包不分组件和组合包，信息在 broken 里
export interface Entry {
  key: string;                  // 组件 id；组合包取其在组件页所在层级的 key，不能使用的包取它的文件夹
  pack?: PackInfo;              // 组合包
  broken?: UnusableInstalled;   // 不能使用的包
  rows: ComponentRow[];         // 这一行的组件；组合包按包里的顺序，不能使用的包为空
  ids: string[];
  npm?: string;                 // 从 npm 装的：包名
  version: string | null;       // 不能使用的包无法读取版本时为 null
  dev: boolean;                 // 开发者模式从文件夹加载的
}

// 将组件列表归并为各行：组合包位于其首个组件的位置，不能使用的包排在最后
export function entriesOf(rows: readonly ComponentRow[], packs: readonly PackInfo[], unusable: readonly UnusableInstalled[]): Entry[] {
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
  return [
    ...[...entries.values()].map(e => {
      const order = e.pack?.ids ?? [];
      const sorted = [...e.rows].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      return { ...e, rows: sorted, ids: sorted.map(r => r.id) };
    }),
    ...unusable.map((broken): Entry => ({
      key: broken.folder, broken, rows: [], ids: broken.ids, version: broken.version, dev: broken.dev, ...(broken.npm === undefined ? {} : { npm: broken.npm }),
    })),
  ];
}

// 包名 → 仓库中的各版本，新的在前；尚未读取的包不在里面
export type Versions = Readonly<Record<string, readonly MarketVersion[]>>;

// 可更新到的版本：仓库中能用于当前程序的最新版本，能从已装的版本更新到它时才有(见 canUpdate)
export function updateOf(e: Pick<Entry, 'npm' | 'version' | 'broken'>, versions: Versions): string | null {
  const latest = e.npm ? versions[e.npm]?.find(v => v.reason === null)?.version : undefined;
  return latest !== undefined && canUpdate(e.version, e.broken !== undefined, latest) ? latest : null;
}

// 已装的是仓库中最新的版本；仓库中有更新的版本而不能用于当前程序、或版本无法读取、尚未读取时为假
export function isLatest(e: Pick<Entry, 'npm' | 'version'>, versions: Versions): boolean {
  const newest = e.npm ? versions[e.npm]?.[0]?.version : undefined;
  return newest !== undefined && e.version !== null && compareVersions(newest, e.version) <= 0;
}

// 「目标版本」的一项：版本号或 REMOVE，和不能选用的原因(能选用时为 null)
export interface TargetValue {
  value: string;
  reason: UnusableReason | null;
}

// 「目标版本」的各项；仓库中的版本尚未读取时仅提供当前版本。当前版本始终能选(即不更改)
export function targetValues(e: Pick<Entry, 'ids' | 'npm' | 'version'>, versions: Versions): TargetValue[] {
  const list = (e.npm ? versions[e.npm] : undefined) ?? (e.version === null ? [] : [{ version: e.version, reason: null }]);
  const values = list.map(v => ({ value: v.version, reason: v.version === e.version ? null : v.reason }));
  return e.ids.some(isProtected) ? values : [...values, { value: REMOVE, reason: null }];
}

// 对一行的更改：将 npm 包更换为另一版本；移除一个组件，它所在的组合包整个随之卸载；按文件夹移除不能使用的包
export type Change =
  | { kind: 'version'; npm: string; version: string }
  | { kind: 'remove'; id: string }
  | { kind: 'removeFolder'; folder: string };

// 「目标版本」选中 value 时的更改；选中当前版本时没有更改，为 null
export function changeTo(e: Entry, value: string): Change | null {
  if (value === REMOVE) return e.broken ? { kind: 'removeFolder', folder: e.broken.folder } : { kind: 'remove', id: e.ids[0] ?? e.key };
  return e.npm === undefined || value === e.version ? null : { kind: 'version', npm: e.npm, version: value };
}

// 一项更改在「目标版本」中对应的值
export const valueOf = (c: Change): string => (c.kind === 'version' ? c.version : REMOVE);

// 执行一项更改，仅发送一次请求
export function applyChange(c: Change): Promise<InstallResult> {
  if (c.kind === 'version') return fox.compNpm({ op: 'add', name: c.npm, version: c.version });
  return c.kind === 'remove' ? fox.compRemove(c.id) : fox.compRemoveUnusable(c.folder);
}

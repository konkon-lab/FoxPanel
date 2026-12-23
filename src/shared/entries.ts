// 组件的入口种类：源文件 src/<名字>.ts 打成 <名字>.js。清单校验、组件目录、构建脚本和测试都按这张表。

import type { Manifest } from './public/manifest.ts';

// 值是清单里写它的字段；null = 清单里不写，由组件的主进程代码自己加载(画布页面、工作线程)
export const ENTRIES = {
  page: 'page',
  media: 'media',
  panel: 'panel.page',
  canvas: null,
  window: 'window',
  main: 'main',
  worker: null,
} as const;

type Entries = typeof ENTRIES;
export type EntryName = keyof Entries;
// 清单里写着的入口
export type ListedEntry = { [K in EntryName]: Entries[K] extends null ? never : K }[EntryName];
// 其中直接是清单最外层字段的
type TopEntry = { [K in EntryName]: Entries[K] extends K ? K : never }[EntryName];

export const ENTRY_NAMES = Object.keys(ENTRIES) as readonly EntryName[];
export const LISTED_ENTRIES = ENTRY_NAMES.filter((name): name is ListedEntry => ENTRIES[name] !== null);
export const TOP_ENTRIES = LISTED_ENTRIES.filter((name): name is TopEntry => ENTRIES[name] === name);

// 清单里写的这个入口的文件(包内路径)；没写时为 undefined
export const entryFile = (m: Manifest, name: ListedEntry): string | undefined => (name === 'panel' ? m.panel?.page : m[name]);

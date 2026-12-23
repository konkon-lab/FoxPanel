import { Active, kept as keptOf, singleOf as singleKeyOf, withoutEvery as dropEvery } from '../src/main/components/active.ts';
import type { Installed } from '../src/main/components/package.ts';
import type { ComponentStore } from '../src/main/components/store.ts';
import type { Manifest } from '../src/shared/manifest.ts';
import type { ComponentSettings } from '../src/shared/types.ts';

// 测试用：按一个组件目录的扫描结果和一份设置，取在用与生效的各项判定。

// 没有任何内容的组件设置
export const EMPTY: ComponentSettings = { order: [], off: [], config: {}, chosen: {}, dev: [], devMode: false, groups: [], folded: [], names: {}, market: { registry: 'https://registry.npmmirror.com', scripts: false } };

export const viewOf = (store: ComponentStore, s: ComponentSettings): Active => new Active(store.loaded, s);

export const active = (store: ComponentStore, s: ComponentSettings): readonly Installed[] => viewOf(store, s).list;
export const providers = (store: ComponentStore, name: string, s: ComponentSettings): string[] => viewOf(store, s).providers(name);
export const servingId = (store: ComponentStore, name: string, s: ComponentSettings): string | undefined => viewOf(store, s).servingId(name);
export const sole = (store: ComponentStore, s: ComponentSettings): Map<string, string> => viewOf(store, s).sole();
export const kept = (store: ComponentStore, before: ReadonlyMap<string, string>, s: ComponentSettings): ComponentSettings => keptOf(store.loaded, before, s);
export const withoutEvery = (store: ComponentStore, s: ComponentSettings): ComponentSettings => dropEvery(store.loaded, s);
export const singleOf = (store: ComponentStore, m: Manifest): string | null => singleKeyOf(store.loaded, m);

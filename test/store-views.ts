import assert from 'node:assert/strict';
import path from 'node:path';
import { Active, kept as keptOf, singleOf as singleKeyOf, withoutEvery as dropEvery } from '../src/main/components/active.ts';
import type { Installed } from '../src/main/components/package.ts';
import * as plans from '../src/main/components/plans.ts';
import { componentRows } from '../src/main/components/rows.ts';
import { ComponentStore, type ComponentStoreDeps } from '../src/main/components/store.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import type { ComponentRow, ComponentSettings } from '../src/shared/public/components.ts';
import type { CodeComponent } from '../src/shared/public/fox.ts';
import type { AppInfo, PanelInfo } from '../src/shared/public/main.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import type { CanvasPlan, MediaPlan, PanelPlan } from '../src/shared/types.ts';
import type { XrFragment } from '../src/shared/xr-thread.ts';

// 测试用：建立组件目录；按它的扫描结果和一份设置，取在用与生效的各项判定、组件管理的列表和各运行环境的计划；内存里的组件。

// 不存在的文件夹：程序没有附带组合包
export const NO_PACKS = path.join(import.meta.dirname, 'no-packs');

// 一个组件目录；未给出的几项按安装版、没有附带组合包、没有只在这次运行加载的组件，日志不记录
export const storeOf = (deps: Pick<ComponentStoreDeps, 'version' | 'project' | 'preinstalled'> & Partial<ComponentStoreDeps>): ComponentStore =>
  new ComponentStore({ packs: NO_PACKS, workspace: false, extra: [], log: () => undefined, ...deps });

// 没有任何内容的组件设置
export const EMPTY: ComponentSettings = { off: [], config: {}, chosen: {}, dev: [], devMode: false, groups: [], folded: [], names: {}, market: { registry: 'https://registry.npmmirror.com', scripts: false } };

// 一个以 zip 安装的组件，由清单直接得出，不读磁盘；extra 是清单里的其他字段
export function installed(id: string, extra: Record<string, unknown> = {}): Installed {
  const r = parseManifest({ id, name: id, version: '1.0.0', author: 'test', license: 'MIT', ...extra });
  if (!r.ok) assert.fail(`${id}: ${r.errors.join('; ')}`);
  return { dir: `/components/${id}`, manifest: r.manifest, code: true, source: { kind: 'zip' } };
}

export const viewOf = (store: ComponentStore, s: ComponentSettings): Active => new Active(store.loaded, s);

export const active = (store: ComponentStore, s: ComponentSettings): readonly Installed[] => viewOf(store, s).list;
export const providers = (store: ComponentStore, name: string, s: ComponentSettings): string[] => viewOf(store, s).providers(name);
export const servingId = (store: ComponentStore, name: string, s: ComponentSettings): string | undefined => viewOf(store, s).servingId(name);
export const sole = (store: ComponentStore, s: ComponentSettings): Map<string, string> => viewOf(store, s).sole();
export const kept = (store: ComponentStore, before: ReadonlyMap<string, string>, s: ComponentSettings): ComponentSettings => keptOf(store.loaded, before, s);
export const withoutEvery = (store: ComponentStore, s: ComponentSettings): ComponentSettings => dropEvery(store.loaded, s);
export const singleOf = (store: ComponentStore, m: Manifest): string | null => singleKeyOf(store.loaded, m);

// 不能使用的各包里清单的错误，连成一句
export const errorsOf = (store: ComponentStore): string =>
  store.unusable.flatMap(({ reason }) => (reason.kind === 'invalid' ? reason.errors : [])).join('；');

export const rowsOf = (store: ComponentStore, s: ComponentSettings, secretSet: (id: string, key: string) => boolean): ComponentRow[] => componentRows(viewOf(store, s), secretSet, () => '');
export const appComponents = (store: ComponentStore, s: ComponentSettings): AppInfo['components'] => plans.appComponents(viewOf(store, s));
export const mainComponents = (store: ComponentStore, s: ComponentSettings): plans.MainComponent[] => plans.mainComponents(viewOf(store, s));
export const panelInfos = (store: ComponentStore, s: ComponentSettings): PanelInfo[] => plans.panelInfos(viewOf(store, s));
export const panelPlans = (store: ComponentStore, s: ComponentSettings): PanelPlan[] => plans.panelPlans(viewOf(store, s));
export const mediaPlan = (store: ComponentStore, s: ComponentSettings): MediaPlan => plans.mediaPlan(viewOf(store, s));
export const canvasPlan = (store: ComponentStore, id: string, entry: string, s: ComponentSettings): CanvasPlan | null => plans.canvasPlan(viewOf(store, s), id, entry);
export const windowComponents = (store: ComponentStore, s: ComponentSettings): CodeComponent[] => plans.windowComponents(viewOf(store, s));
export const xrFragments = (store: ComponentStore, s: ComponentSettings): XrFragment[] => plans.xrFragments(viewOf(store, s));
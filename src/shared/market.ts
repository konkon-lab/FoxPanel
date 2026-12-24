// npm 上的组件包和组合包(docs/market.md)：包名、关键词、package.json 的 foxpanel 字段(市场用的摘要)。

import { isComponentId, needsOf, providesOf, shapeOf } from './manifest.ts';
import type { PackManifest, PackMember } from './pack.ts';
import type { Text } from './public/base.ts';
import type { MarketSummary } from './public/components.ts';
import { COMPONENT_FORMS, type ComponentForm, type Manifest } from './public/manifest.ts';
import { isText, SLUG } from './schema.ts';
import { isObject } from './util.ts';

export const KEYWORD = 'foxpanel-component';
export const SDK_PACKAGE = '@konkon-lab/foxpanel-sdk';
// 包名：foxpanel-component-<名字> 或 @作者/foxpanel-component-<名字>
export const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?foxpanel-component-[a-z0-9][a-z0-9._~-]*$/;
// 组合包的包名：foxpanel-pack-<名字> 或 @作者/foxpanel-pack-<名字>
export const PACK_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?foxpanel-pack-[a-z0-9][a-z0-9._~-]*$/;
export const isPackName = (v: unknown): v is string => typeof v === 'string' && PACK_NAME.test(v);
// 是组件包或组合包的包名
export const isPackageName = (v: unknown): v is string => typeof v === 'string' && (PACKAGE_NAME.test(v) || PACK_NAME.test(v));

// npm 包的 package.json 里写的适用程序版本(SDK 的版本即程序版本)，没写时为 undefined；是否合格由 checkSdk 判断
export const sdkOf = (pkg: Readonly<Record<string, unknown>>): unknown => (isObject(pkg['peerDependencies']) ? pkg['peerDependencies'][SDK_PACKAGE] : undefined);

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every(x => typeof x === 'string') ? v as string[] : undefined);
const isForm = (v: unknown): v is ComponentForm => (COMPONENT_FORMS as readonly unknown[]).includes(v);

// 读 foxpanel 字段；不合格时为 null
export function parseSummary(o: unknown): MarketSummary | null {
  if (!isObject(o)) return null;
  const form = o['form'];
  if (!isComponentId(o['id']) || !isForm(form) || !isText(o['name'])) return null;
  // 部件和数据要带 of(插槽名、服务名)，其他形式无此字段
  const of = o['of'];
  const named = form === 'part' || form === 'data';
  if (named !== (typeof of === 'string' && SLUG.test(of))) return null;
  const out: MarketSummary = { id: o['id'], form, name: o['name'], code: o['code'] === true };
  if (named && typeof of === 'string') out.of = of;
  if (isText(o['description'])) out.description = o['description'];
  const provides = strings(o['provides']);
  const requires = strings(o['requires']);
  if (provides) out.provides = provides;
  if (requires) out.requires = requires;
  return out;
}

// 由清单生成 foxpanel 字段(打包脚本用)
export function summaryOf(m: Manifest, code: boolean): MarketSummary {
  const out: MarketSummary = { id: m.id, ...shapeOf(m), name: m.name, code };
  if (m.description !== undefined) out.description = m.description;
  const provides = providesOf(m);
  if (provides.length) out.provides = provides;
  const requires = needsOf(m);
  if (requires.length) out.requires = requires;
  return out;
}

// 组合包的 package.json 的 foxpanel 字段
export interface PackSummary {
  pack: {
    name: Text;
    description?: Text;
    main?: string;          // 主组件的 id
  };
  components: MarketSummary[];    // 包里各组件的摘要，顺序同 pack.json
}

// 读组合包的 foxpanel 字段；有一个组件的摘要不合格、id 重复、main 不是其中一个的 id 时为 null
export function parsePackSummary(o: unknown): PackSummary | null {
  if (!isObject(o) || !isObject(o['pack']) || !Array.isArray(o['components']) || !o['components'].length) return null;
  const { name, description, main } = o['pack'];
  if (!isText(name)) return null;
  const components: MarketSummary[] = [];
  const ids = new Set<string>();
  for (const item of o['components'] as unknown[]) {
    const summary = parseSummary(item);
    if (!summary || ids.has(summary.id)) return null;
    ids.add(summary.id);
    components.push(summary);
  }
  const out: PackSummary = { pack: { name }, components };
  if (isText(description)) out.pack.description = description;
  if (main !== undefined) {
    if (typeof main !== 'string' || !ids.has(main)) return null;
    out.pack.main = main;
  }
  return out;
}

// 由 pack.json 和包里各组件的清单生成组合包的 foxpanel 字段(打包脚本用)；code 是带代码的组件 id
export function packSummaryOf(pack: PackManifest, members: readonly PackMember[], code: ReadonlySet<string>): PackSummary {
  const out: PackSummary = { pack: { name: pack.name }, components: members.map(m => summaryOf(m.manifest, code.has(m.manifest.id))) };
  if (pack.description !== undefined) out.pack.description = pack.description;
  const main = members.find(m => m.folder === pack.main)?.manifest.id;
  if (main !== undefined) out.pack.main = main;
  return out;
}

// 组件设置(ComponentSettings)：从配置文件和预装列表读出来并收窄、按清单给出各组件的设置值、把主窗口的改动并进去、
// 打开一个组件依赖的组件、卸载组件后清除其设置、按装着的组合包规整分组、组合包取代组件包时领头的组件在分组里的位置。

import fs from 'node:fs';
import path from 'node:path';
import { defaultConfig, needsOf, ownerKey, singleKey, singleSlots, type Manifest, type SettingDef } from '../../shared/manifest.ts';
import { DEFAULT_MARKET, type ComponentGroup, type ComponentPatch, type ComponentSettings, type MarketSettings, type PackInfo } from '../../shared/types.ts';
import { isObject } from '../../shared/util.ts';
import type { Installed } from './store.ts';

const NAME_MAX = 40;                      // 分组名、显示名的最大长度(字符)
const GROUP_ID = /^[a-z0-9-]{1,32}$/;     // 分组 id 的格式

// secret 类型的设置项
export type SecretDef = Extract<SettingDef, { type: 'secret' }>;

// 配置文件里的组件设置：缺的项用默认值，格式无效的项予以舍弃；没有 groups 时用预装列表(preinstalledDir 下)的分组
export function readComponents(raw: unknown, preinstalledDir: string): ComponentSettings {
  const o = isObject(raw) ? raw : {};
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const entries = (v: unknown): [string, unknown][] => (isObject(v) ? Object.entries(v) : []);
  return {
    order: ids(o['order']), off: ids(o['off']),
    config: Object.fromEntries(entries(o['config']).filter((e): e is [string, Record<string, unknown>] => isObject(e[1]))),
    chosen: Object.fromEntries(entries(o['chosen']).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== '')),
    dev: ids(o['dev']), devMode: o['devMode'] === true,
    groups: o['groups'] === undefined ? readPreinstalled(preinstalledDir).groups : readGroups(o['groups']), folded: ids(o['folded']),
    names: Object.fromEntries(entries(o['names']).filter((e): e is [string, string] => typeof e[1] === 'string')),
    market: readMarket(o['market']),
  };
}

// 组件市场的设置：仓库只认 http(s) 地址
export function readMarket(v: unknown): MarketSettings {
  const o = isObject(v) ? v : {};
  const registry = typeof o['registry'] === 'string' && /^https?:\/\/\S+$/.test(o['registry']) ? o['registry'] : DEFAULT_MARKET.registry;
  return { registry, scripts: o['scripts'] === true };
}

// 预装列表 preinstalled.json：顶层是组件 id、{ group, ids } 分组，或 { replaces }(组合包的包名 → 它取代的包的包名)；
// ids 是全部预装组件(按默认顺序)，groups 是首次启动时的分组，replaces 为各项 replaces 的合并结果
export function readPreinstalled(dir: string): { ids: string[]; groups: ComponentGroup[]; replaces: Record<string, string[]> } {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'preinstalled.json'), 'utf8'));
  } catch {
    return { ids: [], groups: [], replaces: {} };
  }
  const ids: string[] = [];
  const groups: unknown[] = [];
  const replaces: Record<string, string[]> = {};
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((i): i is string => typeof i === 'string') : []);
  for (const x of Array.isArray(raw) ? raw : []) {
    if (typeof x === 'string') ids.push(x);
    else if (isObject(x) && isObject(x['replaces'])) {
      for (const [pack, names] of Object.entries(x['replaces'])) replaces[pack] = strings(names);
    } else if (isObject(x)) {
      const members = strings(x['ids']);
      ids.push(...members);
      groups.push({ id: x['group'], name: x['group'], ids: members });
    }
  }
  return { ids, groups: readGroups(groups), replaces };
}

// 自建分组：id 不重复、名字不空，一个组件只在一个分组里
export function readGroups(v: unknown): ComponentGroup[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const used = new Set<string>();
  const out: ComponentGroup[] = [];
  for (const g of v) {
    if (!isObject(g)) continue;
    const id = typeof g['id'] === 'string' ? g['id'] : '';
    const name = typeof g['name'] === 'string' ? g['name'].trim().slice(0, NAME_MAX) : '';
    if (!GROUP_ID.test(id) || !name || seen.has(id)) continue;
    seen.add(id);
    const ids = Array.isArray(g['ids']) ? g['ids'].filter((x): x is string => typeof x === 'string' && !used.has(x)) : [];
    for (const x of ids) used.add(x);
    out.push({ id, name, ids });
  }
  return out;
}

// 组合包里领头的组件：主组件，没有主组件时是包里第一个；包里一个组件都没有时为 undefined
export const packLead = (p: PackInfo): string | undefined => p.main ?? p.ids[0];

// 分组里组合包的位置以领头的组件为准：包里别的组件紧跟在它后面、按包里的顺序；它不在分组里时别的也都不在。
// 无需调整时返回原 groups
export function packedGroups(groups: ComponentGroup[], packs: readonly PackInfo[]): ComponentGroup[] {
  // 领头组件 id → 排列在其后的组件
  const followers = new Map<string, string[]>();
  for (const p of packs) {
    const lead = packLead(p);
    if (lead !== undefined && p.ids.length > 1) followers.set(lead, p.ids.filter(id => id !== lead));
  }
  if (!followers.size) return groups;
  const moved = new Set([...followers.values()].flat());
  const out = groups.map(g => ({ ...g, ids: g.ids.filter(id => !moved.has(id)).flatMap(id => [id, ...followers.get(id) ?? []]) }));
  const same = out.every((g, i) => g.ids.length === groups[i]?.ids.length && g.ids.every((id, k) => id === groups[i]?.ids[k]));
  return same ? groups : out;
}

// 将组合包的领头组件移至包内其他组件所在的分组：别的组件里在分组里的都在同一个分组、领头的不在这个分组时，
// 领头组件从原分组移除，插入该分组中位置最靠前的成员之前；它们分在几个分组、或都不在分组里时不动。
// 无需调整时返回原 groups
export function leadToMembers(groups: ComponentGroup[], packs: readonly PackInfo[]): ComponentGroup[] {
  let out = groups;
  for (const p of packs) {
    const lead = packLead(p);
    if (lead === undefined) continue;
    const members = new Set(p.ids.filter(id => id !== lead));
    const homes = out.filter(g => g.ids.some(id => members.has(id)));
    const home = homes[0];
    if (homes.length !== 1 || !home || home.ids.includes(lead)) continue;
    const at = home.ids.findIndex(id => members.has(id));
    out = out.map(g => (g === home ? { ...g, ids: [...g.ids.slice(0, at), lead, ...g.ids.slice(at)] } : g.ids.includes(lead) ? { ...g, ids: g.ids.filter(id => id !== lead) } : g));
  }
  return out;
}

// secret 的存储位置：共享的存于 share:<名字>/value，否则 <组件id>/<key>
export function secretKey(id: string, d: SecretDef): [string, string] {
  return d.share ? [`share:${d.share}`, 'value'] : [id, d.key];
}

// 按设置里的顺序排；未列入顺序的排在末尾，按 id 排
export function sortByOrder<T extends { manifest: Manifest }>(list: readonly T[], order: readonly string[]): T[] {
  // id → 在顺序里第一次出现的位置
  const at = new Map<string, number>();
  order.forEach((id, i) => { if (!at.has(id)) at.set(id, i); });
  const rank = (id: string): number => at.get(id) ?? Number.MAX_SAFE_INTEGER;
  return [...list].sort((a, b) => rank(a.manifest.id) - rank(b.manifest.id) || a.manifest.id.localeCompare(b.manifest.id));
}

// 全部组件的顺序：设置里的顺序，其后追加未列入顺序的组件
function withAll(order: readonly string[], all: readonly Installed[]): string[] {
  const out = [...order];
  for (const c of sortByOrder(all, order)) if (!out.includes(c.manifest.id)) out.push(c.manifest.id);
  return out;
}

// 组件的设置：默认值上叠保存的值(只认清单里有的非 secret 项)。provider 设置项的值不存在这里，保留默认空串，
// 由组件目录填入该服务生效的提供者(见 ComponentStore)
export function configOf(m: Manifest, s: ComponentSettings): Record<string, unknown> {
  const saved = s.config[m.id] ?? {};
  const out = defaultConfig(m.settings);
  for (const d of m.settings) {
    if (d.type === 'secret' || d.type === 'provider' || !(d.key in saved)) continue;
    const v = checkValue(d, saved[d.key]);
    if (v !== undefined) out[d.key] = v;
  }
  return out;
}

// 按设置项类型检查一个值：数字夹在 min / max 内，下拉仅接受选项中的值；不合格返回 undefined
export function checkValue(d: SettingDef, v: unknown): unknown {
  switch (d.type) {
    case 'toggle': return typeof v === 'boolean' ? v : undefined;
    case 'select': return typeof v === 'string' && (d.custom || d.optionsFrom || d.options.some(o => o.value === v)) ? v : undefined;
    case 'list': {
      if (!Array.isArray(v)) return undefined;
      const keys = d.fields.map(x => x.key);
      const rows = v.filter(isObject);
      return rows.map(r => Object.fromEntries(keys.map(k => [k, typeof r[k] === 'string' ? r[k] : ''])));
    }
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
      return Math.min(d.max ?? Infinity, Math.max(d.min ?? -Infinity, v));
    case 'tags': {
      // 仅保留类型正确的项，数字要在 min / max 内；重复项仅保留一个
      if (!Array.isArray(v)) return undefined;
      const ok = v.filter((x: unknown): x is number | string => (d.item === 'number'
        ? typeof x === 'number' && Number.isFinite(x) && x >= (d.min ?? -Infinity) && x <= (d.max ?? Infinity)
        : typeof x === 'string' && x.length > 0));
      return [...new Set(ok)];
    }
    case 'directory':
    case 'audioOutput':
    case 'audioInput':
    case 'provider':
    case 'text': return typeof v === 'string' ? v : undefined;
    default: return undefined;
  }
}

// provider 设置项能选的组件：装着的(不含只在这次运行加载的)、清单 provides 里有那个服务、不是设置的主人 owner
export function isPick(c: Installed, service: string, owner: string): boolean {
  return !c.extra && c.manifest.id !== owner && c.manifest.provides?.includes(service) === true;
}

// 组件 id 开着时，把它依赖的组件里关着的打开，返回新设置；它关着、没装或没有要打开的时原样返回。
// 依赖 = 清单 requires 里每个名字的提供者(选用的提供者；无选用记录时，已有启用的提供者则不作改动，均未启用且仅安装一个时取该提供者)，
// 加上每个 provider 设置项的服务选用的组件，逐层往下。all 里仅本次运行加载的组件始终视为已启用，它的开关不动
export function openDependencies(s: ComponentSettings, id: string, all: readonly Installed[]): ComponentSettings {
  const closed = new Set(s.off);
  const before = closed.size;
  const isOpen = (c: Installed): boolean => c.extra === true || !closed.has(c.manifest.id);
  const owner = all.find(c => c.manifest.id === id);
  if (!owner || !isOpen(owner)) return s;
  const seen = new Set<string>();
  const visit = (c: Installed): void => {
    if (seen.has(c.manifest.id)) return;
    seen.add(c.manifest.id);
    if (!c.extra) closed.delete(c.manifest.id);
    for (const name of needsOf(c.manifest)) {
      const providers = all.filter(x => x.manifest.provides?.includes(name));
      const chosen = providers.find(x => x.manifest.id === s.chosen[name]);
      const p = chosen ?? (providers.some(isOpen) ? providers.find(isOpen) : providers.length === 1 ? providers[0] : undefined);
      if (p) visit(p);
    }
    for (const d of c.manifest.settings) {
      if (d.type !== 'provider') continue;
      const p = all.find(x => x.manifest.id === s.chosen[d.service] && isPick(x, d.service, c.manifest.id));
      if (p) visit(p);
    }
  };
  visit(owner);
  return closed.size === before ? s : { ...s, off: s.off.filter(x => closed.has(x)) };
}

// 主窗口的一个改动需一并启用哪个组件的依赖：启用(on)、选用(use)的组件，保存的设置(configs)里有 provider 设置项时是设置的主人；
// 别的改动为 null
export function dependencyOwner(patch: ComponentPatch, all: readonly Installed[]): string | null {
  switch (patch.kind) {
    case 'on': return patch.on ? patch.id : null;
    case 'use': return patch.id;
    case 'choose': return patch.id || null;
    case 'configs': {
      const settings = all.find(c => c.manifest.id === patch.id)?.manifest.settings ?? [];
      return settings.some(d => d.type === 'provider' && Object.hasOwn(patch.values, d.key)) ? patch.id : null;
    }
    default: return null;
  }
}

// 卸载组件 id 后的设置：移除它的设置、顺序、开关和选用它的记录
export function withoutComponent(s: ComponentSettings, id: string): ComponentSettings {
  return withoutComponents(s, [id]);
}

// 卸载多个组件后的设置：移除它们的设置、顺序、开关和选用它们的记录
export function withoutComponents(s: ComponentSettings, ids: readonly string[]): ComponentSettings {
  const gone = new Set(ids);
  return {
    ...s,
    config: Object.fromEntries(Object.entries(s.config).filter(([owner]) => !gone.has(owner))),
    chosen: Object.fromEntries(Object.entries(s.chosen).filter(([, chosen]) => !gone.has(chosen))),
    order: s.order.filter(x => !gone.has(x)), off: s.off.filter(x => !gone.has(x)),
  };
}

// 选用服务 service 的提供者 id 之后的选用记录；id 为空串时去掉这个服务的记录
function chosenWith(s: ComponentSettings, service: string, id: string): Record<string, string> {
  const { [service]: _, ...rest } = s.chosen;
  return id ? { ...rest, [service]: id } : rest;
}

// 页面发来的改动(IPC 参数)：按 kind 检查各字段的类型，舍弃多余字段；kind 无法识别或字段类型错误时抛出异常。
// groups、market 里面的内容由 readGroups / readMarket 收窄
export function parsePatch(raw: unknown): ComponentPatch {
  const o = isObject(raw) ? raw : {};
  const bad = (): Error => new Error('改动的格式无效');
  const str = (k: string): string => {
    const v = o[k];
    if (typeof v !== 'string') throw bad();
    return v;
  };
  const bool = (k: string): boolean => {
    const v = o[k];
    if (typeof v !== 'boolean') throw bad();
    return v;
  };
  switch (o['kind']) {
    case 'on': return { kind: 'on', id: str('id'), on: bool('on') };
    case 'use': return { kind: 'use', id: str('id') };
    case 'order': {
      const ids = o['ids'];
      if (!Array.isArray(ids) || !ids.every((x): x is string => typeof x === 'string')) throw bad();
      return { kind: 'order', ids };
    }
    case 'configs': {
      const values = o['values'];
      if (!isObject(values)) throw bad();
      return { kind: 'configs', id: str('id'), values };
    }
    case 'choose': return { kind: 'choose', service: str('service'), id: str('id') };
    case 'devMode': return { kind: 'devMode', on: bool('on') };
    case 'market':
      if (!isObject(o['market'])) throw bad();
      return { kind: 'market', market: readMarket(o['market']) };
    case 'groups':
      if (!Array.isArray(o['groups'])) throw bad();
      return { kind: 'groups', groups: readGroups(o['groups']) };
    case 'fold': return { kind: 'fold', key: str('key'), folded: bool('folded') };
    case 'name': return { kind: 'name', id: str('id'), name: str('name') };
    case 'none': return { kind: 'none', key: str('key') };
    default: throw bad();
  }
}

// 一个改动 → 新的组件设置；改动不合格时抛出异常。packs = 装着的组合包(分组的改动按它规整，见 packedGroups)
export function applyPatch(s: ComponentSettings, patch: ComponentPatch, all: readonly Installed[], packs: readonly PackInfo[] = []): ComponentSettings {
  const find = (id: string): Installed => {
    const c = all.find(x => x.manifest.id === id);
    if (!c) throw new Error('组件不存在');
    return c;
  };
  switch (patch.kind) {
    case 'on': {
      find(patch.id);
      const off = s.off.filter(x => x !== patch.id);
      return { ...s, off: patch.on ? off : [...off, patch.id] };
    }
    case 'use': {
      // 同类里只用一个的组件(皮肤、单选插槽的部件)：记成选用的并打开
      const key = singleKey(find(patch.id).manifest, singleSlots(all.map(x => x.manifest)));
      if (key === null) throw new Error('该组件可与同类组件同时启用');
      return { ...s, chosen: chosenWith(s, key, patch.id), off: s.off.filter(x => x !== patch.id) };
    }
    case 'none': {
      // 此类均不选用(皮肤、一个单选插槽的部件)：全部停用并移除选用记录
      const single = singleSlots(all.map(x => x.manifest));
      const ids = all.filter(x => singleKey(x.manifest, single) === patch.key).map(x => x.manifest.id);
      if (!ids.length) throw new Error('没有这一类组件');
      return { ...s, chosen: chosenWith(s, patch.key, ''), off: [...s.off.filter(x => !ids.includes(x)), ...ids] };
    }
    case 'order': {
      // 同类组件的新顺序：按顺序填进这些组件在总顺序里占的位置
      const ids = patch.ids.filter(id => all.some(x => x.manifest.id === id));
      const set = new Set(ids);
      const order = withAll(s.order, all);
      let i = 0;
      return { ...s, order: order.map(x => (set.has(x) ? ids[i++]! : x)) };
    }
    case 'configs': {
      // 选用组件的设置项(provider)：值要是能选的组件(见 isPick)的 id，空 = 不选；该值登记为对应服务选用的提供者，不存在组件的设置里
      const settings = find(patch.id).manifest.settings;
      const next = { ...s.config[patch.id] };
      let chosen = s.chosen;
      for (const [key, value] of Object.entries(patch.values)) {
        const def = settings.find(d => d.key === key);
        if (!def || def.type === 'secret') throw new Error(`设置项不存在：${key}`);
        const v = checkValue(def, value);
        if (v === undefined) throw new Error(`设置值无效：${key}`);
        if (def.type !== 'provider') next[key] = v;
        else if (v !== '' && !all.some(x => x.manifest.id === v && isPick(x, def.service, patch.id))) throw new Error(`设置值无效：${key}`);
        else chosen = chosenWith({ ...s, chosen }, def.service, String(v));
      }
      return { ...s, chosen, config: { ...s.config, [patch.id]: next } };
    }
    case 'choose': {
      // 选用的要是装着的(不含只在这次运行加载的)：服务名下是清单 provides 里有它的组件；
      // 「panel:<插槽名>」(同名插槽所属的面板)下是清单 panel.slots 里有这个插槽的面板
      const fits = (m: Manifest): boolean => m.provides?.includes(patch.service) === true || m.panel?.slots.some(slot => ownerKey(slot) === patch.service) === true;
      if (patch.id && !all.some(x => x.manifest.id === patch.id && !x.extra && fits(x.manifest))) throw new Error('该组件不提供此服务');
      return { ...s, chosen: chosenWith(s, patch.service, patch.id), off: s.off.filter(x => x !== patch.id) };
    }
    case 'devMode':
      return { ...s, devMode: patch.on };
    case 'market':
      return { ...s, market: readMarket(patch.market) };
    case 'groups':
      return { ...s, groups: packedGroups(readGroups(patch.groups), packs) };
    case 'fold': {
      const folded = s.folded.filter(k => k !== patch.key);
      return { ...s, folded: patch.folded ? [...folded, patch.key] : folded };
    }
    case 'name': {
      find(patch.id);
      const names = { ...s.names };
      const name = patch.name.trim().slice(0, NAME_MAX);
      if (name) names[patch.id] = name;
      else delete names[patch.id];
      return { ...s, names };
    }
    default: {
      // 类型上不可达；运行时遇到未经 parsePatch 收窄的 kind 时不返回 undefined
      const rest: never = patch;
      throw new Error(`无法识别的改动：${JSON.stringify(rest)}`);
    }
  }
}

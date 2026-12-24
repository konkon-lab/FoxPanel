// 组件设置(ComponentSettings)：从配置文件和预装列表读出来并收窄、按清单给出各组件的设置值、把主窗口的改动并进去、
// 打开一个组件依赖的组件、卸载组件后清除其设置、按装着的组合包规整分组。

import fs from 'node:fs';
import path from 'node:path';
import { defaultConfig, everyServices, isProviderOf, needsOf, ownerKey, singleKey, singleSlots } from '../../shared/manifest.ts';
import type { ComponentPatch, ComponentSettings, GroupItem, MarketSettings, PackInfo } from '../../shared/public/components.ts';
import type { Manifest, SettingDef } from '../../shared/public/manifest.ts';
import { GROUP_DEPTH, isGroup, rewrite, sameTree } from '../../shared/groups.ts';
import { DEFAULT_MARKET } from '../../shared/types.ts';
import { isObject } from '../../shared/util.ts';
import { isSession, type Installed } from './package.ts';

const NAME_MAX = 40;                      // 分组名、显示名的最大长度(字符)
const GROUP_ID = /^[a-z0-9-]{1,32}$/;     // 分组 id 的格式
const ALL_USED = '该服务的提供者全部都用，不需选用';   // 选用这类服务(见 everyServices)的提供者时的错误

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

// 预装列表 preinstalled.json：每一层的各项是组件 id 或 { group, ids } 分组，分组的 ids 里同样可以再写分组；
// ids 是全部预装组件(按写的先后，即默认顺序)，groups 是首次启动时的分组树(各项的顺序与文件一致)
export function readPreinstalled(dir: string): { ids: string[]; groups: GroupItem[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'preinstalled.json'), 'utf8'));
  } catch {
    return { ids: [], groups: [] };
  }
  const ids: string[] = [];
  // 一层的各项 → 分组树的写法 { id, name, items }，组件 id 依次记进 ids
  const level = (list: unknown): unknown[] => (Array.isArray(list) ? list : []).flatMap((x): unknown[] => {
    if (typeof x === 'string') {
      ids.push(x);
      return [x];
    }
    return isObject(x) ? [{ id: x['group'], name: x['group'], items: level(x['ids']) }] : [];
  });
  const groups = level(raw);
  return { ids, groups: readGroups(groups) };
}

// 分组树：每一项是组件 id 或分组 { id, name, items }。分组的 id 全树不重复、名字不空，不合格的分组连同成员舍弃；
// 一个组件只算第一次出现的位置；超过 GROUP_DEPTH 层的分组不成层，成员并入上一层的原位置。
// 没有 items 的分组读 ids(0.3 的配置文件里分组成员的字段，均为组件 id)
export function readGroups(v: unknown): GroupItem[] {
  const seen = new Set<string>();
  const used = new Set<string>();
  const read = (list: unknown, depth: number): GroupItem[] => {
    const out: GroupItem[] = [];
    for (const x of Array.isArray(list) ? list : []) {
      if (typeof x === 'string') {
        if (!used.has(x)) out.push(x);
        used.add(x);
        continue;
      }
      if (!isObject(x)) continue;
      const id = typeof x['id'] === 'string' ? x['id'] : '';
      const name = typeof x['name'] === 'string' ? x['name'].trim().slice(0, NAME_MAX) : '';
      if (!GROUP_ID.test(id) || !name || seen.has(id)) continue;
      if (depth > GROUP_DEPTH) {
        out.push(...read(x['items'], depth));
        continue;
      }
      seen.add(id);
      out.push({ id, name, items: read(x['items'] ?? x['ids'], depth + 1) });
    }
    return out;
  };
  return read(v, 1);
}

// 分组树里组合包的位置以领头的组件为准：包里别的组件紧跟在它后面、按包里的顺序；它不在树里时别的也都不在。
// 无需调整时返回原 groups
export function packedGroups(groups: GroupItem[], packs: readonly PackInfo[]): GroupItem[] {
  // 领头组件 id → 排列在其后的组件
  const followers = new Map<string, string[]>();
  for (const p of packs) {
    const { lead } = p;
    if (p.ids.length > 1) followers.set(lead, p.ids.filter(id => id !== lead));
  }
  if (!followers.size) return groups;
  const moved = new Set([...followers.values()].flat());
  const out = rewrite(groups, list => list.flatMap((it): GroupItem[] => {
    if (isGroup(it)) return [it];
    return moved.has(it) ? [] : [it, ...followers.get(it) ?? []];
  }));
  return sameTree(out, groups) ? groups : out;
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

// 组件的设置：默认值上叠保存的值(只认清单里有的非 secret 项)；provider 设置项的值不存在这里，
// 由 pick 按服务名给出选用的组件 id，没有选用时为空串(见 Active.configFor、Active.listedConfig)
export function configOf(m: Manifest, s: ComponentSettings, pick: (service: string) => string): Record<string, unknown> {
  const saved = s.config[m.id] ?? {};
  const out = defaultConfig(m.settings);
  for (const d of m.settings) {
    if (d.type === 'provider') {
      out[d.key] = pick(d.service);
      continue;
    }
    if (d.type === 'secret' || !(d.key in saved)) continue;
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
  return !isSession(c) && c.manifest.id !== owner && isProviderOf(c.manifest, service);
}

// 组件 id 开着时，把它依赖的组件里关着的打开，返回新设置；它关着、没装或没有要打开的时原样返回。
// 依赖 = 清单 requires 里每个名字的提供者(选用的提供者；无选用记录时，已有启用的提供者则不作改动，均未启用且仅安装一个时取该提供者)，
// 加上每个 provider 设置项的服务选用的组件，逐层往下。all 里仅本次运行加载的组件始终视为已启用，它的开关不动
export function openDependencies(s: ComponentSettings, id: string, all: readonly Installed[]): ComponentSettings {
  const closed = new Set(s.off);
  const before = closed.size;
  const isOpen = (c: Installed): boolean => isSession(c) || !closed.has(c.manifest.id);
  const owner = all.find(c => c.manifest.id === id);
  if (!owner || !isOpen(owner)) return s;
  const seen = new Set<string>();
  const visit = (c: Installed): void => {
    if (seen.has(c.manifest.id)) return;
    seen.add(c.manifest.id);
    if (!isSession(c)) closed.delete(c.manifest.id);
    for (const name of needsOf(c.manifest)) {
      const providers = all.filter(x => isProviderOf(x.manifest, name));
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

// 一个改动 → 新的组件设置；改动不合格时抛出异常。all = 装着的组件，不含只在这次运行加载的(见 ComponentStore.all)；
// packs = 装着的组合包(分组的改动按它规整，见 packedGroups)
export function applyPatch(s: ComponentSettings, patch: ComponentPatch, all: readonly Installed[], packs: readonly PackInfo[] = []): ComponentSettings {
  const find = (id: string): Installed => {
    const c = all.find(x => x.manifest.id === id);
    if (!c) throw new Error('组件不存在');
    return c;
  };
  const every = everyServices(all.map(x => x.manifest));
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
        else if (every.has(def.service)) throw new Error(ALL_USED);
        else if (v !== '' && !all.some(x => x.manifest.id === v && isPick(x, def.service, patch.id))) throw new Error(`设置值无效：${key}`);
        else chosen = chosenWith({ ...s, chosen }, def.service, String(v));
      }
      return { ...s, chosen, config: { ...s.config, [patch.id]: next } };
    }
    case 'choose': {
      // 选用的要是装着的：服务名下是清单 provides 里有它的组件；
      // 「panel:<插槽名>」(同名插槽所属的面板)下是清单 panel.slots 里有这个插槽的面板
      if (every.has(patch.service)) throw new Error(ALL_USED);
      const fits = (m: Manifest): boolean => isProviderOf(m, patch.service) || m.panel?.slots.some(slot => ownerKey(slot) === patch.service) === true;
      if (patch.id && !all.some(x => x.manifest.id === patch.id && fits(x.manifest))) throw new Error('该组件不提供此服务');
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

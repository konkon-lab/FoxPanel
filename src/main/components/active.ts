// 在用与生效的判定：由装着的组件和组件设置得出哪些组件在用、哪些因服务版本不符而不加载、各服务生效的提供者、插槽所属的面板、组件当前的设置。
// 不读磁盘；结果只取决于传入的两份内容，一次操作要用几项结果时共用一个 Active。

import { everyServices, isProviderOf, needsOf, ownerKey, providesOf, singleKey, singleSlots, wantsOf } from '../../shared/manifest.ts';
import type { ComponentSettings, GroupItem, MismatchReason, ServiceMismatch } from '../../shared/public/components.ts';
import type { Manifest } from '../../shared/public/manifest.ts';
import { ownValue } from '../../shared/util.ts';
import { fitOf, lowestOf } from '../../shared/version.ts';
import { isSession, withoutSession, type Installed } from './package.ts';
import { configOf, isPick, sortByTree } from './settings.ts';

// 按组件顺序排(见 sortByTree)；只在这次运行加载的排在最前
export function inOrder(list: readonly Installed[], groups: readonly GroupItem[]): Installed[] {
  return [...list.filter(isSession), ...sortByTree(withoutSession(list), groups)];
}

const provides = (c: Installed, name: string): boolean => isProviderOf(c.manifest, name);
const hasSlot = (c: Installed, slot: string): boolean => c.manifest.panel?.slots.includes(slot) ?? false;

// list 里必需的服务都有提供者的组件(提供者因缺少服务而被排除时，依赖它的组件同样排除)
function supplied(list: readonly Installed[]): Installed[] {
  let left = [...list];
  for (;;) {
    const provided = new Set(left.flatMap(c => providesOf(c.manifest)));
    const kept = left.filter(c => needsOf(c.manifest).every(x => provided.has(x)));
    if (kept.length === left.length) return kept;
    left = kept;
  }
}

// 已启用且必需服务均有提供者的组件，按组件顺序；皮肤和单选插槽的部件尚未按选用记录筛选
const opened = (loaded: readonly Installed[], s: ComponentSettings): Installed[] =>
  supplied(inOrder(loaded.filter(c => isSession(c) || !s.off.includes(c.manifest.id)), s.groups));

// 同类里只用一个的组件(皮肤、单选插槽的部件)：选用记录的键 → list 中对应该键的组件。
// 插槽是否单选依据 loaded 里全部面板的清单判断，面板停用时同样计入
function singles(loaded: readonly Installed[], list: readonly Installed[]): Map<string, Installed[]> {
  const single = singleSlots(loaded.map(c => c.manifest));
  const out = new Map<string, Installed[]>();
  for (const c of list) {
    const key = singleKey(c.manifest, single);
    if (key !== null) out.set(key, [...out.get(key) ?? [], c]);
  }
  return out;
}

// 几个候选里选用的组件：只在这次运行加载的优先；否则为选用记录中的组件，它不在候选里时没有；
// 没有记录时候选恰为一个时取该候选，不止一个时没有
function picked(s: ComponentSettings, key: string, candidates: readonly Installed[]): Installed | null {
  const session = candidates.find(isSession);
  if (session) return session;
  const id = ownValue(s.chosen, key);
  if (id !== undefined) return candidates.find(c => c.manifest.id === id) ?? null;
  return candidates.length === 1 ? candidates[0] ?? null : null;
}

// 提供的服务版本 version(没有声明时为 undefined)不在范围 range 内的原因；在范围内时为 null
function mismatchReason(version: string | undefined, range: string): MismatchReason | null {
  if (version === undefined) return { kind: 'unversioned' };
  const fit = fitOf(version, range);
  if (fit === 'fits') return null;
  if (fit === 'new') return { kind: 'new', version };
  const needs = lowestOf(range);
  if (needs === null) throw new Error(`版本范围不含任何版本：${range}`);
  return { kind: 'old', version, needs };
}

// 一个服务版本不符的原因在日志里的写法
export function mismatchLog({ service, provider, reason, range }: ServiceMismatch): string {
  switch (reason.kind) {
    case 'unversioned': return `needs ${service} ${range}, but ${provider} does not state a version`;
    case 'old': return `needs ${service} ${reason.needs} or later, but ${provider} provides ${reason.version}`;
    case 'new': return `only supports ${service} ${range}, but ${provider} provides ${reason.version}`;
  }
}

// 一个版本不符的服务，不含可改用的提供者
type Misfit = Omit<ServiceMismatch, 'other'>;

// 组件 c 的清单写了版本范围的服务里版本不符的，按清单里的次序；可选的服务同样判断。
// 对照的是 list 里生效的提供者(见 picked)，没有生效的提供者的、全部提供者都用的(every)服务名不判断
function misfitsOf(c: Installed, list: readonly Installed[], s: ComponentSettings, every: ReadonlySet<string>): Misfit[] {
  return Object.entries(c.manifest.requires).flatMap(([service, { version: range, optional = false }]) => {
    if (range === undefined || every.has(service)) return [];
    const provider = picked(s, service, list.filter(x => provides(x, service)))?.manifest;
    if (!provider) return [];
    const reason = mismatchReason(provider.provides[service]?.version, range);
    return reason ? [{ service, provider: provider.id, reason, range, optional }] : [];
  });
}

// 在用的组件(按组件顺序)，和因服务版本不符而排除的组件(id → 版本不符的服务)。
// 由开着、必需的服务都有提供者的组件起，每次取下列各项里第一个不为空的一组，整组排除，再排除因此缺少必需服务的，直至各项均为空：
// - 皮肤和单选插槽的部件，类里有选用记录或有只在这次运行加载的组件的，选用的一个(见 picked)以外的；
// - 服务版本不符的；
// - 其余的类里还不止一个的，全部。
// 一组里的各个组件按同一份列表判断，结果与组件的先后无关
function activeOf(loaded: readonly Installed[], s: ComponentSettings, every: ReadonlySet<string>): { list: Installed[]; misfits: Map<string, Misfit[]> } {
  const misfits = new Map<string, Misfit[]>();
  let list = opened(loaded, s);
  for (;;) {
    const groups = [...singles(loaded, list)];
    const out = groups.flatMap(([key, group]) => {
      if (ownValue(s.chosen, key) === undefined && !group.some(isSession)) return [];
      const one = picked(s, key, group);
      return group.filter(c => c !== one);
    });
    if (!out.length) {
      for (const c of list) {
        const found = misfitsOf(c, list, s, every);
        if (!found.length) continue;
        misfits.set(c.manifest.id, found);
        out.push(c);
      }
    }
    if (!out.length) out.push(...groups.flatMap(([, group]) => (group.length > 1 ? group : [])));
    if (!out.length) return { list, misfits };
    const left = new Set(out);
    list = supplied(list.filter(c => !left.has(c)));
  }
}

export class Active {
  readonly loaded: readonly Installed[];     // 装着的组件，加上只在这次运行加载的
  readonly settings: ComponentSettings;
  readonly list: readonly Installed[];       // 在用的组件，按组件顺序
  private readonly byId: ReadonlyMap<string, Installed>;   // loaded 按 id 查
  private readonly ids: ReadonlySet<string>;               // list 的 id
  // 全部提供者都用的服务名(见 everyServices)：看装着的全部组件的清单，停用的也算，开关一个组件不改变选用记录的含义
  private readonly everyNames: ReadonlySet<string>;
  private readonly misfits: ReadonlyMap<string, readonly Misfit[]>;   // 因服务版本不符而不在 list 里的组件 id → 版本不符的服务

  constructor(loaded: readonly Installed[], settings: ComponentSettings) {
    this.loaded = loaded;
    this.settings = settings;
    this.byId = new Map(loaded.map(c => [c.manifest.id, c]));
    this.everyNames = everyServices(loaded.map(c => c.manifest));
    const { list, misfits } = activeOf(loaded, settings, this.everyNames);
    this.list = list;
    this.misfits = misfits;
    this.ids = new Set(this.list.map(c => c.manifest.id));
  }

  // 装着的组件(不含只在这次运行加载的)
  get all(): Installed[] {
    return withoutSession(this.loaded);
  }

  // 装着的一个组件；没装时为 undefined
  get(id: string): Installed | undefined {
    return this.byId.get(id);
  }

  // 组件在用
  has(id: string): boolean {
    return this.ids.has(id);
  }

  // 组件 id 开着而因服务版本不符不在用时，版本不符的各个服务；别的组件为空
  mismatches(id: string): ServiceMismatch[] {
    return (this.misfits.get(id) ?? []).map(misfit => ({ ...misfit, other: this.alternative(id, misfit) }));
  }

  // 组件 id 要的一个服务版本不符时可改用的提供者和它提供的版本：装着的(停用的也算)、不是组件自己、版本在范围内、
  // 自己要的服务没有版本不符的，按组件顺序取第一个。没有时为 null；生效的提供者只在这次运行加载时不能改用别的，同样为 null
  private alternative(id: string, { service, provider, range }: Misfit): ServiceMismatch['other'] {
    if (!this.all.some(c => c.manifest.id === provider)) return null;
    for (const { manifest: m } of sortByTree(this.all, this.settings.groups)) {
      if (m.id === id || this.misfits.has(m.id) || !isProviderOf(m, service)) continue;
      const version = m.provides[service]?.version;
      if (version !== undefined && fitOf(version, range) === 'fits') return { id: m.id, version };
    }
    return null;
  }

  // 服务 name 的提供者全部都用：在用的均生效，没有选用记录
  isEvery(name: string): boolean {
    return this.everyNames.has(name);
  }

  // 服务 name 生效的提供者：在用的提供者里选用的一个(见 picked)，选用记录中的组件未启用时没有。
  // 没有时为 null；全部提供者都用的名字没有唯一的一个，同样为 null。
  // 交出设置的、带进面板页面的提供者，provider 设置项的值，用 use 的使用方取得的提供者均以此为准
  serving(name: string): Installed | null {
    return this.isEvery(name) ? null : picked(this.settings, name, this.list.filter(c => provides(c, name)));
  }

  // 服务 name 生效的提供者的组件 id；没有、或这个名字的提供者全部都用时为 undefined
  servingId(name: string): string | undefined {
    return this.serving(name)?.manifest.id;
  }

  // 服务 name 正在提供着的组件，按组件顺序：全部提供者都用的名字是在用的全部提供者，别的名字是 serving 给的那一个
  effective(name: string): Installed[] {
    if (this.isEvery(name)) return this.list.filter(c => provides(c, name));
    const one = this.serving(name);
    return one ? [one] : [];
  }

  // 远程服务 name 的全部提供者的组件 id：在用的组件里清单 provides 有这个名字的，按组件顺序
  providers(name: string): string[] {
    return this.list.filter(c => provides(c, name)).map(c => c.manifest.id);
  }

  // 各插槽所属的面板：在用的、清单 panel.slots 写了这个插槽名的面板里选用的一块(见 picked)；没有归属的插槽不在里面
  owners(): Map<string, Installed> {
    const out = new Map<string, Installed>();
    for (const slot of new Set(this.list.flatMap(c => c.manifest.panel?.slots ?? []))) {
      const owner = picked(this.settings, ownerKey(slot), this.list.filter(c => hasSlot(c, slot)));
      if (owner) out.set(slot, owner);
    }
    return out;
  }

  // 组件 owner 为服务 service 选用的组件 id：选用记录中的组件(装着、能选的，见 isPick)；没有记录时是生效的提供者；都没有时是空串
  selected(service: string, owner: string): string {
    const p = this.byId.get(ownValue(this.settings.chosen, service) ?? '') ?? this.serving(service);
    return p && isPick(p, service, owner) ? p.manifest.id : '';
  }

  // 交给组件代码的设置(不含 secret)。provider 设置项的值：生效的提供者是只在这次运行加载的组件(不是自己)时为它，
  // 与 serving 一致；别的时候是 selected
  configFor(m: Manifest): Record<string, unknown> {
    return configOf(m, this.settings, service => {
      const p = this.serving(service);
      return p && isSession(p) && p.manifest.id !== m.id ? p.manifest.id : this.selected(service, m.id);
    });
  }

  // 组件列表里的设置(不含 secret)。provider 设置项的值是 selected：只在这次运行加载的组件不能选用，不显示
  listedConfig(m: Manifest): Record<string, unknown> {
    return configOf(m, this.settings, service => this.selected(service, m.id));
  }

  // 这些组件可访问的远程服务名：各自清单 requires 中名字的并集，可选的也算
  remotesOf(ids: Iterable<string>): string[] {
    const names = new Set<string>();
    for (const id of ids) {
      const m = this.byId.get(id)?.manifest;
      for (const name of m ? wantsOf(m) : []) names.add(name);
    }
    return [...names];
  }

  // 选用记录的各个键下的候选：服务名 → 在用的提供者(全部提供者都用的名字没有选用记录，不在里面)；
  // 皮肤、单选插槽 → 已启用、服务版本相符的组件(都不算只在这次运行加载的)
  candidates(): Map<string, Installed[]> {
    const out = new Map<string, Installed[]>();
    const active = withoutSession(this.list);
    for (const name of new Set(active.flatMap(c => providesOf(c.manifest)))) if (!this.isEvery(name)) out.set(name, active.filter(c => provides(c, name)));
    const usable = supplied(opened(this.loaded, this.settings).filter(c => !this.misfits.has(c.manifest.id)));
    for (const [key, group] of singles(this.loaded, usable)) out.set(key, withoutSession(group));
    for (const slot of new Set(active.flatMap(c => c.manifest.panel?.slots ?? []))) out.set(ownerKey(slot), active.filter(c => hasSlot(c, slot)));
    return out;
  }

  // 没有选用记录、候选恰好一个的键(服务名、皮肤、单选插槽) → 该组件
  sole(): Map<string, string> {
    const out = new Map<string, string>();
    for (const [key, group] of this.candidates()) {
      if (ownValue(this.settings.chosen, key) === undefined && group.length === 1 && group[0]) out.set(key, group[0].manifest.id);
    }
    return out;
  }
}

// before 是改动之前 sole 给的：其中的键在设置 s 下候选多出来了、仍没有选用记录时，将此前唯一的组件登记为选用项；无需登记时返回原 s
export function kept(loaded: readonly Installed[], before: ReadonlyMap<string, string>, s: ComponentSettings): ComponentSettings {
  const now = new Active(loaded, s).candidates();
  const added: Record<string, string> = {};
  for (const [key, id] of before) {
    if (ownValue(s.chosen, key) !== undefined) continue;
    const group = now.get(key) ?? [];
    if (group.length > 1 && group.some(c => c.manifest.id === id)) added[key] = id;
  }
  return Object.keys(added).length ? { ...s, chosen: { ...s.chosen, ...added } } : s;
}

// 移除全部提供者都用的服务名的选用记录；没有这样的记录时返回原 s
export function withoutEvery(loaded: readonly Installed[], s: ComponentSettings): ComponentSettings {
  const every = everyServices(loaded.map(c => c.manifest));
  if (!Object.keys(s.chosen).some(key => every.has(key))) return s;
  return { ...s, chosen: Object.fromEntries(Object.entries(s.chosen).filter(([key]) => !every.has(key))) };
}

// 同类里只用一个的组件(皮肤、单选插槽的部件)在选用记录里的键；别的组件为 null
export const singleOf = (loaded: readonly Installed[], m: Manifest): string | null => singleKey(m, singleSlots(loaded.map(c => c.manifest)));

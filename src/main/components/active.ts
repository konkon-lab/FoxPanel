// 在用与生效的判定：由装着的组件和组件设置得出哪些组件在用、各服务生效的提供者、插槽所属的面板、provider 设置项的值。
// 不读磁盘；结果只取决于传入的两份内容，一次操作要用几项结果时共用一个 Active。

import { everyServices, needsOf, ownerKey, singleKey, singleSlots, wantsOf } from '../../shared/manifest.ts';
import type { ComponentSettings } from '../../shared/public/components.ts';
import type { Manifest } from '../../shared/public/manifest.ts';
import type { Installed } from './package.ts';
import { isPick, sortByOrder } from './settings.ts';

// 按设置顺序排；只在这次运行加载的排在最前
export function inOrder(list: readonly Installed[], order: readonly string[]): Installed[] {
  return [...list.filter(c => c.extra), ...sortByOrder(list.filter(c => !c.extra), order)];
}

const provides = (c: Installed, name: string): boolean => c.manifest.provides?.includes(name) ?? false;
const hasSlot = (c: Installed, slot: string): boolean => c.manifest.panel?.slots.includes(slot) ?? false;

// list 里必需的服务都有提供者的组件(提供者因缺少服务而被排除时，依赖它的组件同样排除)
function supplied(list: readonly Installed[]): Installed[] {
  let left = [...list];
  for (;;) {
    const provided = new Set(left.flatMap(c => c.manifest.provides ?? []));
    const kept = left.filter(c => needsOf(c.manifest).every(x => provided.has(x)));
    if (kept.length === left.length) return kept;
    left = kept;
  }
}

// 已启用且必需服务均有提供者的组件，按设置顺序；皮肤和单选插槽的部件尚未按选用记录筛选
const opened = (loaded: readonly Installed[], s: ComponentSettings): Installed[] =>
  supplied(inOrder(loaded.filter(c => c.extra || !s.off.includes(c.manifest.id)), s.order));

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

// 几个候选里选用的组件：选用记录中的组件，它不在候选里时没有；没有记录时候选恰为一个时取该候选，不止一个时没有
function picked(s: ComponentSettings, key: string, candidates: readonly Installed[]): Installed | null {
  const id = s.chosen[key];
  if (id !== undefined) return candidates.find(c => c.manifest.id === id) ?? null;
  return candidates.length === 1 ? candidates[0] ?? null : null;
}

// 在用的组件，按设置顺序：开着、必需的服务都有在用的提供者；皮肤和单选插槽的部件仅计入选用的一个
// (同一类里有只在这次运行加载的组件时是它)。
// 有选用记录的类里非记录中组件的排除，因其排除而缺少必需服务的组件同样排除，如此迭代直至结果稳定；
// 剩下的没有记录的类里还不止一个时都不算
function activeOf(loaded: readonly Installed[], s: ComponentSettings): Installed[] {
  let list = opened(loaded, s);
  for (;;) {
    const out = new Set<Installed>();
    for (const [key, group] of singles(loaded, list)) {
      const one = group.find(c => c.extra) ?? (s.chosen[key] === undefined ? undefined : picked(s, key, group));
      if (one !== undefined) for (const c of group) if (c !== one) out.add(c);
    }
    if (!out.size) break;
    list = supplied(list.filter(c => !out.has(c)));
  }
  const rivals = [...singles(loaded, list).values()].filter(group => group.length > 1).flat();
  return rivals.length ? supplied(list.filter(c => !rivals.includes(c))) : list;
}

export class Active {
  readonly loaded: readonly Installed[];     // 装着的组件，加上只在这次运行加载的
  readonly settings: ComponentSettings;
  readonly list: readonly Installed[];       // 在用的组件，按设置顺序
  private readonly byId: ReadonlyMap<string, Installed>;   // loaded 按 id 查
  private readonly ids: ReadonlySet<string>;               // list 的 id
  // 全部提供者都用的服务名(见 everyServices)：看装着的全部组件的清单，停用的也算，开关一个组件不改变选用记录的含义
  private readonly everyNames: ReadonlySet<string>;

  constructor(loaded: readonly Installed[], settings: ComponentSettings) {
    this.loaded = loaded;
    this.settings = settings;
    this.byId = new Map(loaded.map(c => [c.manifest.id, c]));
    this.everyNames = everyServices(loaded.map(c => c.manifest));
    this.list = activeOf(loaded, settings);
    this.ids = new Set(this.list.map(c => c.manifest.id));
  }

  // 装着的组件(不含只在这次运行加载的)
  get all(): Installed[] {
    return this.loaded.filter(c => !c.extra);
  }

  // 装着的一个组件；没装时为 undefined
  get(id: string): Installed | undefined {
    return this.byId.get(id);
  }

  // 组件在用
  has(id: string): boolean {
    return this.ids.has(id);
  }

  // 服务 name 的提供者全部都用：在用的均生效，没有选用记录
  isEvery(name: string): boolean {
    return this.everyNames.has(name);
  }

  // 服务 name 生效的提供者：只在这次运行加载的提供者；否则为选用记录中的组件，该组件未启用时不存在；
  // 没有记录时，启用中的提供者恰为一个时取该提供者，不止一个时没有。没有时为 null；全部提供者都用的名字没有唯一的一个，同样为 null。
  // 交出设置的、带进面板页面的提供者，provider 设置项的值，用 use 的使用方取得的提供者均以此为准
  serving(name: string): Installed | null {
    if (this.isEvery(name)) return null;
    const providers = this.list.filter(c => provides(c, name));
    return providers.find(c => c.extra) ?? picked(this.settings, name, providers);
  }

  // 服务 name 生效的提供者的组件 id；没有、或这个名字的提供者全部都用时为 undefined
  servingId(name: string): string | undefined {
    return this.serving(name)?.manifest.id;
  }

  // 服务 name 正在提供着的组件，按设置顺序：全部提供者都用的名字是在用的全部提供者，别的名字是 serving 给的那一个
  effective(name: string): Installed[] {
    if (this.isEvery(name)) return this.list.filter(c => provides(c, name));
    const one = this.serving(name);
    return one ? [one] : [];
  }

  // 远程服务 name 的全部提供者的组件 id：在用的组件里清单 provides 有这个名字的，按设置顺序
  providers(name: string): string[] {
    return this.list.filter(c => provides(c, name)).map(c => c.manifest.id);
  }

  // 各插槽所属的面板：在用的、清单 panel.slots 写了这个插槽名的面板里选用的面板(只在这次运行加载的优先；
  // 无记录时仅当恰有一块面板才归属于它)；没有归属的插槽不在里面
  owners(): Map<string, Installed> {
    const out = new Map<string, Installed>();
    for (const slot of new Set(this.list.flatMap(c => c.manifest.panel?.slots ?? []))) {
      const panels = this.list.filter(c => hasSlot(c, slot));
      const owner = panels.find(c => c.extra) ?? picked(this.settings, ownerKey(slot), panels.filter(c => !c.extra));
      if (owner) out.set(slot, owner);
    }
    return out;
  }

  // 组件 owner 为服务 service 选用的组件 id：选用记录中的组件(装着、能选的，见 isPick)；没有记录时是生效的提供者；都没有时是空串
  selected(service: string, owner: string): string {
    const p = this.byId.get(this.settings.chosen[service] ?? '') ?? this.serving(service);
    return p && isPick(p, service, owner) ? p.manifest.id : '';
  }

  // 交给组件代码的 provider 设置项的值：生效的提供者是只在这次运行加载的组件(不是自己)时为它，与 serving 一致；别的时候是 selected
  pickValues(m: Manifest): Record<string, string> {
    return Object.fromEntries(m.settings.flatMap(d => {
      if (d.type !== 'provider') return [];
      const serving = this.serving(d.service);
      return [[d.key, serving?.extra && serving.manifest.id !== m.id ? serving.manifest.id : this.selected(d.service, m.id)]];
    }));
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
  // 皮肤、单选插槽 → 已启用的组件(都不算只在这次运行加载的)
  candidates(): Map<string, Installed[]> {
    const out = new Map<string, Installed[]>();
    const active = this.list.filter(c => !c.extra);
    for (const name of new Set(active.flatMap(c => c.manifest.provides ?? []))) if (!this.isEvery(name)) out.set(name, active.filter(c => provides(c, name)));
    for (const [key, group] of singles(this.loaded, opened(this.loaded, this.settings))) out.set(key, group.filter(c => !c.extra));
    for (const slot of new Set(active.flatMap(c => c.manifest.panel?.slots ?? []))) out.set(ownerKey(slot), active.filter(c => hasSlot(c, slot)));
    return out;
  }

  // 没有选用记录、候选恰好一个的键(服务名、皮肤、单选插槽) → 该组件
  sole(): Map<string, string> {
    const out = new Map<string, string>();
    for (const [key, group] of this.candidates()) {
      if (this.settings.chosen[key] === undefined && group.length === 1 && group[0]) out.set(key, group[0].manifest.id);
    }
    return out;
  }
}

// before 是改动之前 sole 给的：其中的键在设置 s 下候选多出来了、仍没有选用记录时，将此前唯一的组件登记为选用项；无需登记时返回原 s
export function kept(loaded: readonly Installed[], before: ReadonlyMap<string, string>, s: ComponentSettings): ComponentSettings {
  const now = new Active(loaded, s).candidates();
  const added: Record<string, string> = {};
  for (const [key, id] of before) {
    if (s.chosen[key] !== undefined) continue;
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

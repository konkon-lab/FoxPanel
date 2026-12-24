// 组件进程里组件登记的远程服务(提供侧)：实现、宿主说的生效没有、有没有人用，和两者变化时的回调。
// 有没有人用由本进程按生效状态和应用信息算出，不经宿主

import { wantsOf } from '../shared/manifest.ts';
import type { Manifest } from '../shared/public/manifest.ts';
import type { Serving } from '../shared/public/services.ts';
import type { Owned } from './owned.ts';

// 应用信息中登记表用到的部分：装着的各组件是否在用、清单里写了要用哪些服务
export interface Users {
  readonly components: readonly { readonly active: boolean; readonly manifest: Pick<Manifest, 'requires'> }[];
}

// 调组件的代码：出错只记日志；id 是组件 id，what 是当时在做的事
type Guard = (id: string, what: string, fn: () => unknown) => void;

// 一个登记。active 是宿主说的生效没有(没说之前为假)；used 是 active 并且应用信息里有在用的组件在清单 requires 里写了 name；
// watchers、usedWatchers 分别在两者变化时调用
interface Entry {
  name: string;
  component: string;
  impl: Readonly<Record<string, unknown>>;
  active: boolean;
  used: boolean;
  watchers: Set<(active: boolean) => void>;
  usedWatchers: Set<(used: boolean) => void>;
}

// 登记往宿主发的消息
export interface ServeLink {
  open(): void;                    // 登记
  publish(state: unknown): void;   // 发布状态
  close(): void;                   // 撤销登记
}

// 键是服务名加组件 id(两者里都没有换行)
const keyOf = (name: string, component: string): string => `${name}\n${component}`;

// 应用信息里有在用的组件在清单里写了要用 name
const declared = (info: Users, name: string): boolean => info.components.some(c => c.active && wantsOf(c.manifest).includes(name));

export class ServedTable {
  private readonly entries = new Map<string, Entry>();
  private readonly guard: Guard;
  private readonly info: () => Users;   // 当前的应用信息

  constructor(info: () => Users, guard: Guard) {
    this.info = info;
    this.guard = guard;
  }

  // 这个组件对 name 登记的实现；没登记时为 undefined
  impl(name: string, component: string): Readonly<Record<string, unknown>> | undefined {
    return this.entries.get(keyOf(name, component))?.impl;
  }

  // 登记一个提供方，返回把手。同一个组件对同一个名字再登记一次之后，前一次的把手不起作用、回调不再调用。
  // 组件已卸载时不登记、不发消息(重新加载的组件的登记不受影响)，把手不起作用
  serve(name: string, component: string, impl: Readonly<Record<string, unknown>>, owner: Owned, link: ServeLink): Serving<unknown> {
    const key = keyOf(name, component);
    const entry: Entry = { name, component, impl, active: false, used: false, watchers: new Set(), usedWatchers: new Set() };
    if (!owner.released) {
      this.entries.set(key, entry);
      link.open();
    }
    const mine = (): boolean => this.entries.get(key) === entry;
    const close = owner.add(() => {
      if (!mine()) return;
      this.entries.delete(key);
      entry.watchers.clear();
      entry.usedWatchers.clear();
      link.close();
    });
    return {
      get active() { return mine() && entry.active; },
      get used() { return mine() && entry.used; },
      watch(fn) {
        entry.watchers.add(fn);
        return owner.add(() => entry.watchers.delete(fn));
      },
      watchUsed(fn) {
        entry.usedWatchers.add(fn);
        return owner.add(() => entry.usedWatchers.delete(fn));
      },
      publish: s => { if (mine()) link.publish(s); },
      close,
    };
  }

  // 宿主说 component 对 name 的登记生效没有：变了时调 watch 的回调，used 跟着变了再调 watchUsed 的回调
  setActive(name: string, component: string, on: boolean): void {
    const entry = this.entries.get(keyOf(name, component));
    if (!entry || entry.active === on) return;
    entry.active = on;
    const moved = this.recount(entry);
    for (const fn of [...entry.watchers]) this.guard(component, `relay ${name}`, () => fn(on));
    if (moved) this.tell(entry);
  }

  // 应用信息变了：各登记的 used 重新算，全部算完后对变了的调 watchUsed 的回调
  infoChanged(): void {
    const moved = [...this.entries.values()].filter(entry => this.recount(entry));
    for (const entry of moved) this.tell(entry);
  }

  // 重新算一个登记的 used，返回变了没有
  private recount(entry: Entry): boolean {
    const used = entry.active && declared(this.info(), entry.name);
    if (used === entry.used) return false;
    entry.used = used;
    return true;
  }

  // 调一个登记的 watchUsed 回调(它在这之前已被撤销或换掉时不调)
  private tell(entry: Entry): void {
    const used = entry.used;
    for (const fn of [...entry.usedWatchers]) {
      if (this.entries.get(keyOf(entry.name, entry.component)) !== entry) return;
      this.guard(entry.component, `relay ${entry.name}`, () => fn(used));
    }
  }
}

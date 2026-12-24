// 组件的 ctx.relay(组件进程一侧)：用远程服务(生效的提供方或全部提供方)、登记成提供方、接宿主转来的调用。

import { relayOver, type EveryCore, type RemoteCore } from '../shared/component-services.ts';
import type { RelayProvider, ToProcess } from '../shared/host-protocol.ts';
import { everyServices } from '../shared/manifest.ts';
import type { Caller } from '../shared/public/base.ts';
import type { AppInfo } from '../shared/public/main.ts';
import type { Need } from '../shared/public/manifest.ts';
import type { RelayService, RemoteOptions, Serving } from '../shared/public/services.ts';
import { errorText } from '../shared/util.ts';
import type { Link } from './link.ts';
import type { Owned } from './owned.ts';
import { ServedTable } from './served.ts';

const TELL_LOG_MS = 10_000;   // 不等结果的调用出错，同一个组件的同一个服务最少隔这么久记一行日志(毫秒)

// 使用侧：本进程订阅了的一个名字。state 是宿主发来的最新状态，provider 是宿主发来的生效提供方的组件 id(没有时 null)，
// watchers 为收到上述两项时调用的回调(id 是登记它的组件)，users 是在用它的组件数
interface RemoteEntry {
  state: unknown;
  provider: string | null;
  watchers: Set<{ id: string; fn: (state: unknown) => void }>;
  users: number;
}

// 使用侧：本进程订阅了全部提供方的一个名字。list 是宿主发来的最新名单，watchers 为名单变化时调用的回调(id 是登记它的组件)，
// users 是在用它的组件数
interface EveryEntry {
  list: readonly RelayProvider[];
  watchers: Set<{ id: string; fn: (list: readonly RelayProvider[]) => void }>;
  users: number;
}

// 一个组件对一个名字的把手：core 是内核，wait 是组件取把手时给的等待时间(毫秒；未指定时为 undefined，宿主按默认时长等待)
interface Held<T> {
  core: T;
  wait: number | undefined;
}

// 取把手时给的等待时间：waitMs 是数时记进把手，别的不动
function keepWait(held: Held<unknown>, options: RemoteOptions | undefined): void {
  const ms: unknown = options?.waitMs;
  if (typeof ms === 'number') held.wait = ms;
}

// 等结果的调用里带的等待时间：把手上没有时不带
const waitOf = (held: Held<unknown>): { wait?: number } => (held.wait === undefined ? {} : { wait: held.wait });

export interface RelayPart {
  // 一个组件的 ctx.relay：requires 是它的清单里的 requires，owner 记录卸载时需释放的资源
  serviceFor(id: string, requires: Readonly<Record<string, Need>>, owner: Owned): RelayService;
  infoChanged(): void;                                               // 应用信息变了：重算本进程里的登记被用着没有
  state(name: string, state: unknown, provider: unknown): void;      // 宿主发来订阅着的名字的状态和生效的提供方
  list(name: string, list: readonly RelayProvider[]): void;          // 宿主发来订阅了全部提供方的名字的名单
  active(name: string, component: string, on: boolean): void;        // 宿主告知本进程里一个登记生效没有
  invoke(m: Extract<ToProcess, { t: 'rvInvoke' }>): void;            // 宿主转来的一次调用
}

// info 给出当前的应用信息(各组件的清单由此读取)；now 是当前时间(毫秒)，不等结果的调用出错时日志的限频用
export function relayPart({ post, ask, guard, logError }: Link, info: () => AppInfo, now: () => number): RelayPart {
  const remotes = new Map<string, RemoteEntry>();
  const everies = new Map<string, EveryEntry>();
  const served = new ServedTable(info, guard);        // 提供侧：本进程里组件的登记
  const tellLogged = new Map<string, number>();       // 服务名加组件 id → 上次为不等结果的调用出错记日志的时间

  // 全部提供者都用的服务名
  const isEvery = (name: string): boolean => everyServices(info().components.map(c => c.manifest)).has(name);

  // 一个组件开始用 name：本进程第一个用它的向宿主订阅
  function subscribe(name: string): RemoteEntry {
    let entry = remotes.get(name);
    if (!entry) {
      remotes.set(name, entry = { state: null, provider: null, watchers: new Set(), users: 0 });
      post({ t: 'rvUse', name, on: true });
    }
    entry.users++;
    return entry;
  }

  // 一个组件不用 name 了：本进程没有别的组件在用时向宿主退订
  function unsubscribe(name: string, entry: RemoteEntry): void {
    if (--entry.users > 0) return;
    if (remotes.get(name) === entry) remotes.delete(name);
    post({ t: 'rvUse', name, on: false });
  }

  // 一个组件开始用 name 的全部提供方：本进程第一个用的向宿主订阅
  function subscribeEvery(name: string): EveryEntry {
    let entry = everies.get(name);
    if (!entry) {
      everies.set(name, entry = { list: [], watchers: new Set(), users: 0 });
      post({ t: 'rvEvery', name, on: true });
    }
    entry.users++;
    return entry;
  }

  // 一个组件不用 name 的全部提供方了：本进程没有别的组件在用时向宿主退订
  function unsubscribeEvery(name: string, entry: EveryEntry): void {
    if (--entry.users > 0) return;
    if (everies.get(name) === entry) everies.delete(name);
    post({ t: 'rvEvery', name, on: false });
  }

  // requires 是组件 id 的清单里的 requires，没写在其中的名字不能使用，取把手时抛出异常。
  // use 读状态和生效的提供方、发调用(调用附带组件 id，宿主核对后将其记为调用者)，名字是全部提供者都用的服务时记一行警告(没有唯一的生效提供方)；
  // every 读全部提供方的名单、指定组件发调用，requires 里没给这个名字写 every 时抛出异常；
  // serve 登记成提供方，可通过把手读取该登记是否生效。同一个组件对同一个名字再 use、every 一次，用的是同一个内核
  function serviceFor(id: string, requires: Readonly<Record<string, Need>>, owner: Owned): RelayService {
    const mine = new Map<string, Held<RemoteCore>>();   // 这个组件用着的远程服务
    const mineEvery = new Map<string, Held<EveryCore>>();   // 这个组件用着全部提供方的远程服务
    const every = (name: string, options?: RemoteOptions): EveryCore => {
      const had = mineEvery.get(name);
      if (had) {
        keepWait(had, options);
        return had.core;
      }
      if (!requires[name]?.every) throw new Error(`使用 ${name} 的全部提供方，须在清单的 requires 中写 "${name}": { "every": true }`);
      const entry = subscribeEvery(name);
      owner.add(() => {
        mineEvery.delete(name);
        unsubscribeEvery(name, entry);
      });
      const held: Held<EveryCore> = {
        wait: undefined,
        core: {
          list: () => entry.list,
          watch(fn) {
            const w = { id, fn };
            entry.watchers.add(w);
            return owner.add(() => entry.watchers.delete(w));
          },
          call: (to, method, args) => ask(req => ({ t: 'rvCall', component: id, req, name, to, method, args, ...waitOf(held) })),
          tell: (to, method, args) => post({ t: 'rvCall', component: id, name, to, method, args }),
        },
      };
      keepWait(held, options);
      mineEvery.set(name, held);
      return held.core;
    };
    const use = (name: string, options?: RemoteOptions): RemoteCore => {
      const had = mine.get(name);
      if (had) {
        keepWait(had, options);
        return had.core;
      }
      if (!Object.hasOwn(requires, name)) throw new Error(`使用远程服务 ${name}，须在清单的 requires 中写 "${name}": {}`);
      if (isEvery(name)) post({ t: 'log', component: id, text: `uses ${name}, but all its providers are used: the state stays null`, level: 'warn' });
      const entry = subscribe(name);
      owner.add(() => {
        mine.delete(name);
        unsubscribe(name, entry);
      });
      const held: Held<RemoteCore> = {
        wait: undefined,
        core: {
          state: () => entry.state,
          provider: () => entry.provider,
          watch(fn) {
            const w = { id, fn };
            entry.watchers.add(w);
            return owner.add(() => entry.watchers.delete(w));
          },
          call: (method, args) => ask(req => ({ t: 'rvCall', component: id, req, name, method, args, ...waitOf(held) })),
          tell: (method, args) => post({ t: 'rvCall', component: id, name, method, args }),
        },
      };
      keepWait(held, options);
      mine.set(name, held);
      return held.core;
    };
    const serve = (name: string, impl: Readonly<Record<string, unknown>>): Serving<unknown> => served.serve(name, id, impl, owner, {
      open: () => post({ t: 'rvServe', component: id, name }),
      publish: state => post({ t: 'rvState', component: id, name, state }),
      close: () => post({ t: 'rvClose', component: id, name }),
    });
    return relayOver(use, serve, every);
  }

  // 宿主转来的一次远程调用：交给登记了的实现(调用者是第一个参数)；带 req 的把结果或错误回给宿主，
  // 不带的出错只记日志，TELL_LOG_MS 内同一个组件的同一个服务只记一行
  function invoke(m: Extract<ToProcess, { t: 'rvInvoke' }>): void {
    const { req } = m;
    const failed = (e: unknown): void => {
      if (req !== undefined) return post({ t: 'rvResult', req, error: errorText(e) });
      const key = `${m.name}\n${m.component}`;
      const time = now();
      const last = tellLogged.get(key);
      if (last !== undefined && Math.abs(time - last) < TELL_LOG_MS) return;
      tellLogged.set(key, time);
      logError(m.component, `${m.name}.${m.method}`, e);
    };
    const impl = served.impl(m.name, m.component);
    const fn = impl && Object.hasOwn(impl, m.method) ? impl[m.method] : undefined;
    if (typeof fn !== 'function') return failed(new Error(impl ? `${m.name} 不存在方法 ${m.method}` : `该组件未提供 ${m.name}`));
    const method = fn as (caller: Caller, ...args: unknown[]) => unknown;
    let result: unknown;
    try {
      result = method.call(impl, m.caller, ...m.args);
    } catch (e) {
      return failed(e);
    }
    Promise.resolve(result)
      .then(value => { if (req !== undefined) post({ t: 'rvResult', req, value }); })
      .catch(failed);
  }

  return {
    serviceFor,
    invoke,
    infoChanged: () => served.infoChanged(),
    state(name, state, provider) {
      const entry = remotes.get(name);
      if (!entry) return;
      entry.state = state ?? null;
      entry.provider = typeof provider === 'string' ? provider : null;
      for (const w of [...entry.watchers]) guard(w.id, `relay ${name}`, () => w.fn(entry.state));
    },
    list(name, list) {
      const entry = everies.get(name);
      if (!entry) return;
      entry.list = list;
      for (const w of [...entry.watchers]) guard(w.id, `relay ${name}`, () => w.fn(entry.list));
    },
    active: (name, component, on) => served.setActive(name, component, on),
  };
}

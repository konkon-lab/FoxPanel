// 组件服务里和运行环境无关的部分：总线的监听表、组件数据的读写接口、远程服务的接口、组件在等哪些服务。
// 组件进程、面板页面、媒体页面、画布页面、主窗口共用。

import type { Context, Fiber, Plugin } from 'cordis';
import type { RelayProvider } from './host-protocol.ts';
import type { BusService, RelayService, Remote, RemoteOptions, Serving, StorageOp, StorageService } from './public/services.ts';

// 组件自己的数据：每次读写交给 call(组件进程发消息给宿主，页面走 IPC)
export function storageOver(call: (op: StorageOp) => Promise<unknown>): StorageService {
  return {
    get: key => call({ op: 'get', key }) as Promise<never>,
    set: async (key, value) => { await call({ op: 'set', key, value }); },
    delete: async key => { await call({ op: 'delete', key }); },
  };
}

interface Listener {
  channel: string;
  fn: (data: unknown) => void;
}

// 一个运行环境里的总线
export interface Bus {
  deliver: (channel: string, data: unknown) => void;    // 送给本环境里的监听(别的环境转来的消息也走这里)
  open: () => { bus: BusService; close: () => void };   // 一个组件的 ctx.bus；close 取消它登记的全部监听(组件卸载时调用)
}

// 总线：send 送给本环境里的监听，同时交给 forward 转到别的环境；监听抛出的异常交给 onError，不影响别的监听。
// listen：一个频道在本环境里出现第一个监听时调用 listen(频道, true)，最后一个监听取消时调用 listen(频道, false)(页面用它向宿主登记要收的频道)
export function createBus(
  forward: (channel: string, data: unknown) => void,
  onError: (channel: string, e: unknown) => void,
  listen?: (channel: string, on: boolean) => void,
): Bus {
  const listeners = new Set<Listener>();
  const counts = new Map<string, number>();   // 频道 → 本环境里监听它的个数
  const add = (l: Listener): void => {
    listeners.add(l);
    const n = counts.get(l.channel) ?? 0;
    counts.set(l.channel, n + 1);
    if (n === 0) listen?.(l.channel, true);
  };
  const remove = (l: Listener): void => {
    if (!listeners.delete(l)) return;
    const n = (counts.get(l.channel) ?? 1) - 1;
    if (n > 0) return void counts.set(l.channel, n);
    counts.delete(l.channel);
    listen?.(l.channel, false);
  };
  const deliver = (channel: string, data: unknown): void => {
    for (const l of listeners) {
      if (l.channel !== channel) continue;
      try {
        l.fn(data);
      } catch (e) {
        onError(channel, e);
      }
    }
  };
  return {
    deliver,
    open: () => {
      const mine = new Set<Listener>();
      return {
        bus: {
          send(channel, data) {
            deliver(channel, data);
            forward(channel, data);
          },
          on(channel, fn) {
            const l = { channel, fn };
            add(l);
            mine.add(l);
            return () => {
              remove(l);
              mine.delete(l);
            };
          },
        },
        close: () => {
          for (const l of mine) remove(l);
          mine.clear();
        },
      };
    },
  };
}

// 一个远程服务在使用侧的内核：各运行环境自己订阅状态、发调用(组件进程发消息给宿主，页面走 IPC)
export interface RemoteCore {
  state(): unknown;                                         // 最新的状态；没有提供者时为 null
  provider(): string | null;                                // 生效的提供方的组件 id；没有时为 null
  watch(fn: (state: unknown) => void): () => void;          // 宿主发来状态和生效的提供方时回调；返回取消函数
  call(method: string, args: unknown[]): Promise<unknown>;  // 等结果
  tell(method: string, args: unknown[]): void;              // 不等结果
}

// 一个远程服务的全部提供方在使用侧的内核
export interface EveryCore {
  list(): readonly RelayProvider[];                                            // 登记了的提供方和各自的状态，按组件顺序
  watch(fn: (list: readonly RelayProvider[]) => void): () => void;             // 名单或哪个提供方的状态变了回调；返回取消函数
  call(component: string, method: string, args: unknown[]): Promise<unknown>;  // 交给这个组件的登记，等结果
  tell(component: string, method: string, args: unknown[]): void;              // 不等结果
}

// 用一个远程服务的把手(Remote)，读状态和发调用都经它的内核
export function remoteOver<S, M>(core: RemoteCore): Remote<S, M> {
  return {
    get state() { return core.state() as Readonly<S> | null; },
    get provider() { return core.provider(); },
    watch: fn => core.watch(fn as (state: unknown) => void),
    call: (method, ...args) => core.call(String(method), args as unknown[]) as Promise<never>,
    tell: (method, ...args) => core.tell(String(method), args as unknown[]),
  };
}

// 主进程组件的 ctx.relay：use 取这个名字的内核，every 取这个名字全部提供方的内核，serve 登记提供方；取把手时的选项原样交给 use、every
export function relayOver(
  use: (name: string, options?: RemoteOptions) => RemoteCore,
  serve: (name: string, impl: Readonly<Record<string, unknown>>) => Serving<unknown>,
  every: (name: string, options?: RemoteOptions) => EveryCore,
): RelayService {
  return {
    every(name, options) {
      const core = every(name, options);
      return {
        get list() { return core.list() as never; },
        watch: fn => core.watch(fn as (list: readonly RelayProvider[]) => void),
        call: (component, method, ...args) => core.call(String(component), String(method), args as unknown[]) as Promise<never>,
        tell: (component, method, ...args) => core.tell(String(component), String(method), args as unknown[]),
      };
    },
    use: (name, options) => remoteOver(use(name, options)),
    serve: (name, impl) => serve(name, impl as Readonly<Record<string, unknown>>),
  };
}

// import 一个组件的入口(地址)，取默认导出的插件；没有默认导出时抛出
export async function importPlugin(url: string): Promise<Plugin> {
  const plugin = (await import(/* @vite-ignore */ url) as { default?: Plugin }).default;
  if (!plugin) throw new Error('入口没有默认导出');
  return plugin;
}

export const WAIT_LOG_MS = 5000;  // 组件加载后超过该时长仍在等待服务时，在运行日志中记录一行(毫秒)

// 组件的插件(fiber)开始加载后调用：过 WAIT_LOG_MS 时，它的 inject 里写了、根上下文里还没有的服务，每个经 warn 记一行。
// 返回取消函数，组件卸载时调用
export function watchWaiting(root: Context, fiber: Fiber, warn: (text: string) => void): () => void {
  const timer = setTimeout(() => {
    for (const name of Object.keys(fiber.inject)) if (root.get(name) === undefined) warn(`waiting for service: ${name}`);
  }, WAIT_LOG_MS);
  return () => clearTimeout(timer);
}

// 测试用的组件上下文。加载和卸载与宿主一致(src/component-host/main.ts、src/panel/services.ts)：由真的 Cordis 根上下文派生出带服务的
// 子上下文，在其中启动组件的插件；卸载时由 Cordis 执行清理函数，再释放组件占用的资源。
// 服务由测试给出，只写组件用到的部分，各项按约定的类型检查；组件读取未给出的服务时抛出异常。转成组件入口的上下文类型只在本文件进行。
import type { TestContext } from 'node:test';
import { Context, type Plugin } from 'cordis';
import type {
  AppInfo, Caller, CanvasContext, MainContext, MainServices, PageContext, PageServices, RemoteOptions, Serving, Text, WindowContext, WindowServices,
} from '@konkon-lab/foxpanel-sdk';
import type { Owned } from '../src/component-host/owned.ts';
import type { Users } from '../src/component-host/served.ts';

// 一份字段齐全的应用信息：从源码运行、没有组件、显卡无法读取，more 覆盖其中几项
export const appInfo = (more: Partial<AppInfo> = {}): AppInfo => ({
  version: '1.2.3', packaged: false, runtime: { startupMs: 0, gpuVendor: null }, locale: 'zh-Hans', components: [], ...more,
});

// 远程服务的实现：各方法的第一个参数是调用者
export type Impl = Readonly<Record<string, (caller: Caller, ...args: unknown[]) => unknown>>;

// 约定的类型随服务名或键变化的几项，和内容较多的应用信息：测试按实际用到的给出
interface Faked {
  relay: {
    use?(name: string, options?: RemoteOptions): {
      readonly state?: unknown;
      readonly provider?: string | null;
      watch?(fn: (state: unknown) => void): () => void;
      call?(method: string, ...args: never): Promise<unknown>;
      tell?(method: string, ...args: never): void;
    };
    every?(name: string, options?: RemoteOptions): {
      readonly list?: readonly { component: string; state: unknown }[];
      watch?(fn: (list: readonly { component: string; state: unknown }[]) => void): () => void;
      call?(component: string, method: string, ...args: never): Promise<unknown>;
      tell?(component: string, method: string, ...args: never): void;
    };
    serve?(name: string, impl: Impl): Partial<Serving<unknown>>;
  };
  storage: {
    get?(key: string): Promise<unknown>;
    set?(key: string, value: unknown): Promise<void>;
    delete?(key: string): Promise<void>;
  };
  app: Partial<Omit<MainServices['app'], 'info'>> & {
    info?: Partial<Omit<MainServices['app']['info'], 'components'>> & {
      components?: readonly (Users['components'][number] & { id: string; name?: Text })[];
    };
  };
}

// 一项服务由测试给出的部分：函数与约定一致，对象可以只写用到的成员
type Part<T> = T extends (...args: never[]) => unknown ? T : T extends object ? Partial<T> : T;
export type Parts<S> = { [K in keyof S]?: K extends keyof Faked ? Faked[K] : Part<S[K]> };

// 组件的入口模块给出的插件
interface Entry<C> {
  inject?: string[];
  apply(ctx: C): unknown;
}

export interface LoadOptions<S> {
  provided?: Parts<S>;   // 宿主或别的组件在根上下文里提供的服务，插件经 inject 取用
  owned?: Owned;         // 组件占用的资源，卸载时在清理函数全部完成后释放
}

export interface LoadedComponent {
  service(name: string): unknown;   // 组件提供的服务；没有提供时为 undefined
  unload(): Promise<void>;          // 卸载；清理函数抛出的异常由此抛出。重复调用时返回同一次卸载的结果
}

// 在一个新的根上下文里加载组件，测试结束时卸载。入口抛出的异常由返回的 promise 给出
async function load<S>(t: TestContext, entry: Entry<Context & S>, parts: Parts<S>, options: LoadOptions<S>): Promise<LoadedComponent> {
  const { provided = {}, owned } = options;
  const root = new Context();
  for (const [name, service] of Object.entries(provided)) root.provide(name, service);
  const fiber = root.extend(parts).plugin(entry as Plugin);
  const dispose = async (): Promise<void> => {
    await fiber.dispose();
    owned?.release(fn => { fn(); });
  };
  try {
    await fiber;
  } catch (e) {
    await dispose();
    throw e;
  }
  let unloading: Promise<void> | undefined;
  const unload = (): Promise<void> => unloading ??= dispose().then(() => {
    // Cordis 将清理函数和监听里抛出的异常记进日志，不向外抛出
    const failure = root.logger.buffer.find(m => m.type === 'error');
    if (failure) throw failure.args[0];
  });
  t.after(unload);
  return { service: name => root.get(name) as unknown, unload };
}

type CanvasServices = Omit<CanvasContext, keyof Context>;

export const loadMain = (t: TestContext, entry: Entry<MainContext>, parts: Parts<MainServices>, options: LoadOptions<MainServices> = {}): Promise<LoadedComponent> => load(t, entry, parts, options);
export const loadPage = (t: TestContext, entry: Entry<PageContext>, parts: Parts<PageServices>, options: LoadOptions<PageServices> = {}): Promise<LoadedComponent> => load(t, entry, parts, options);
export const loadWindow = (t: TestContext, entry: Entry<WindowContext>, parts: Parts<WindowServices>, options: LoadOptions<WindowServices> = {}): Promise<LoadedComponent> => load(t, entry, parts, options);
export const loadCanvas = (t: TestContext, entry: Entry<CanvasContext>, parts: Parts<CanvasServices>, options: LoadOptions<CanvasServices> = {}): Promise<LoadedComponent> => load(t, entry, parts, options);

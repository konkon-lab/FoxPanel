// 测试用的远程服务把手：fakeRemote 是 ctx.relay.use 给出的一种(生效的提供方)，fakeEvery 是 ctx.relay.every 给出的一种(全部提供方)。
// 提供方和状态由测试以 set 给出，每次给出均调用 watch 的回调，与宿主一致(src/component-host/relay.ts)；
// 组件发出的调用按次序记录在 calls 中，再交给测试给出的处理函数
import assert from 'node:assert/strict';
import type { Provided, Remote, RemoteEvery } from '@konkon-lab/foxpanel-sdk';
import { remoteOver } from '../src/shared/component-services.ts';

// 方法表 M 的一次调用：方法名和参数
type CallOf<M> = { [K in keyof M]: M[K] extends (...args: infer A) => unknown ? [method: K, ...args: A] : never }[keyof M];

// 提供方对调用的处理；C 是一次调用的内容。没有给出的一种调用不应发生，发生时测试失败
export interface Handlers<C extends unknown[]> {
  call?(...call: C): unknown;   // 等结果的调用：返回值或抛出的异常交给组件
  tell?(...call: C): void;      // 不等结果的调用
}

const unexpected = (how: string, call: unknown[]): never => assert.fail(`不应以 ${how} 发出调用：${JSON.stringify(call)}`);

// calls 的每一项以调用时生效的提供方开头。没有生效的提供方时，等结果的调用失败，不等结果的调用忽略
export function fakeRemote<S = unknown, M = unknown>(handlers: Handlers<CallOf<M>> = {}): {
  remote: Remote<S, M>;
  calls: [provider: string | null, ...call: CallOf<M>][];
  set(provider: string | null, state?: unknown): void;   // 生效的提供方和它发布的状态，null = 没有
} {
  const watchers = new Set<(state: unknown) => void>();
  const calls: [string | null, ...CallOf<M>][] = [];
  let provider: string | null = null;
  let state: unknown = null;
  const record = (method: string, args: unknown[]): CallOf<M> => {
    const call = [method, ...args] as CallOf<M>;
    calls.push([provider, ...call]);
    return call;
  };
  return {
    remote: remoteOver<S, M>({
      state: () => state,
      provider: () => provider,
      watch(fn) {
        watchers.add(fn);
        return () => { watchers.delete(fn); };
      },
      async call(method, args) {
        const call = record(method, args);
        if (provider === null) throw new Error('没有生效的提供方');
        return await (handlers.call ? handlers.call(...call) : unexpected('call', call));
      },
      tell(method, args) {
        const call = record(method, args);
        if (provider === null) return;
        if (handlers.tell) handlers.tell(...call);
        else unexpected('tell', call);
      },
    }),
    calls,
    set(nextProvider, nextState = null) {
      provider = nextProvider;
      state = nextState;
      for (const fn of [...watchers]) fn(state);
    },
  };
}

// 调用指定的组件不在名单里时，等结果的调用失败，不等结果的调用忽略
export function fakeEvery<S, M>(handlers: Handlers<[component: string, ...call: CallOf<M>]>): {
  remote: RemoteEvery<S, M>;
  calls: [component: string, ...call: CallOf<M>][];
  set(list: readonly { component: string; state: unknown }[]): void;   // 登记了的提供方和各自发布的状态，按组件顺序
} {
  type Call = [component: string, ...call: CallOf<M>];
  const watchers = new Set<(list: readonly Provided<S>[]) => void>();
  const calls: Call[] = [];
  let list: readonly Provided<S>[] = [];
  const listed = (component: string): boolean => list.some(p => p.component === component);
  return {
    remote: {
      get list() { return list; },
      watch(fn) {
        watchers.add(fn);
        return () => { watchers.delete(fn); };
      },
      async call(...given) {
        const call = given as unknown as Call;
        calls.push(call);
        if (!listed(call[0])) throw new Error(`${call[0]} 不在名单里`);
        return await (handlers.call ? handlers.call(...call) : unexpected('call', call)) as never;
      },
      tell(...given) {
        const call = given as unknown as Call;
        calls.push(call);
        if (!listed(call[0])) return;
        if (handlers.tell) handlers.tell(...call);
        else unexpected('tell', call);
      },
    },
    calls,
    set(next) {
      list = next as readonly Provided<S>[];
      for (const fn of [...watchers]) fn(list);
    },
  };
}

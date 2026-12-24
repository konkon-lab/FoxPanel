// 假的远程服务把手(ctx.relay.use 给的那一种)：生效的提供方和它的状态由测试给出

export interface FakeRemote {
  readonly provider: string | null;
  readonly state: unknown;
  watch(fn: (state: unknown) => void): () => void;
}

// 生效的提供方及其状态以 set 更新，每次更新都以新的状态调用 watch 的回调；没有生效的提供方时两项均为 null
export function fakeRemote(): { remote: FakeRemote; set(provider: string | null, state?: unknown): void } {
  const watchers = new Set<(state: unknown) => void>();
  let provider: string | null = null;
  let state: unknown = null;
  return {
    remote: {
      get provider() { return provider; },
      get state() { return state; },
      watch(fn) {
        watchers.add(fn);
        return () => { watchers.delete(fn); };
      },
    },
    set(nextProvider, nextState = null) {
      provider = nextProvider;
      state = nextState;
      for (const fn of [...watchers]) fn(state);
    },
  };
}

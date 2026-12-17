// 本组件主进程部分的状态(ctx.state)的收窄：收窄失败或值为 null 时保留上一份，主进程部分重载、进程重启期间界面不闪；
// 一份都没收到过时为 null。主窗口和面板页面里都能用。

import { shallowRef, watchSyncEffect, type ShallowRef } from 'vue';
import type { ReadStateService } from '@konkon-lab/foxpanel-sdk';

export interface KeptState<T> {
  local: Readonly<ShallowRef<T | null>>;        // 收窄后的状态
  connect(state: ReadStateService): void;       // 接上本组件的状态(组件加载时)
  stop(): void;                                 // 不再跟着状态更新
}

// read 收窄主进程部分发布的值，格式不符时给 null；给了 state 时直接接上。每一份到来时立即收窄，没人读也照样记下
export function keptState<T>(read: (v: unknown) => T | null, state?: ReadStateService): KeptState<T> {
  const source = shallowRef<ReadStateService | null>(state ?? null);
  const local = shallowRef<T | null>(null);
  const stop = watchSyncEffect(() => {
    const raw = source.value?.value.value ?? null;
    const next = raw === null ? null : read(raw);
    if (next !== null) local.value = next;
  });
  return { local, connect: s => { source.value = s; }, stop };
}

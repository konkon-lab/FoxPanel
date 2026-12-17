// 本组件主进程部分的状态(ctx.state)的收窄：收窄失败或值为 null 时保留上一份，主进程部分重载、进程重启期间界面不闪；
// 一份都没收到过时为 null。

import { shallowRef, watchSyncEffect, type ShallowRef } from 'vue';
import type { BusService, ReadStateService } from '@konkon-lab/foxpanel-sdk';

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

export interface RemoteState<T> {
  local: ShallowRef<T | null>;                   // 主进程部分的状态；没收到之前为 null
  connect(bus: BusService): void;                // 连接总线：接收状态，并请求当前状态
  send(channel: string, data?: unknown): void;   // 发一条消息给主进程部分；连接总线之前不发送
}

// state 是主进程部分推状态的频道，get 是请求当前状态的频道；read 收窄接收的数据，格式不符的予以丢弃
export function remoteState<T>(channels: { state: string; get: string }, read: (v: unknown) => T | null): RemoteState<T> {
  const local = shallowRef<T | null>(null);
  let bus: BusService | null = null;
  return {
    local,
    connect(to) {
      bus = to;
      to.on(channels.state, data => {
        const s = read(data);
        if (s) local.value = s;
      });
      to.send(channels.get);
    },
    send: (channel, data) => bus?.send(channel, data),
  };
}

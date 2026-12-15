// 主窗口里看组件主进程部分的状态：主进程部分推送的状态(响应式)，和发给它的消息。

import { shallowRef, type ShallowRef } from 'vue';
import type { BusService } from '@konkon-lab/foxpanel-sdk';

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

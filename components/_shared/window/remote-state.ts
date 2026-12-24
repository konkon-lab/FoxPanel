// 与本组件主进程部分的连接：它经 ctx.state 发布的状态，和经总线发往它的消息。主窗口和面板页面里都能用。
// local 在状态收窄失败或为 null 时保留上一份，主进程部分重载、进程重启期间界面不闪；一份都没收到过时为 null。
// current 不保留：主进程部分未运行时为 null，进行中的操作依据它显示。

import { shallowRef, watchSyncEffect, type ShallowRef } from 'vue';
import type { BusService, ReadStateService } from '@konkon-lab/foxpanel-sdk';

// 连接所需的两项服务，主窗口和面板页面的上下文里都有
export interface OwnServices {
  state: ReadStateService;
  bus: BusService;
}

export interface OwnMain<T> {
  local: Readonly<ShallowRef<T | null>>;          // 收窄后的状态，保留最近合格的一份
  current: Readonly<ShallowRef<T | null>>;        // 收窄后的状态，此刻没有合格的一份时为 null
  connect(ctx: OwnServices): void;                // 连接本组件的状态和总线(组件加载时)
  send(channel: string, data?: unknown): void;    // 发一条消息给主进程部分；连接之前不发
  stop(): void;                                   // 状态停止更新
}

// read 收窄主进程部分发布的值，格式不符时给 null。每一份到来时立即收窄，没有读取者时同样记录
export function ownMain<T>(read: (v: unknown) => T | null): OwnMain<T> {
  const own = shallowRef<OwnServices | null>(null);
  const local = shallowRef<T | null>(null);
  const current = shallowRef<T | null>(null);
  const stop = watchSyncEffect(() => {
    const raw = own.value?.state.value.value ?? null;
    const next = raw === null ? null : read(raw);
    if (next !== null) local.value = next;
    current.value = next;
  });
  return {
    local,
    current,
    connect: ({ state, bus }) => { own.value = { state, bus }; },
    send: (channel, data) => own.value?.bus.send(channel, data),
    stop,
  };
}

// 首个按键请求前台时鼠标左键仍处于按下状态(点击键帽所致)：Windows 此时可能拒绝切换前台，待左键松开后重新请求。不加载原生库。

import { setTimeout as delay } from 'node:timers/promises';

const CLICK_WAIT_MS = 2000; // 等待发起输入的鼠标左键松开的上限(毫秒)

// 桌面这一刻的状态
export interface ClickState {
  foreground(): bigint | null;   // 前台窗口的句柄
  leftDown(): boolean;           // 鼠标左键按着
}

// 按下键帽时记住这次点击。首次请求期间松开的左键也能触发一次重试。
export async function startOnClick(click: ClickState, start: () => boolean, current: () => boolean): Promise<boolean> {
  const origin = click.leftDown() ? click.foreground() : undefined;
  if (start()) return true;
  if (origin === undefined) return false;

  const until = performance.now() + CLICK_WAIT_MS;
  while (current() && click.foreground() === origin && performance.now() < until) {
    if (!click.leftDown()) return start();
    await delay(10);
  }
  return false;
}

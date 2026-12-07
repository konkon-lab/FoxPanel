// 第一个键要前台时鼠标左键还按着(点键帽的那一下)：Windows 这时可能不给前台，等左键松开再要一次。不加载原生库。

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

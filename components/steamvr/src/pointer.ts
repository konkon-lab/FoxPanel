// 手柄指针的逐帧判断：是否获取指尖、指尖获取结果对应的日志内容、圆点的显示状态。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Tip } from './api.ts';

const TIP_RETRY_MS = 1000;   // 无法从手柄模型获取指尖时的重试间隔

// 是否获取指尖：设备序号与上一帧不同时获取；序号有效(valid)却尚无指尖(hasTip)时，距上次获取(tipAt)达到 TIP_RETRY_MS 才获取。时间都是 ms
export function needTip(prevDevice: number, device: number, valid: boolean, hasTip: boolean, now: number, tipAt: number): boolean {
  return device !== prevDevice || (!hasTip && valid && now - tipAt >= TIP_RETRY_MS);
}

// 一只手(hand：left / right)取指尖的结果记成一行日志：获取成功时记录模型名；无法读取模型名或模型中无指尖时记为错误，该手无法指向面板
export function tipNote(hand: string, tip: Tip): { text: string; level: LogLevel | undefined } {
  if (tip.mat) return { text: `vr: ${hand} controller model ${tip.model}`, level: undefined };
  if (!tip.model) return { text: `vr: ${hand} controller has no render model name, this hand cannot point`, level: 'error' };
  return { text: `vr: ${hand} controller model ${tip.model} has no tip, this hand cannot point`, level: 'error' };
}

// 圆点的显示状态：shown 为已记录的状态，on 为本帧期望的状态；两者不同时才调用 apply(通知 SteamVR)，成功后记为 on，失败时于下一帧重试。返回应保存的状态
export function nextDotShown(shown: boolean, on: boolean, apply: (on: boolean) => boolean): boolean {
  if (shown === on) return shown;
  return apply(on) ? on : shown;
}

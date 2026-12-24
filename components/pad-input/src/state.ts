// 显示方(远程服务 panels 的提供方)的状态：是否已连接、已连接手柄的种类。主进程部分从 panels 的状态中提取并推送给主窗口部分，
// 面板页面同样从 panels 的状态中读取手柄的种类(Index 的左手面键为 B、A)。主进程部分另从中读取本组件的面板是否处于手柄输入。

import type { ControllerKind } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';

const KINDS: readonly ControllerKind[] = ['touch', 'index', 'vive', 'other'];

export interface HostState {
  connected: boolean;                  // 存在显示方且已连接
  controller: ControllerKind | null;   // 已连接手柄的种类；未知时为 null
}

export const NO_HOST: HostState = { connected: false, controller: null };

const kindOf = (v: unknown): ControllerKind | null => KINDS.find(k => k === v) ?? null;

// 远程服务 panels 的状态(由其他组件发布)收窄；没有状态或格式无效时视为未连接
export function hostOf(raw: unknown): HostState {
  if (!isObject(raw)) return NO_HOST;
  return { connected: raw['connected'] === true, controller: kindOf(raw['controller']) };
}

// 面板 id 正处于手柄输入，依据为远程服务 panels 的状态。没有状态(没有生效的显示方、显示方尚未发布过状态)时不处于手柄输入：
// 显示方从未进入手柄输入的状态开始，停止时手柄输入随之结束
export const inPad = (raw: unknown, id: string): boolean => isObject(raw) && raw['pad'] === id;

// 主进程部分发布的状态收窄；格式无效时为 null
export function readHost(raw: unknown): HostState | null {
  if (!isObject(raw) || typeof raw['connected'] !== 'boolean') return null;
  return { connected: raw['connected'], controller: kindOf(raw['controller']) };
}

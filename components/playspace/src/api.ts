// 组件用到的 SteamVR 能力：设备姿态、按键、空间配置(站立空间的原点和安全边界)。原生实现在 vr.ts，测试用假的实现。
// 姿态均按原始空间(驱动的坐标系，不随游玩空间移动)读取。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import type { Quad } from './space.ts';

// 动作、动作集、输入源的句柄(uint64；小的数是 number，大的是 bigint)
export type Handle = number | bigint;

export interface Pose {
  valid: boolean;   // 设备已连接、姿态有效、追踪正常
  mat: Mat34;
}

export interface SpaceVr {
  shutdown(): void;

  // ---------- 系统 ----------
  poses(): (index: number) => Pose;          // 取一次全部设备的姿态，按设备序号读；0 号是头显
  roleIndex(role: number): number;           // 一只手(ROLE_LEFT / ROLE_RIGHT)的设备序号；没有设备时是 1–63 以外的数
  universeId(): bigint;                      // 头显的追踪空间编号，0 = 没有
  events(): number[];                        // 取出待处理事件的类型

  // ---------- 输入 ----------
  handle(kind: 'set' | 'action' | 'source', name: string): Handle;   // 取不到时抛出
  activate(set: Handle): void;               // 更新动作集(优先级 0，按键输入仍传递给游戏)
  button(action: Handle, device: Handle): boolean;   // 数字动作在该手上处于按下状态

  // ---------- 空间配置 ----------
  revert(): void;                            // 工作副本恢复成生效的配置
  // 工作副本中站立空间的原点；不存在时(未进行房间设置)使用当前生效的原点；均无法读取或不是刚体变换时为 null
  standing(): Mat34 | null;
  bounds(): Quad[];                          // 工作副本里的安全边界
  setStanding(m: Mat34): void;
  setBounds(quads: readonly Quad[]): void;
  showPreview(): void;                       // 工作副本立即生效，不写入配置
  hidePreview(): void;
  commit(): boolean;                         // 工作副本写进生效的配置
}

export interface ConnectOptions {
  appManifest: string;      // 本组件的 SteamVR 应用清单
  appKey: string;           // 清单里的应用键
  actionManifest: string;   // 动作清单
  log(text: string, level?: LogLevel): void;
}

// 探测和连接的方式
export interface SpaceBackend {
  running(): boolean;       // SteamVR 在运行
  connect(options: ConnectOptions): SpaceVr;   // 连不上时抛出
}

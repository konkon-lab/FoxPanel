// 组件用到的 SteamVR 能力：设备姿态、按键、空间配置(站立空间的原点和安全边界)。原生实现在 vr.ts，测试用假的实现。
// 姿态均按原始空间(驱动的坐标系，不随游玩空间移动)读取，仅追踪正常的设备视为有效。

import type { TrackingVr } from '../../_shared/openvr/api.ts';
import type { AppOptions } from '../../_shared/openvr/app.ts';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import type { Quad } from './space.ts';

export interface SpaceVr extends TrackingVr {
  universeId(): bigint;                      // 头显的追踪空间编号，0 = 没有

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

// 探测和连接的方式
export interface SpaceBackend {
  running(): boolean;                        // SteamVR 在运行
  connect(options: AppOptions): SpaceVr;     // 连不上时抛出
}

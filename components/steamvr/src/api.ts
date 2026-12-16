// SteamVR 组件用到的两组原生能力的接口：Vr(悬浮窗口、姿态、输入、应用登记)和 Gpu(共享纹理复制到常驻纹理)。
// 公共部分在 _shared/openvr/api.ts，这里只列组件另外用到的方法。原生实现是 openvr.ts 的 OpenVR 和 _shared/d3d/device.ts 的 D3D，不碰原生库的实现在 fake.ts。
// 面板空间：这里的姿态、位置、射线共用的坐标系，Y 朝上，单位米；原点和朝向由各个实现定(OpenVR 的见 openvr.ts)。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { FrameGpu, Handle, OverlayVr } from '../../_shared/openvr/api.ts';
import type { Mat34, Vec3 } from '../../_shared/openvr/mat.ts';

// 射线和悬浮窗口的交点：u 从左到右、v 从下到上(v 按边长等于面板宽度的正方形算)，point 是交点在面板空间里的位置
export interface Hit {
  u: number;
  v: number;
  point: Vec3;
}

// 二维动作在一只手上的值
export interface Axis {
  x: number;
  y: number;
}

// 一只手柄的模型和模型里的指尖
export interface Tip {
  model: string;      // 手柄模型的名字；读不到时为空串
  mat: Mat34 | null;  // 指尖相对手柄的变换；取不到时为 null
}

export interface Vr extends OverlayVr {
  // ---------- 系统 ----------

  // 头显所在显卡的 LUID，0 = 未知
  outputLuid(): bigint;
  // 头显的型号，空 = 未知
  headset?(): string;

  // ---------- 悬浮窗口 ----------

  // 仅显示纹理中的一块：左、上、右、下边界在纹理宽高中的比例(0–1，顶部为 0)
  setBounds(h: Handle, left: number, top: number, right: number, bottom: number): void;
  // 射线(起点 source、方向 dir，面板空间)与悬浮窗口求交；未命中时为 null
  intersect(h: Handle, source: readonly number[], dir: readonly number[]): Hit | null;

  // ---------- 输入 ----------

  // 设置动作清单(actions.json 的路径)；返回错误码，0 = 成功
  setManifest(file: string): number;
  // 二维动作在某个输入源(手)上的值：x 向右为正、y 向上为正，范围均为 -1–1；未绑定或动作集未激活时为 (0, 0)
  vector(action: Handle, device: Handle): Axis;
  // 使某只手的手柄振动 seconds 秒，strength 为强度(0–1)
  pulse(action: Handle, device: Handle, seconds: number, strength: number): void;
  // SteamVR 的系统菜单是否打开
  dashboard(): boolean;
  // 在桌面上打开应用键 key 的手柄按键绑定界面，初始显示动作集 set；返回错误码，0 = 成功
  openBindings(key: string, set: Handle): number;
  // 设备 index 的手柄模型名和模型里指尖相对手柄的变换
  tip(index: number, source: Handle): Tip;

  // ---------- 应用登记 ----------

  // 应用键 key 没登记过时登记应用清单 manifest，并设为随 SteamVR 启动
  register(manifest: string, key: string): void;
}

// 设备丢了时各方法抛出 GpuLost
export type Gpu = FrameGpu;

// 连接时给的选项
export interface ConnectOptions {
  // 面板空间跟着游玩空间：别的程序挪动游玩空间(调高视角、拖动、转向)时，面板空间留在真实房间里不动，
  // 留在空间里的面板相对人的位置不变；为假时面板空间即站立空间，面板固定于游戏世界中
  follow: boolean;
  log(text: string, level?: LogLevel): void;
}

// 建立一次连接所需的三项接口
export interface VrBackend {
  // SteamVR 装了且正在运行
  running(): boolean;
  // 以悬浮窗口应用身份连接；连接失败时抛出异常
  connect(options: ConnectOptions): Vr;
  // 在 luid 指定的显卡上创建设备(0 = 默认显卡)；创建失败时抛出异常
  gpu(luid: bigint): Gpu;
}

// 各组件用到的 SteamVR 和显卡能力的公共部分的接口：各组件在此之上加自己用到的方法。
// 原生实现是 base.ts 的 OpenVrCore、OpenVrBase 和 ../d3d/device.ts 的 D3D，不碰原生库的实现在 fake.ts。

import type { Mat34 } from './mat.ts';

// 悬浮窗口、动作、动作集、输入源的句柄(uint64；小的数是 number，大的是 bigint)
export type Handle = number | bigint;

// 一个设备的姿态
export interface Pose {
  valid: boolean;   // 姿态有效且设备连着
  mat: Mat34;       // 行主序 3×4
}

// 数字动作在一只手上的状态：down 是按着，changed 是和上一次更新动作集时不同
export interface Button {
  down: boolean;
  changed: boolean;
}

// 一个动作集和它的输入优先级
export interface ActiveSet {
  set: Handle;
  priority: number;
}

// 二维动作的值：x 向右为正、y 向上为正，范围均为 -1–1
export interface Axis {
  x: number;
  y: number;
}

// 设备姿态、事件和动作
export interface TrackingVr {
  // 结束这次连接；之后姿态均为无效
  shutdown(): void;
  // 取出所有待处理事件的类型
  events(): number[];
  // 一只手(ROLE_LEFT / ROLE_RIGHT)的设备序号；没有设备时是 1–63 以外的数
  roleIndex(role: number): number;
  // 取一次全部设备的姿态，返回按设备序号读的函数；0 号是头显。所在的空间由各个实现定
  poses(): (index: number) => Pose;
  // 动作集、动作、输入源的句柄；取不到时抛出
  handle(kind: 'set' | 'action' | 'source', name: string): Handle;
  // 更新动作状态：激活 sets 中的各动作集，其余动作集不激活
  activate(...sets: readonly ActiveSet[]): void;
  // 数字动作在某个输入源(手)上的状态
  button(action: Handle, source: Handle): Button;
  // 二维动作在某个输入源(手)上的值；未绑定按键或动作集未激活时为 (0, 0)
  vector(action: Handle, source: Handle): Axis;
}

// 加上悬浮窗口。位置所在的空间和 poses 的相同
export interface OverlayVr extends TrackingVr {
  // 头显刷新率(Hz)
  refreshRate(): number;
  // 创建一个悬浮窗口(初始隐藏)；若该键已被本次连接中创建且未成功销毁的悬浮窗口占用，则接管该窗口并将其隐藏；
  // 创建失败时(包括键已被其他程序占用)抛出异常
  overlay(key: string, name: string): Handle;
  destroy(h: Handle): void;
  // 显示 / 隐藏；返回是否成功
  show(h: Handle): boolean;
  hide(h: Handle): boolean;
  // 宽度(米)
  setWidth(h: Handle, meters: number): void;
  // 排序，大的画在上面
  setSortOrder(h: Handle, order: number): void;
  // 贴一张 width × height 的图像：rgba 是像素(每像素 4 字节，自上而下逐行)；返回错误码，0 = 成功
  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number;
  // 贴一张显卡设备的纹理；返回错误码，0 = 成功
  setTexture(h: Handle, texture: unknown): number;
  // 纹理按预乘透明度绘制(页面提交的帧即为此格式)
  setPremultiplied(h: Handle): void;
  // 悬浮窗口的位置
  place(h: Handle, mat: Mat34): void;
  // 悬浮窗口附着于设备：mat 为其相对设备 device(设备序号，0 号为头显)的变换，此后由 SteamVR 驱动其随设备移动；
  // 再次调用 place 时恢复为绝对位置
  placeOn(h: Handle, device: number, mat: Mat34): void;
}

// 将页面的帧(共享纹理)复制到常驻纹理。设备丢失时各方法抛出异常
export interface FrameGpu {
  // GPU 进度查询(每个悬浮窗口一个)
  createQuery(): unknown;
  // 常驻的 width×height BGRA 纹理
  createTexture(width: number, height: number): unknown;
  // 打开共享纹理的句柄，提交整张复制到 dst 并在 query 上标记；返回已打开的源纹理(复制完成后由调用方释放)
  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown;
  // query 之前提交的复制是否已经完成(不等待)
  done(query: unknown): boolean;
  // 释放纹理、查询、源纹理；空值时忽略
  release(obj: unknown): void;
  // 关闭宿主复制到本进程的共享纹理句柄
  closeHandle(handle: bigint): void;
  // 释放设备
  dispose(): void;
}

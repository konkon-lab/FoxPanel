// 截图翻译用到的原生能力的接口：SnapVr(姿态、眼睛的视锥、悬浮窗口、动作)。
// 只列用到的方法。不碰原生库的实现在 fake.ts。姿态和悬浮窗口的位置都在站立空间里。

import type { Button, Handle, Pose } from '../../_shared/openvr/base.ts';
import type { EyeFrustum } from '../../_shared/openvr/eye.ts';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import type { Eye } from '../../_shared/openvr/structs.ts';

export interface SnapVr {
  // 结束这次连接
  shutdown(): void;

  // ---------- 系统 ----------

  // 取出所有待处理事件的类型
  events(): number[];
  // 头显刷新率(Hz)
  refreshRate(): number;
  // 一只手(ROLE_LEFT / ROLE_RIGHT)的设备序号；没有设备时是 1–63 以外的数
  roleIndex(role: number): number;
  // 取一次全部设备的姿态，返回按设备序号读的函数；0 号是头显
  poses(): (index: number) => Pose;
  // 一只眼睛的视锥
  frustum(eye: Eye): EyeFrustum;
  // 眼睛相对头显的变换；SteamVR 给的不是刚体变换时抛出
  eyeToHead(eye: Eye): Mat34;

  // ---------- 悬浮窗口 ----------

  // 创建悬浮窗口(隐藏)；该键已被本次连接中创建且未成功销毁的悬浮窗口占用时接管并隐藏该窗口；创建失败时抛出异常
  overlay(key: string, name: string): Handle;
  destroy(h: Handle): void;
  // 显示 / 隐藏；返回是否成功
  show(h: Handle): boolean;
  hide(h: Handle): boolean;
  // 宽度(米)
  setWidth(h: Handle, meters: number): void;
  // 排序值，值较大者显示在上层
  setSortOrder(h: Handle, order: number): void;
  // 设置一张 width × height 的图像：rgba 为像素(每像素 4 字节，自上而下逐行)；返回错误码，0 = 成功
  setPixels(h: Handle, rgba: Uint8Array, width: number, height: number): number;
  // 设置一张显卡纹理；返回错误码，0 = 成功
  setTexture(h: Handle, texture: unknown): number;
  // 贴的纹理是预乘透明度的
  setPremultiplied(h: Handle): void;
  // 悬浮窗口的位置
  place(h: Handle, mat: Mat34): void;
  // 悬浮窗口附着于某个设备，mat 为相对该设备的姿态；再次调用 place 时恢复为站立空间定位
  placeOn(h: Handle, device: number, mat: Mat34): void;

  // ---------- 输入 ----------

  // 动作集、动作、输入源的句柄；取不到时抛出
  handle(kind: 'set' | 'action' | 'source', name: string): Handle;
  // 更新动作状态：激活一个动作集，priority 是它的输入优先级
  activate(set: Handle, priority: number): void;
  // 数字动作在某个输入源(手)上的状态
  button(action: Handle, source: Handle): Button;
  // 一维模拟动作在某个输入源(手)上的值；该手上未绑定此动作的按键时为 null
  axis(action: Handle, source: Handle): number | null;
  // 数字动作或一维模拟动作在某个输入源(手)上的状态来自哪个按键：按键的句柄，同一个按键的一样；不知道时为 null
  origin(kind: 'digital' | 'analog', action: Handle, source: Handle): Handle | null;
}

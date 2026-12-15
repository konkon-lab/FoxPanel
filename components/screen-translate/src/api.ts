// 截图翻译用到的原生能力的接口：SnapVr(姿态、眼睛的视锥、悬浮窗口、动作)和 SnapGpu(眼睛图像的读回、把页面的帧复制到常驻纹理)。
// 只列用到的方法。原生实现在 native.ts，不碰原生库的实现在 fake.ts。姿态和悬浮窗口的位置都在站立空间里。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Box } from '../../_shared/d3d/device.ts';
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
  // 设置一张 SnapGpu 纹理；返回错误码，0 = 成功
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

// 一只眼睛这一刻的图像(SteamVR 合成好的画面)：width × height 是它的像素数
export interface EyeImage {
  width: number;
  height: number;
  // 开始把 box 这块区域读回内存，返回这次读回的令牌(交给 SnapGpu.poll)；图像的格式读不回、区域不在图像里时抛出
  begin(box: Box): unknown;
  // 释放该图像及由其发起的读回(无论读回是否完成)
  close(): void;
}

// 设备丢失时各方法抛出的错误，可由 lost 识别
export interface SnapGpu {
  // ---------- 眼睛的图像 ----------

  // 获取一只眼睛当前的图像；SteamVR 当前无法提供时为 null
  openEye(eye: Eye): EyeImage | null;
  // EyeImage.begin 开始的读回完成没有：完成了是读回的像素，还没完成是 null(不等待)
  poll(token: unknown): Bitmap | null;
  // 判断该错误是否表示显卡设备丢失(该设备上的调用均不会再成功)
  lost(error: unknown): boolean;

  // ---------- 页面的帧 ----------

  // GPU 进度查询
  createQuery(): unknown;
  // 常驻的 width×height BGRA 纹理
  createTexture(width: number, height: number): unknown;
  // 打开共享纹理的句柄，提交整张复制到 dst 并在 query 上标记；返回打开的源纹理(复制完成后由调用方释放)
  beginCopy(handle: bigint, dst: unknown, query: unknown): unknown;
  // query 之前提交的复制是否已经完成(不等待)
  done(query: unknown): boolean;
  // 释放纹理、查询或源纹理；空值时忽略
  release(obj: unknown): void;
  // 关掉宿主复制进本进程的共享纹理句柄
  closeHandle(handle: bigint): void;
  // 释放设备
  dispose(): void;
}

// 连接时给的选项
export interface ConnectOptions {
  appManifest: string;      // SteamVR 应用清单的路径
  appKey: string;           // 清单中该应用的键；连接后本进程在 SteamVR 中被标识为该应用
  actionManifest: string;   // 动作清单(actions.json)的路径
  log(text: string, level?: LogLevel): void;
}

// 一次连接：SteamVR 和头显所在显卡上的设备
export interface SnapLink {
  vr: SnapVr;
  gpu: SnapGpu;
}

export interface SnapBackend {
  // SteamVR 装了且正在运行
  running(): boolean;
  // 以悬浮窗口应用身份连接、标识应用键、设置动作清单、在头显所在显卡上创建设备；连接失败时抛出异常
  connect(options: ConnectOptions): SnapLink;
}

// 截图翻译用到的原生能力的接口：SnapVr(姿态、眼睛的视锥、悬浮窗口、动作)和 SnapGpu(眼睛图像的读回、把页面的帧复制到常驻纹理)。
// 公共部分在 _shared/openvr/api.ts，这里只列另外用到的方法。原生实现在 native.ts，不碰原生库的实现在 fake.ts。姿态和悬浮窗口的位置都在站立空间里。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Box } from '../../_shared/d3d/device.ts';
import type { FrameGpu, Handle, OverlayVr } from '../../_shared/openvr/api.ts';
import type { EyeFrustum } from '../../_shared/openvr/eye.ts';
import type { Mat34 } from '../../_shared/openvr/mat.ts';
import type { Eye } from '../../_shared/openvr/structs.ts';

export interface SnapVr extends OverlayVr {
  // 一只眼睛的视锥
  frustum(eye: Eye): EyeFrustum;
  // 眼睛相对头显的变换；SteamVR 给的不是刚体变换时抛出
  eyeToHead(eye: Eye): Mat34;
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
export interface SnapGpu extends FrameGpu {
  // 获取一只眼睛当前的图像；SteamVR 当前无法提供时为 null
  openEye(eye: Eye): EyeImage | null;
  // EyeImage.begin 开始的读回完成没有：完成了是读回的像素，还没完成是 null(不等待)
  poll(token: unknown): Bitmap | null;
  // 判断该错误是否表示显卡设备丢失(该设备上的调用均不会再成功)
  lost(error: unknown): boolean;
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

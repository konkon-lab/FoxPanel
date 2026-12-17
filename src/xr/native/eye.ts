// 眼睛的图像：SteamVR 合成好的单眼画面(镜像纹理)，和它对应的视锥、眼睛相对头显的位置。

import type { Mat34 } from '../../shared/xr-mat.ts';
import type { Tables } from './protos.ts';
import { COMPOSITOR_OK, matrixOf, type Eye } from './structs.ts';

// 一只眼睛的视锥：眼睛坐标系里离眼 1 米处视锥四条边的坐标(正切)，即 GetProjectionRaw 返回的四个值
export interface EyeFrustum {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

// 无法获取眼睛图像；code 是 SteamVR 给的错误码(EVRCompositorError)，0 = 未返回图像且未给出原因
export class MirrorError extends Error {
  readonly code: number;

  constructor(code: number) {
    super(`取眼睛图像失败 ${code}`);
    this.code = code;
  }
}

export interface Eyes {
  // 一只眼睛的视锥
  frustum(eye: Eye): EyeFrustum;
  // 眼睛相对头显的变换；SteamVR 给的不是刚体变换时抛出
  eyeToHead(eye: Eye): Mat34;
  // 一只眼睛的图像：device 是 D3D11 设备的指针，返回这个设备上的着色器资源视图(ID3D11ShaderResourceView 的指针)，
  // 使用后交由 releaseMirror 释放；获取失败时抛出 MirrorError
  mirror(eye: Eye, device: unknown): unknown;
  // 释放 mirror 返回的视图
  releaseMirror(view: unknown): void;
}

export class EyeSource implements Eyes {
  private readonly projection: (eye: number, left: number[], right: number[], top: number[], bottom: number[]) => void;
  private readonly head: (eye: number) => unknown;
  private readonly take: (eye: number, device: unknown, view: unknown[]) => number;
  private readonly give: (view: unknown) => void;

  // 从函数表里取出用到的函数
  constructor(tables: Pick<Tables, 'system' | 'compositor'>) {
    this.projection = tables.system.fn('GetProjectionRaw');
    this.head = tables.system.fn('GetEyeToHeadTransform');
    this.take = tables.compositor.fn('GetMirrorTextureD3D11');
    this.give = tables.compositor.fn('ReleaseMirrorTextureD3D11');
  }

  frustum(eye: Eye): EyeFrustum {
    const left = [0];
    const right = [0];
    const top = [0];
    const bottom = [0];
    this.projection(eye, left, right, top, bottom);
    return { left: left[0] ?? 0, right: right[0] ?? 0, top: top[0] ?? 0, bottom: bottom[0] ?? 0 };
  }

  eyeToHead(eye: Eye): Mat34 {
    const mat = matrixOf(this.head(eye));
    if (!mat) throw new Error(`眼睛 ${eye} 相对头显的变换不是刚体变换`);
    return mat;
  }

  mirror(eye: Eye, device: unknown): unknown {
    const view: unknown[] = [null];
    const code = this.take(eye, device, view);
    if (code !== COMPOSITOR_OK || !view[0]) throw new MirrorError(code);
    return view[0];
  }

  releaseMirror(view: unknown): void {
    this.give(view);
  }
}

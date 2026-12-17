// 三种空间的换算：站立空间(SteamVR 的，随游戏世界移动)、原始空间(驱动的)、锚定空间(原始空间乘基准，固定在真实房间里)。
// 基准 = 定下它那一刻原始空间到站立空间的变换，所以锚定空间在那一刻和站立空间重合；之后别的程序挪动游玩空间改的是原始空间到站立空间的变换，
// 原始空间里的姿态不变，锚定空间也就不动。基准在头显姿态有效的那一帧定下，头显的追踪空间编号换了(原始空间换了一个)时重新定。
// 放在锚定空间里的悬浮窗口和射线乘基准的逆、按原始空间交给 SteamVR；基准还没定时锚定空间就是站立空间。
// 基准跨连接记在本模块里：重新连接时追踪空间没变就沿用，免得位置跳变；SteamVR 退出、没在运行时清掉。

import type { XrSpace } from '@konkon-lab/foxpanel-sdk';
import type { Origin, Pose, Vr } from './backend.ts';
import { applyDir, applyPoint, distance, invert, mul, position, sub, type Mat34, type Vec3 } from '../shared/xr-mat.ts';
import { HMD_DEVICE } from './native/structs.ts';

// 基准和它所在的追踪空间(编号，0 = 不知道)
export interface SpaceMemory {
  id: bigint;
  base: Mat34 | null;
}

const KEPT: SpaceMemory = { id: 0n, base: null };

// 清掉为下一次连接留着的基准
export function forgetSpace(kept: SpaceMemory = KEPT): void {
  kept.id = 0n;
  kept.base = null;
}

// to·from⁻¹ 只留绕竖直轴的转动和平移：两个姿态之间保持水平的变换
export function levelBetween(to: Mat34, from: Mat34): Mat34 {
  const m = mul(to, invert(from));
  const yaw = Math.atan2(m[2] - m[8], m[0] + m[10]);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const turn: Mat34 = [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0];
  const p = sub(position(to), applyDir(turn, position(from)));
  return [c, 0, s, p[0], 0, 1, 0, p[1], -s, 0, c, p[2]];
}

// 一帧取到的姿态：按设备序号读
export interface FramePoses {
  standing: (index: number) => Pose;
  raw: (index: number) => Pose;
  anchored: (index: number) => Pose;
}

export class Spaces {
  private readonly kept: SpaceMemory;
  private readonly log: (text: string) => void;
  private base: Mat34 | null = null;      // 原始空间 → 锚定空间
  private toRaw: Mat34 | null = null;     // 锚定空间 → 原始空间
  private universe = 0n;
  private seen = 0n;                     // 这次连接里最近看到的非 0 追踪空间编号
  revision = 0;                          // 基准每变一次加 1：放在锚定空间里的悬浮窗口据此重新放
  switched = false;                      // 这一帧追踪空间换成了另一个(这次连接里第一次看到的编号只记下，不算)

  constructor(log: (text: string) => void, kept: SpaceMemory = KEPT) {
    this.log = log;
    this.kept = kept;
  }

  // 取这一帧两种空间的姿态，按需定基准
  update(vr: Vr): FramePoses {
    const standing = vr.poses('standing');
    const raw = vr.poses('raw');
    const head = standing(HMD_DEVICE);
    const rawHead = raw(HMD_DEVICE);
    const id = vr.universeId();
    this.switched = id !== 0n && this.seen !== 0n && id !== this.seen;
    if (id !== 0n) this.seen = id;
    if (!this.base) {
      if (head.valid && rawHead.valid) this.rebase(vr, head.mat, rawHead.mat, id, true);
    } else if (id !== 0n && id !== this.universe) {
      if (this.universe === 0n) this.kept.id = this.universe = id;
      else if (head.valid && rawHead.valid) this.rebase(vr, head.mat, rawHead.mat, id, false);
    }
    const { base } = this;
    const anchored = base ? (index: number): Pose => {
      const p = raw(index);
      return { valid: p.valid, mat: mul(base, p.mat) };
    } : standing;
    return { standing, raw, anchored };
  }

  // 定基准：first(这次连接第一次定)并且上次连接在同一追踪空间里定过时沿用；否则取 SteamVR 给的原始空间到站立空间的变换；
  // 再不行用头显在两种空间里的姿态算
  private rebase(vr: Vr, standing: Mat34, raw: Mat34, id: bigint, first: boolean): void {
    const reuse = first && id !== 0n && id === this.kept.id ? this.kept.base : null;
    const given = reuse ? null : vr.rawToStanding();
    const base = reuse ?? given ?? levelBetween(standing, raw);
    this.base = base;
    this.toRaw = invert(base);
    this.universe = id;
    this.kept.id = id;
    this.kept.base = base;
    this.revision++;
    const shift = distance(position(mul(base, raw)), position(standing));
    this.log(`anchored space from ${reuse ? 'last connection' : given ? 'chaperone' : 'head pose'}, universe ${id}, shifted ${shift.toFixed(2)} m`);
  }

  // SteamVR 正在退出：基准不留给下一次连接
  quit(): void {
    forgetSpace(this.kept);
  }

  // 空间 space 里的位置 mat 交给 SteamVR 时用的空间和矩阵
  native(space: XrSpace, mat: Mat34): { origin: Origin; mat: Mat34 } {
    if (space === 'raw') return { origin: 'raw', mat };
    if (space === 'anchored' && this.toRaw) return { origin: 'raw', mat: mul(this.toRaw, mat) };
    return { origin: 'standing', mat };
  }

  // 空间 space 里的射线交给 SteamVR 时用的空间、起点和方向
  ray(space: XrSpace, source: Vec3, dir: Vec3): { origin: Origin; source: Vec3; dir: Vec3 } {
    if (space === 'raw') return { origin: 'raw', source, dir };
    if (space === 'anchored' && this.toRaw) return { origin: 'raw', source: applyPoint(this.toRaw, source), dir: applyDir(this.toRaw, dir) };
    return { origin: 'standing', source, dir };
  }

  // 定没定基准
  get anchored(): boolean {
    return this.base !== null;
  }
}

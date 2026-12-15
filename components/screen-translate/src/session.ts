// 和 SteamVR 的一次连接：探测、连接、每帧循环、断开。
// 每帧：取事件和姿态 → 通知外部模块。
// 任一环节出错或 SteamVR 退出时断开，随后按探测间隔重连。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import { mul, type Mat34 } from '../../_shared/openvr/mat.ts';
import { EVENT_QUIT, HMD_DEVICE, type Eye } from '../../_shared/openvr/structs.ts';
import { errorText } from '../../_shared/util.ts';
import type { SnapBackend, SnapGpu, SnapLink, SnapVr } from './api.ts';
import type { EyeView } from './frame.ts';

export const PROBE_MS = 5000;        // 未连接时探测 SteamVR 的间隔；断开后按同一间隔重连
const TICK_HZ_MIN = 30;              // 每帧循环的频率范围(Hz)，头显刷新率夹在这个范围里
const TICK_HZ_MAX = 144;

export interface SessionDeps {
  log(text: string, level?: LogLevel): void;
  appKey: string;                  // SteamVR 中的应用键(与应用清单和各绑定文件中一致)
  appManifest: string;             // SteamVR 应用清单的路径
  actionManifest: string;          // 动作清单(actions.json)的路径
  changed(): void;                 // 连接状态变了
  attach(link: SnapLink): void;    // 已连接：本次连接的 SteamVR 和显卡设备
  detach(): void;                  // 即将断开：释放本次连接中创建的资源
  tick(): void;                    // 每帧一次
}

export class Session {
  private readonly deps: SessionDeps;
  private readonly backend: SnapBackend;
  private vr: SnapVr | null = null;
  private gpu: SnapGpu | null = null;
  private attached = false;            // attach 调过、detach 还没调
  private loop: NodeJS.Timeout | undefined;
  private probeTimer: NodeJS.Timeout | undefined;
  private head: Mat34 | null = null;   // 这一帧头显的姿态；无效时为 null
  private failure = '';                // 最近一次连接失败的错误文字，同一个错误只记一次日志

  // backend：探测和建连接的方式(原生的是 native.ts 的 NATIVE)
  constructor(deps: SessionDeps, backend: SnapBackend) {
    this.deps = deps;
    this.backend = backend;
  }

  get connected(): boolean {
    return this.vr !== null;
  }

  // 开始探测和连接；已经开始了时不做
  start(): void {
    if (this.probeTimer) return;
    this.probe();
    this.probeTimer = setInterval(() => this.probe(), PROBE_MS);
  }

  stop(): void {
    clearInterval(this.probeTimer);
    this.probeTimer = undefined;
    this.disconnect();
  }

  // 单眼本帧的姿态和视锥，附带其图像的宽高；未连接或头显姿态无效时为 null
  view(eye: Eye, width: number, height: number): EyeView | null {
    const { vr, head } = this;
    return vr && head ? { head, pose: mul(head, vr.eyeToHead(eye)), frustum: vr.frustum(eye), width, height } : null;
  }

  // 未连接时检查 SteamVR 是否运行，运行则连接；连接失败时释放已创建的部分资源
  private probe(): void {
    if (this.vr) return;
    try {
      if (!this.backend.running()) {
        this.failure = '';
        return;
      }
      this.connect();
      this.failure = '';
    } catch (e) {
      this.release();
      const text = errorText(e);
      if (text !== this.failure) this.deps.log(`vr: ${text}`, 'error');
      this.failure = text;
    }
  }

  private connect(): void {
    const { log, appKey, appManifest, actionManifest } = this.deps;
    const link = this.backend.connect({ appManifest, appKey, actionManifest, log });
    const { vr } = link;
    this.vr = vr;
    this.gpu = link.gpu;
    const hz = Math.min(TICK_HZ_MAX, Math.max(TICK_HZ_MIN, vr.refreshRate()));
    this.attached = true;
    this.deps.attach(link);
    this.head = null;
    this.loop = setInterval(() => this.tick(), Math.floor(1000 / hz));
    log('steamvr connected');
    this.deps.changed();
  }

  // 释放本次连接的全部资源；原本未连接时返回 false
  private release(): boolean {
    clearInterval(this.loop);
    const { vr, gpu } = this;
    this.vr = null;
    this.gpu = null;
    if (!vr) return false;
    this.head = null;
    if (this.attached) {
      this.attached = false;
      try {
        this.deps.detach();
      } catch (e) {
        this.deps.log(`vr: ${errorText(e)}`, 'error');
      }
    }
    try { gpu?.dispose(); } catch { /* 设备已丢失 */ }
    try { vr.shutdown(); } catch { /* SteamVR 已经退出 */ }
    return true;
  }

  private disconnect(): void {
    if (!this.release()) return;
    this.deps.log('steamvr disconnected');
    this.deps.changed();
  }

  // ---------- 每个显示帧 ----------

  private tick(): void {
    const { vr } = this;
    if (!vr) return;
    try {
      if (vr.events().includes(EVENT_QUIT)) return this.disconnect();
      const head = vr.poses()(HMD_DEVICE);
      this.head = head.valid ? head.mat : null;
      this.deps.tick();
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
      this.disconnect();
    }
  }
}

// 不碰原生库的 Vr 和 Gpu：公共部分在 _shared/openvr/fake.ts，这里加手柄模型里的指尖、二维动作、求交和应用登记；
// 指尖、模型名、二维动作的值、求交结果由外部设定。

import { GpuLost } from '../../_shared/d3d/com.ts';
import type { Handle } from '../../_shared/openvr/api.ts';
import { FakeFrameGpu, FakeOverlayVr, type Call, type FakeOverlay } from '../../_shared/openvr/fake.ts';
import { mul, type Mat34 } from '../../_shared/openvr/mat.ts';
import type { Axis, Gpu, Hit, Tip, Vr } from './api.ts';

export const FAKE_MODEL = 'fake_controller';   // 没设过模型名的设备的模型名

export class FakeVr extends FakeOverlayVr<Vr> implements Vr {
  luid = 0n;                // outputLuid 的返回值
  manifestError = 0;        // setManifest 的返回值
  menu = false;             // dashboard 的返回值：SteamVR 的系统菜单是否打开
  // intersect 的结果：悬浮窗口、射线的起点和方向 → 落点
  hit: (overlay: FakeOverlay, source: readonly number[], dir: readonly number[]) => Hit | null = () => null;

  private readonly tips = new Map<number, Mat34>();       // 设备序号 → 指尖相对手柄的变换
  private readonly models = new Map<number, string>();    // 设备序号 → 模型名；没设过的是 FAKE_MODEL
  private readonly tilts = new Map<string, Axis>();       // 「动作名 输入源名」→ 二维动作的值

  // ---------- 外部设定的输入 ----------

  // 设备的指尖相对手柄的变换；null = 取不到
  setTip(device: number, mat: Mat34 | null): void {
    if (mat) this.tips.set(device, mat);
    else this.tips.delete(device);
  }

  // 设备的模型名；空串 = 读不到
  setModel(device: number, name: string): void {
    this.models.set(device, name);
  }

  // 二维动作 action 在输入源 source 上的值(都写路径)；仅在其动作集激活期间可读取
  tilt(action: string, source: string, value: Axis): void {
    this.tilts.set(`${action} ${source}`, value);
  }

  // 悬浮窗口当前在面板空间中的姿态：附着于设备的按该设备当前姿态计算，设备姿态无效时为 null
  where(o: FakeOverlay): Mat34 | null {
    if (o.device === null) return o.pose;
    const mat = this.stale.has(o.device) ? undefined : this.devices.get(o.device);
    return mat ? mul(mat, o.pose) : null;
  }

  // ---------- Vr ----------

  outputLuid(): bigint {
    this.note('outputLuid');
    return this.luid;
  }

  setBounds(h: Handle, left: number, top: number, right: number, bottom: number): void {
    this.note('setBounds', h, left, top, right, bottom);
    this.change(h, { bounds: [left, top, right, bottom] });
  }

  intersect(h: Handle, source: readonly number[], dir: readonly number[]): Hit | null {
    this.note('intersect', h, source, dir);
    const o = this.live.get(h);
    return o ? this.hit(o, source, dir) : null;
  }

  setManifest(file: string): number {
    this.note('setManifest', file);
    return this.manifestError;
  }

  vector(action: Handle, device: Handle): Axis {
    this.note('vector', action, device);
    const key = this.keyOf(action, device);
    return (key.startsWith(`${this.active}/`) ? this.tilts.get(key) : undefined) ?? { x: 0, y: 0 };
  }

  pulse(action: Handle, device: Handle, seconds: number, strength: number): void {
    this.note('pulse', action, device, seconds, strength);
  }

  dashboard(): boolean {
    this.note('dashboard');
    return this.menu;
  }

  openBindings(key: string, set: Handle): number {
    this.note('openBindings', key, set);
    return 0;
  }

  tip(index: number, source: Handle): Tip {
    this.note('tip', index, source);
    const model = this.models.get(index) ?? FAKE_MODEL;
    return { model, mat: model ? this.tips.get(index) ?? null : null };
  }

  register(manifest: string, key: string): void {
    this.note('register', manifest, key);
  }
}

export class FakeGpu extends FakeFrameGpu<Gpu> implements Gpu {
  readonly luid: bigint;   // 建在哪块显卡上
  lost = false;            // 为真时表示设备丢失：创建对象、复制、查询进度均抛出 GpuLost

  constructor(luid = 0n, calls: Call[] = []) {
    super(calls);
    this.luid = luid;
  }

  protected override missing(): Error | null {
    return this.lost ? new GpuLost('显卡设备已丢失') : null;
  }
}

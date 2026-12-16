// 和 SteamVR 的一次连接：探测、连接、释放，动作句柄，两只手(指尖和指针圆点)，每帧循环。
// 每帧：取事件和姿态 → 面板表按布局核对 → 双手对每块显示中的面板求交 → 更新动作集(需屏蔽游戏按键时使用最高优先级) →
// 读按键 → 交互算出指令 → 执行指令 → 逐块提交纹理 → 发布状态。取事件、取姿态、更新动作集、读按键出错，以及显卡设备丢失或 SteamVR 退出时才断开。
// 头显和两只手柄这一帧的姿态也交给面板表：附着在它们上面的面板按这个算位置。附着在一只手上的面板不和这只手的射线求交。
// 手柄输入期间激活单独的动作集并始终使用最高优先级：手柄按键不传给游戏，射线、抓取、总开关键、快捷位键均停用(见 pad.ts)；
// 按键和右摇杆交给手柄输入面板的页面，面板切分为若干块并跟随头显和双手显示(见 pad-view.ts)。没有手柄输入面板或其因出错停用时长按左摇杆无效。

import type { ControllerKind, DisplayOptions, LogLevel, PanelInfo } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { D3D } from '../../_shared/d3d/device.ts';
import type { Handle, Pose } from '../../_shared/openvr/base.ts';
import { distance, mul, type Mat34, type Vec3 } from '../../_shared/openvr/mat.ts';
import { EVENT_QUIT, HMD_DEVICE, MAX_DEVICES, PRIORITY_BLOCK, ROLE_LEFT, ROLE_RIGHT } from '../../_shared/openvr/structs.ts';
import { errorText } from '../../_shared/util.ts';
import type { Gpu, Vr, VrBackend } from './api.ts';
import type { Board } from './control.ts';
import { ray, rayQuad, uvToPixel, type QuadHit } from './geometry.ts';
import { blockPriority, IDLE, letGo, pickHit, reaches, step, type Command, type Frame, type HandAim, type HandIndex, type HandInput, type State } from './interact.ts';
import { OpenVR, steamVrRunning } from './openvr.ts';
import { controllerKind, PAD_OFF, padNote, padProgress, padStep, SIDES, type PadButtons, type PadFrame, type PadKey, type PadState } from './pad.ts';
import type { PadView } from './pad-view.ts';
import { needTip, nextDotShown, tipNote } from './pointer.ts';
import type { Mounts, Stage, StageShape } from './stage.ts';
import { APP_KEY } from './surface.ts';

const PROBE_MS = 5000;               // 未连接时检测 SteamVR 的间隔；断开后以相同间隔重连
const TICK_HZ_MIN = 30;              // 每帧循环的频率范围(Hz)，头显刷新率夹在这个范围里
const TICK_HZ_MAX = 144;
const DOT_METERS = 0.006;            // 指针圆点的直径(米)
const DOT_SORT = 10;                 // 圆点画在面板上面(面板的排序是 0)
const HIT_CHECK_PIXELS = 2;          // 核对求交：两种算法的落点差这么多像素以上记一行日志
const HIT_CHECK_LOG_MS = 1000;       // 核对求交的日志最多隔这么久(毫秒)记一行
const PAD_PULSE_SECONDS = 0.08;      // 手柄输入进入、退出时手柄振动的时长(秒)
const PAD_PULSE_STRENGTH = 0.6;      // 振动的强度(0–1)

// 求交的两条退路(显示方的设置)
export interface HitSettings {
  check: boolean;    // 每帧额外调用一次 SteamVR 的求交，与此处计算结果偏差较大时记录日志
  native: boolean;   // 整体改用 SteamVR 的求交
}

export interface SessionDeps {
  log(text: string, level?: LogLevel): void;
  stage: Stage;
  board: Board;
  hit: HitSettings;
  follow: boolean;                 // 面板空间跟着游玩空间(见 api.ts 的 ConnectOptions)
  changed(): void;                 // 连接状态变了
  actionManifest: string;          // 动作清单(actions.json)的路径
  appManifest: string;             // SteamVR 应用清单的路径
  pointer: Bitmap | null;          // 指针圆点的图像；null = 没有，圆点不贴图
  pad: PadView;                    // 手柄输入面板的显示
  padPanel(): PanelInfo | null;    // 手柄输入面板；不存在时无法使用手柄输入
}

interface Hand {
  name: 'left' | 'right';
  role: number;
  source: Handle;
  device: number;
  tip: Mat34 | null;                 // 手柄坐标系里的指尖
  tipAt: number;                     // 最近一次取指尖的时间(ms)
  tipNoted: string;                  // 最近一次记录的指尖获取结果日志；内容相同时不重复记录
  model: string;                     // 最近一次获取的手柄模型名；尚未获取时为空串
  dot: Handle;
  dotShown: boolean;                 // 圆点正显示着
}

// 一只手这一帧在哪：tip 是指尖在面板空间里的姿态(取不到时为 null)，mount 是手柄的设备序号和姿态(没有设备、姿态无效时为 null)
interface Located {
  tip: Mat34 | null;
  mount: Mounts['left'];
}

interface Actions { set: Handle; toggle: Handle; click: Handle; grab: Handle; quick1: Handle; quick2: Handle }

// 手柄输入的动作：enter 属于主动作集，其余属于手柄输入的动作集 set
interface PadActions { set: Handle; enter: Handle; keys: Readonly<Record<PadKey, Handle>>; tilt: Handle; haptic: Handle }

// 无指向、无按键的手
const RESTING: HandInput = { tip: null, hits: [], click: { down: false, changed: false }, grab: { down: false, changed: false } };
const NO_KEYS: Readonly<Record<PadKey, boolean>> = { trigger: false, grip: false, high: false, low: false, stick: false };

// 原生的连接方式：openvr_api.dll 和 D3D11
const NATIVE: VrBackend = {
  running: () => steamVrRunning(),
  connect: options => OpenVR.connect(options),
  gpu: luid => new D3D(luid),
};

// SteamVR 的求交结果(命中区域是边长等于宽度的正方形，不分正反面)换成和这里算的同一种；落在面板的矩形外时为 null
function nativeHit(vr: Vr, shape: StageShape, source: Vec3, dir: Vec3): QuadHit | null {
  const hit = vr.intersect(shape.handle, source, dir);
  const px = hit ? uvToPixel(hit.u, hit.v, shape.width, shape.height) : null;
  return hit && px ? { x: px.x, y: px.y, inside: true, front: true, point: hit.point, distance: distance(source, hit.point) } : null;
}

export class Session {
  private readonly deps: SessionDeps;
  private readonly backend: VrBackend;
  private vr: Vr | null = null;
  headset = '';                      // 已连接头显的型号，空 = 未连接或未知
  private gpu: Gpu | null = null;
  private actions: Actions | null = null;
  private padActions: PadActions | null = null;   // 本次连接中首次有手柄输入面板时获取，此前为 null
  private pad: PadState = PAD_OFF;
  private hands: Hand[] = [];
  private loop: NodeJS.Timeout | undefined;
  private probeTimer: NodeJS.Timeout | undefined;
  private last = 0;                  // 上一帧的时间(ms)
  private state: State = IDLE;       // 交互的状态
  private failure = '';              // 最近一次连接失败的错误文字，同一个错误只记一次日志
  private checkedAt = -Infinity;     // 最近一次记核对求交的日志的时间(ms)

  // backend：探测和建立连接的方式，未指定时使用原生实现
  constructor(deps: SessionDeps, backend: VrBackend = NATIVE) {
    this.deps = deps;
    this.backend = backend;
  }

  get connected(): boolean {
    return this.vr !== null;
  }

  // 已连接手柄的种类：取两只手中首个已获取模型名的手柄；未连接或尚未获取时为 null
  get controller(): ControllerKind | null {
    const model = this.hands.find(h => h.model)?.model;
    return this.vr && model ? controllerKind(model) : null;
  }

  // 在桌面上打开 SteamVR 的手柄按键绑定界面(初始显示手柄输入的动作集)；未连接时不执行
  openBindings(): void {
    const { vr } = this;
    if (!vr) return;
    try {
      const err = vr.openBindings(APP_KEY, this.padActions?.set ?? vr.handle('set', '/actions/pad'));
      if (err !== 0) this.deps.log(`binding ui failed: ${err}`, 'warn');
    } catch (e) {
      this.deps.log(`binding ui failed: ${errorText(e)}`, 'warn');
    }
  }

  // 开始探测和连接；已开始时忽略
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

  // 未连接时检测 SteamVR 是否运行，运行中则连接；连接失败时释放已分配的资源
  private probe(): void {
    if (this.vr) return;
    this.deps.stage.expire();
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
    const vr = this.backend.connect({ follow: this.deps.follow, log: this.deps.log });
    this.vr = vr;
    this.headset = vr.headset?.() ?? '';
    this.gpu = this.backend.gpu(vr.outputLuid());
    try { vr.register(this.deps.appManifest, APP_KEY); } catch (e) { this.deps.log(`cannot register steamvr app: ${errorText(e)}`, 'warn'); }
    const err = vr.setManifest(this.deps.actionManifest);
    if (err !== 0) this.deps.log(`action manifest failed: ${err}`, 'error');
    this.actions = {
      set: vr.handle('set', '/actions/main'),
      toggle: vr.handle('action', '/actions/main/in/OverlayToggle'),
      click: vr.handle('action', '/actions/main/in/OverlayInteract'),
      grab: vr.handle('action', '/actions/main/in/OverlayGrab'),
      quick1: vr.handle('action', '/actions/main/in/PanelQuick1'),
      quick2: vr.handle('action', '/actions/main/in/PanelQuick2'),
    };
    this.hands = [this.hand(vr, ROLE_LEFT, 'left'), this.hand(vr, ROLE_RIGHT, 'right')];
    const hz = Math.min(TICK_HZ_MAX, Math.max(TICK_HZ_MIN, vr.refreshRate()));
    this.deps.stage.attach(vr, this.gpu);
    this.deps.pad.attach(vr, this.gpu);
    this.state = IDLE;
    this.last = performance.now();
    this.loop = setInterval(() => this.tick(), Math.floor(1000 / hz));
    this.deps.log('steamvr connected');
    this.deps.changed();
  }

  // 手柄输入的动作集和各动作的句柄
  private padHandles(vr: Vr): PadActions {
    return {
      set: vr.handle('set', '/actions/pad'),
      enter: vr.handle('action', '/actions/main/in/PadEnter'),
      keys: {
        trigger: vr.handle('action', '/actions/pad/in/Trigger'),
        grip: vr.handle('action', '/actions/pad/in/Grip'),
        high: vr.handle('action', '/actions/pad/in/ButtonHigh'),
        low: vr.handle('action', '/actions/pad/in/ButtonLow'),
        stick: vr.handle('action', '/actions/pad/in/StickPress'),
      },
      tilt: vr.handle('action', '/actions/pad/in/Stick'),
      haptic: vr.handle('action', '/actions/pad/out/Haptic'),
    };
  }

  // 一只手：输入源句柄和它的指针圆点(贴着圆点图像的悬浮窗口；图像的像素直接交给 SteamVR)
  private hand(vr: Vr, role: number, name: 'left' | 'right'): Hand {
    const dot = vr.overlay(`${APP_KEY}:pointer.${name}`, `FoxPanel pointer ${name}`);
    vr.setWidth(dot, DOT_METERS);
    vr.setSortOrder(dot, DOT_SORT);
    const { pointer } = this.deps;
    const err = pointer ? vr.setPixels(dot, pointer.rgba, pointer.width, pointer.height) : 0;
    if (err !== 0) this.deps.log(`pointer texture failed: ${err}`, 'warn');
    const source = vr.handle('source', `/user/hand/${name}`);
    return { name, role, source, device: -1, tip: null, tipAt: 0, tipNoted: '', model: '', dot, dotShown: false };
  }

  // 释放本次连接的全部资源(面板页面保留并停止绘制：为按下的扳机补发抬起，为指向的面板发送移出)；未连接时返回 false
  private release(): boolean {
    clearInterval(this.loop);
    const vr = this.vr;
    this.vr = null;
    this.headset = '';
    if (!vr) return false;
    for (const command of letGo(this.state)) {
      if (command.kind === 'input') this.deps.stage.execute(command);
    }
    try { vr.activate(this.actions?.set ?? 0, 0); } catch { /* 已断开 */ }
    for (const h of this.hands) try { vr.destroy(h.dot); } catch { /* 已断开 */ }
    this.deps.stage.detach();
    this.deps.pad.detach();
    this.gpu?.dispose();
    this.gpu = null;
    this.hands = [];
    this.actions = null;
    this.padActions = null;
    this.pad = PAD_OFF;
    this.state = IDLE;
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
    const { vr, actions } = this;
    const [left, right] = this.hands;
    if (!vr || !actions || !left || !right) return;
    const { board, stage } = this.deps;
    const now = performance.now();
    const dt = (now - this.last) / 1000;
    this.last = now;
    try {
      if (vr.events().includes(EVENT_QUIT)) return this.disconnect();
      const pose = vr.poses();
      const head = pose(HMD_DEVICE);
      const hands = [this.locate(vr, left, pose, now), this.locate(vr, right, pose, now)] as const;
      const mounts: Mounts = { head: head.valid ? { device: HMD_DEVICE, pose: head.mat } : null, left: hands[0].mount, right: hands[1].mount };
      const shapes = stage.reconcile(head.mat, mounts);
      const { options } = board.settings;
      const panel = this.deps.padPanel();
      if (panel) this.padActions ??= this.padHandles(vr);
      const { padActions } = this;
      let frame: Frame;
      if (padActions && this.pad.on) {
        vr.activate(padActions.set, PRIORITY_BLOCK);
        frame = { panels: shapes, hands: [RESTING, RESTING], options, toggle: false, quick1: false, quick2: false };
      } else {
        const aims = [this.aim(vr, 0, hands[0].tip, shapes, now), this.aim(vr, 1, hands[1].tip, shapes, now)] as const;
        vr.activate(actions.set, options.blockInput && blockPriority(this.state, aims) ? PRIORITY_BLOCK : 0);
        frame = this.read(vr, actions, shapes, [left, right], aims, options);
      }
      const { state, commands } = step(this.state, frame, dt);
      this.state = state;
      for (const command of commands) this.run(vr, command);
      if (padActions) this.stepPad(vr, padActions, { left: left.source, right: right.source }, panel !== null && !this.deps.pad.stopped, hands[0].mount !== null && hands[1].mount !== null, dt);
      this.deps.pad.frame(panel, this.pad.on, padProgress(this.pad), mounts);
      stage.submit();
      this.deps.pad.submit();
      board.flush();
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
      this.disconnect();
    }
  }

  // 手柄输入的一帧：读取当前状态所需的按键并计算发生的事件；进入、退出时记录日志，两只手柄各振动一次；
  // 按键(左摇杆用于退出，不在其列)和右摇杆交给手柄输入面板的页面。
  // available 表示有手柄输入面板且未因出错停用(否则不读取进入键)，present 表示两只手柄均可用
  private stepPad(vr: Vr, a: PadActions, sources: Readonly<Record<'left' | 'right', Handle>>, available: boolean, present: boolean, dt: number): void {
    const { on } = this.pad;
    const keysOf = (source: Handle): PadButtons['left'] => {
      const down = (key: PadKey): boolean => vr.button(a.keys[key], source).down;
      return { trigger: down('trigger'), grip: down('grip'), high: down('high'), low: down('low'), stick: down('stick') };
    };
    const enter = !on && available && vr.button(a.enter, sources.left).down;
    const frame: PadFrame = {
      usable: available && present && !((on || enter) && vr.dashboard()),
      enter,
      buttons: on ? { left: keysOf(sources.left), right: keysOf(sources.right) } : { left: NO_KEYS, right: NO_KEYS },
      tilt: on ? vr.vector(a.tilt, sources.right) : { x: 0, y: 0 },
    };
    const { state, events } = padStep(this.pad, frame, dt);
    this.pad = state;
    for (const e of events) {
      const note = padNote(e);
      if (note) this.deps.log(note);
      if (e.kind === 'key') {
        if (e.hand !== 'left' || e.key !== 'stick') this.deps.pad.send({ kind: 'key', hand: e.hand, key: e.key, down: e.down });
        continue;
      }
      if (e.kind === 'tilt') {
        this.deps.pad.send({ kind: 'tilt', slot: e.slot });
        continue;
      }
      // 振动动作属于手柄输入的动作集，进入时需激活该动作集
      if (e.kind === 'enter') vr.activate(a.set, PRIORITY_BLOCK);
      for (const side of SIDES) vr.pulse(a.haptic, sources[side], PAD_PULSE_SECONDS, PAD_PULSE_STRENGTH);
    }
  }

  // 一只手这一帧在面板空间里的姿态：手柄的和指尖的；无设备或姿态无效时均为 null，无法获取指尖时指尖为 null
  private locate(vr: Vr, h: Hand, pose: (i: number) => Pose, now: number): Located {
    const device = vr.roleIndex(h.role);
    const valid = device >= 1 && device < MAX_DEVICES;
    if (needTip(h.device, device, valid, h.tip !== null, now, h.tipAt)) {
      h.device = device;
      h.tip = valid ? this.findTip(vr, h, device) : null;
      h.tipAt = now;
    }
    const p = valid ? pose(device) : null;
    const mount = p?.valid ? { device, pose: p.mat } : null;
    return { tip: mount && h.tip ? mul(mount.pose, h.tip) : null, mount };
  }

  // 获取一只手的指尖，并将结果记录为一行日志(模型名；获取失败时为错误)，与该手上次记录相同时不再记录
  private findTip(vr: Vr, h: Hand, device: number): Mat34 | null {
    const tip = vr.tip(device, h.source);
    const { text, level } = tipNote(h.name, tip);
    if (text !== h.tipNoted) this.deps.log(text, level);
    h.tipNoted = text;
    if (tip.model) h.model = tip.model;
    return tip.mat;
  }

  // 一只手的指尖的射线对每块显示着的面板求交；附着在这只手上的面板不算。
  // 附着在头显或手上的面板一律以此处计算的姿态求交，不调用 SteamVR 的求交
  private aim(vr: Vr, hand: HandIndex, tip: Mat34 | null, shapes: readonly StageShape[], now: number): HandAim {
    if (!tip) return { tip, hits: shapes.map(() => null) };
    const { source, dir } = ray(tip);
    const { check, native } = this.deps.hit;
    const hits = shapes.map(s => {
      if (!reaches(hand, s)) return null;
      return native && s.anchor === 'world' ? nativeHit(vr, s, source, dir) : rayQuad(source, dir, s.pose, s.span, s.width, s.height);
    });
    const aim: HandAim = { tip, hits };
    if (check && !native) this.check(vr, shapes, aim, source, dir, now);
    return aim;
  }

  // 核对求交：对该手所指向的面板(固定于空间的)额外调用一次 SteamVR 的求交，落点偏差达到 HIT_CHECK_PIXELS 时记录日志
  private check(vr: Vr, shapes: readonly StageShape[], aim: HandAim, source: Vec3, dir: Vec3, now: number): void {
    const index = pickHit(aim);
    const shape = shapes[index];
    const mine = aim.hits[index];
    if (!shape || !mine || shape.anchor !== 'world' || now - this.checkedAt < HIT_CHECK_LOG_MS) return;
    const theirs = nativeHit(vr, shape, source, dir);
    if (theirs && Math.abs(theirs.x - mine.x) < HIT_CHECK_PIXELS && Math.abs(theirs.y - mine.y) < HIT_CHECK_PIXELS) return;
    this.checkedAt = now;
    this.deps.log(`hit check ${shape.id}: js ${mine.x},${mine.y} native ${theirs ? `${theirs.x},${theirs.y}` : 'none'}`, 'warn');
  }

  // 读取双手按键，组合为本帧的输入
  private read(vr: Vr, a: Actions, shapes: readonly StageShape[], hands: readonly [Hand, Hand], aims: readonly [HandAim, HandAim], options: DisplayOptions): Frame {
    let toggle = false;
    let quick1 = false;
    let quick2 = false;
    const pressed = (action: Handle, source: Handle): boolean => {
      const b = vr.button(action, source);
      return b.changed && b.down;
    };
    const input = (i: HandIndex): HandInput => {
      const { source } = hands[i];
      if (pressed(a.toggle, source)) toggle = true;
      const click = vr.button(a.click, source);
      const grab = vr.button(a.grab, source);
      if (pressed(a.quick1, source)) quick1 = true;
      if (pressed(a.quick2, source)) quick2 = true;
      return { ...aims[i], click, grab };
    };
    const both: [HandInput, HandInput] = [input(0), input(1)];
    return { panels: shapes, hands: both, options, toggle, quick1, quick2 };
  }

  // 执行一条指令：圆点由本类放置，开关面板由布局处理，其余由面板表处理
  private run(vr: Vr, command: Command): void {
    switch (command.kind) {
      case 'dot': {
        const hand = this.hands[command.hand];
        if (!hand) return;
        const { pose } = command;
        if (pose) vr.place(hand.dot, pose);
        hand.dotShown = nextDotShown(hand.dotShown, pose !== null, want => (want ? vr.show(hand.dot) : vr.hide(hand.dot)));
        return;
      }
      case 'toggleAll':
      case 'quick':
        return this.deps.board.run(command);
      default:
        return this.deps.stage.execute(command);
    }
  }
}

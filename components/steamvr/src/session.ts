// 显示方的一次取用：经 ctx.xr 取用 VR 运行时，跟着运行时的每帧快照跑交互。连接、每帧调度、悬浮层的合成和贴图都在运行时。
// 每帧(快照来时)：取姿态和手柄 → 面板表按布局核对 → 双手对每块显示中的面板求交 → 读按键 → 交互算出指令 → 执行指令 →
// 定下次一帧的动作集(需屏蔽游戏按键时挡住游戏) → 悬浮层表和动作集变了才写给运行时 → 发布状态。写的东西最早下一帧生效。
// 快照的 session 是 off(SteamVR 断开、运行时停下)时按断开处理：为页面补发抬起和移出，拿掉悬浮层，页面停画。
// 头显和两只手柄这一帧的姿态也交给面板表：附着在它们上面的面板按这个算位置。附着在一只手上的面板不和这只手的射线求交。
// 手柄输入期间激活单独的动作集并挡住游戏：手柄按键不传给游戏，射线、抓取、总开关键、快捷位键均停用(见 pad.ts)；
// 按键和右摇杆交给手柄输入面板的页面，面板切分为若干块并跟随头显和双手显示(见 pad-view.ts)。没有手柄输入面板或其因出错停用时长按左摇杆无效。

import type { ControllerKind, DisplayOptions, LogLevel, PadKey, PanelInfo, XrActionSet, XrFrame, XrHand, XrHandle, XrService, XrSpace } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { distance, mul, type Mat34, type Vec3 } from '../../_shared/mat.ts';
import { errorText } from '../../_shared/util.ts';
import type { Board } from './control.ts';
import { filteredPose, ray, rayQuad, uvToPixel, type PoseFilter, type QuadHit } from './geometry.ts';
import { blockPriority, IDLE, letGo, pickHit, reaches, step, type Command, type Frame, type HandAim, type HandIndex, type HandInput, type State } from './interact.ts';
import { controllerKind, PAD_OFF, padNote, padProgress, padStep, SIDES, type PadButtons, type PadFrame, type PadState } from './pad.ts';
import type { PadView } from './pad-view.ts';
import { tipNote } from './pointer.ts';
import type { Mounts, Stage, StageShape } from './stage.ts';
import { MAIN_SET, matOf, PAD_SET, Vr } from './xr.ts';

const DOT_METERS = 0.006;            // 指针圆点的直径(米)
const DOT_SORT = 10;                 // 圆点画在面板上面(面板的排序是 0)
const POINTER_IMAGE = 'pointer';     // 圆点图像的名字
const HIT_CHECK_PIXELS = 2;          // 核对求交：两种算法的落点差这么多像素以上记一行日志
const HIT_CHECK_LOG_MS = 1000;       // 核对求交最多隔这么久(毫秒)问一次 SteamVR
const PAD_PULSE_SECONDS = 0.08;      // 手柄输入进入、退出时手柄振动的时长(秒)
const PAD_PULSE_STRENGTH = 0.6;      // 振动的强度(0–1)
export const IDLE_MS = 1000;         // 断开期间隔这么久(毫秒)收一次不用的面板页面，并核对运行时那边是否已经断开
export const REST_MS = 5000;         // 一帧出错后这么久(毫秒)不处理快照

// 动作的完整路径
export const ACTIONS = {
  toggle: `${MAIN_SET}/in/OverlayToggle`, click: `${MAIN_SET}/in/OverlayInteract`, grab: `${MAIN_SET}/in/OverlayGrab`,
  quick1: `${MAIN_SET}/in/PanelQuick1`, quick2: `${MAIN_SET}/in/PanelQuick2`, padEnter: `${MAIN_SET}/in/PadEnter`,
} as const;
export const PAD_KEYS: Readonly<Record<PadKey, string>> = {
  trigger: `${PAD_SET}/in/Trigger`, grip: `${PAD_SET}/in/Grip`, high: `${PAD_SET}/in/ButtonHigh`, low: `${PAD_SET}/in/ButtonLow`, stick: `${PAD_SET}/in/StickPress`,
};
export const PAD_STICK = `${PAD_SET}/in/Stick`;          // 手柄输入的右摇杆
export const PAD_HAPTIC = `${PAD_SET}/out/Haptic`;       // 手柄输入进入、退出时的振动

// 求交的两条退路(显示方的设置)
export interface HitSettings {
  check: boolean;    // 每秒最多一次对指向的面板额外问 SteamVR 的求交，结果晚一两帧回来，与此处计算结果偏差较大时记录日志
  native: boolean;   // 整体改用 SteamVR 的求交
}

export interface SessionDeps {
  xr: XrService;                   // VR 运行时(ctx.xr)
  log(text: string, level?: LogLevel): void;
  stage: Stage;
  board: Board;
  hit: HitSettings;
  // 面板空间跟着游玩空间：别的程序挪动游玩空间(调高视角、拖动、转向)时，面板空间留在真实房间里不动(锚定空间)，
  // 留在空间里的面板相对人的位置不变；为假时面板空间即站立空间，面板固定于游戏世界中
  follow: boolean;
  smooth(prev: PoseFilter | null, raw: Mat34, dt: number): PoseFilter;   // 指尖姿态的滤波走一步(geometry.ts 的 filterPose)
  changed(): void;                 // 连接状态变了
  pointer: Bitmap | null;          // 指针圆点的图像；null = 没有，圆点不贴图
  pad: PadView;                    // 手柄输入面板的显示
  padPanel(): PanelInfo | null;    // 手柄输入面板；不存在时无法使用手柄输入
}

interface Hand {
  name: XrHand;
  dot: string;                       // 圆点的悬浮层的键
  device: number;                    // 最近一帧的设备序号；没有时为 -1
  noted: string;                     // 最近一次记录的指尖日志；内容相同时不重复记录
  aim: PoseFilter | null;            // 指尖在面板空间里的姿态的滤波状态；取不到指尖时为 null
}

// 一只手这一帧在哪：tip 是指尖在面板空间里的姿态(取不到时为 null)，mount 是手柄的姿态(没有设备、姿态无效时为 null)
interface Located {
  tip: Mat34 | null;
  mount: Mounts['left'];
}

// 无指向、无按键的手
const RESTING: HandInput = { tip: null, hits: [], click: { down: false, changed: false }, grab: { down: false, changed: false } };
const NO_KEYS: Readonly<Record<PadKey, boolean>> = { trigger: false, grip: false, high: false, low: false, stick: false };
const MAIN: readonly XrActionSet[] = [{ name: MAIN_SET, block: false }];

// SteamVR 的求交结果(命中区域是边长等于宽度的正方形，不分正反面)换成和这里算的同一种；没有、落在面板的矩形外时为 null
function nativeHit(hit: { u: number; v: number; point: readonly number[] } | null, shape: StageShape, source: Vec3): QuadHit | null {
  const px = hit ? uvToPixel(hit.u, hit.v, shape.width, shape.height) : null;
  if (!hit || !px) return null;
  const point: Vec3 = [hit.point[0] ?? 0, hit.point[1] ?? 0, hit.point[2] ?? 0];
  return { x: px.x, y: px.y, inside: true, front: true, point, distance: distance(source, point) };
}

export class Session {
  private readonly deps: SessionDeps;
  private handle: XrHandle | null = null;
  private vr: Vr | null = null;
  private live = false;              // 连着(处理着 tracking 的快照)
  private pad: PadState = PAD_OFF;
  private padSeen = false;           // 这次连接里有过手柄输入面板
  private hands: Hand[] = [];
  private timer: NodeJS.Timeout | undefined;
  private last = 0;                  // 上一帧的时间(墙上时间，ms)
  private restUntil = 0;             // 出错后到这时(performance.now，ms)才接着处理快照
  private state: State = IDLE;       // 交互的状态
  private checkedAt = -Infinity;     // 最近一次记核对求交的日志的时间(ms)

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  get connected(): boolean {
    return this.live;
  }

  // 已连接头显的型号，空 = 未连接或未知
  get headset(): string {
    return this.live ? this.vr?.frame?.headset ?? '' : '';
  }

  // 已连接手柄的种类：取两只手中首个有模型名的手柄；未连接或尚未获取时为 null
  get controller(): ControllerKind | null {
    const { vr } = this;
    if (!this.live || !vr) return null;
    const model = SIDES.map(side => vr.controller(side)?.model ?? '').find(m => m);
    return model ? controllerKind(model) : null;
  }

  // 正处于手柄输入的手柄输入面板的 id；未连接、未进入手柄输入时为 null
  get padId(): string | null {
    return this.live && this.pad.on ? this.deps.padPanel()?.id ?? null : null;
  }

  // 面板空间
  private get space(): XrSpace {
    return this.deps.follow ? 'anchored' : 'standing';
  }

  // 在桌面上打开 SteamVR 的手柄按键绑定界面(初始显示手柄输入的动作集)；未连接时不执行
  openBindings(): void {
    if (this.live) this.vr?.bindings(PAD_SET);
  }

  // 取用运行时；已取用时忽略
  start(): void {
    if (this.handle) return;
    const handle = this.deps.xr.acquire({ spaces: [this.space] });
    const vr = new Vr(handle, this.space);
    this.handle = handle;
    this.vr = vr;
    const { pointer } = this.deps;
    if (pointer) vr.image(POINTER_IMAGE, pointer);
    vr.activate(MAIN);
    vr.end();
    handle.onFrame(frame => this.onFrame(frame));
    handle.onEvent(e => { if (e.kind === 'disconnected') this.disconnect(); });
    this.timer = setInterval(() => this.idle(), IDLE_MS);
  }

  // 放掉运行时
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.disconnect();
    this.handle?.release();
    this.handle = null;
    this.vr = null;
  }

  // 断开期间：收不用的面板页面；连着却已经收不到 tracking 的快照时按断开处理
  private idle(): void {
    if (this.live && this.handle?.session !== 'tracking') this.disconnect();
    if (!this.live) this.deps.stage.expire();
  }

  private onFrame(frame: XrFrame): void {
    if (frame.session !== 'tracking') return this.disconnect();
    if (performance.now() < this.restUntil) return;
    if (!this.live) this.connect(frame);
    this.tick(frame);
  }

  // 连上：两只手的圆点，面板表和手柄输入面板开始建悬浮层
  private connect(frame: XrFrame): void {
    const { vr } = this;
    if (!vr) return;
    this.live = true;
    vr.begin(frame);
    this.hands = SIDES.map(name => {
      const dot = `pointer.${name}`;
      vr.layers.put({ key: dot, name: `FoxPanel pointer ${name}`, source: { image: POINTER_IMAGE }, place: null, meters: DOT_METERS, sort: DOT_SORT, shown: false });
      return { name, dot, device: -1, noted: '', aim: null };
    });
    this.deps.stage.attach(vr);
    this.deps.pad.attach(vr);
    this.state = IDLE;
    this.pad = PAD_OFF;
    this.padSeen = false;
    this.last = frame.time;
    this.deps.log('steamvr connected');
    this.deps.changed();
  }

  // 放掉这次连接的交互状态(面板页面保留并停止绘制：为按下的扳机补发抬起，为指向的面板发送移出)，拿掉全部悬浮层；
  // 未连接时返回 false
  private release(): boolean {
    if (!this.live) return false;
    this.live = false;
    for (const command of letGo(this.state)) {
      if (command.kind === 'input') this.deps.stage.execute(command);
    }
    this.deps.stage.detach();
    this.deps.pad.detach();
    const { vr } = this;
    if (vr) {
      vr.layers.clear();
      vr.activate(MAIN);
      vr.end();
    }
    this.hands = [];
    this.pad = PAD_OFF;
    this.state = IDLE;
    return true;
  }

  private disconnect(): void {
    if (!this.release()) return;
    this.deps.log('steamvr disconnected');
    this.deps.changed();
  }

  // ---------- 每个显示帧 ----------

  private tick(frame: XrFrame): void {
    const { vr } = this;
    const [left, right] = this.hands;
    if (!vr || !left || !right) return;
    const { board, stage } = this.deps;
    const now = performance.now();
    const dt = Math.max(0, (frame.time - this.last) / 1000);
    this.last = frame.time;
    try {
      vr.begin(frame);
      const head = vr.pose('head');
      const hands = [this.locate(vr, left, dt), this.locate(vr, right, dt)] as const;
      const mounts: Mounts = { head: head.valid ? { pose: head.mat } : null, left: hands[0].mount, right: hands[1].mount };
      const shapes = stage.reconcile(head.mat, mounts);
      const { options } = board.settings;
      const panel = this.deps.padPanel();
      if (panel) this.padSeen = true;
      let frameIn: Frame;
      let aims: readonly HandAim[] = [];
      if (this.padSeen && this.pad.on) {
        frameIn = { panels: shapes, hands: [RESTING, RESTING], options, toggle: false, quick1: false, quick2: false };
      } else {
        aims = [this.aim(vr, 0, hands[0].tip, shapes, now), this.aim(vr, 1, hands[1].tip, shapes, now)];
        frameIn = this.read(vr, shapes, aims, options);
      }
      const { state, commands } = step(this.state, frameIn, dt);
      this.state = state;
      for (const command of commands) this.run(vr, command);
      if (this.padSeen) this.stepPad(vr, panel !== null && !this.deps.pad.stopped, hands[0].mount !== null && hands[1].mount !== null, frame.dashboard, dt);
      this.deps.pad.frame(panel, this.pad.on, padProgress(this.pad), mounts);
      vr.activate(this.pad.on ? [{ name: PAD_SET, block: true }] : [{ name: MAIN_SET, block: options.blockInput && blockPriority(this.state, aims) }]);
      vr.end();
      board.flush();
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
      this.restUntil = now + REST_MS;
      this.disconnect();
    }
  }

  // 手柄输入的一帧：读取当前状态所需的按键并计算发生的事件；进入、退出时记录日志，两只手柄各振动一次
  // (振动和这一帧的动作集一起交给运行时，运行时在同一帧里先换动作集再振动)；按键(左摇杆用于退出，不在其列)和右摇杆交给手柄输入面板的页面。
  // available 表示有手柄输入面板且未因出错停用(否则不读取进入键)，present 表示两只手柄均可用，dashboard 是系统菜单打开着
  private stepPad(vr: Vr, available: boolean, present: boolean, dashboard: boolean, dt: number): void {
    const { on } = this.pad;
    const keysOf = (hand: XrHand): PadButtons['left'] => {
      const down = (key: PadKey): boolean => vr.button(PAD_KEYS[key], hand).down;
      return { trigger: down('trigger'), grip: down('grip'), high: down('high'), low: down('low'), stick: down('stick') };
    };
    const enter = !on && available && vr.button(ACTIONS.padEnter, 'left').down;
    const frame: PadFrame = {
      usable: available && present && !((on || enter) && dashboard),
      enter,
      buttons: on ? { left: keysOf('left'), right: keysOf('right') } : { left: NO_KEYS, right: NO_KEYS },
      tilt: on ? vr.vector(PAD_STICK, 'right') : { x: 0, y: 0 },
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
      for (const side of SIDES) vr.pulse(side, PAD_HAPTIC, PAD_PULSE_SECONDS, PAD_PULSE_STRENGTH);
    }
  }

  // 一只手这一帧在面板空间里的姿态：手柄的和指尖的；无设备或姿态无效时均为 null，无法获取指尖时指尖为 null。
  // 指尖的姿态经滤波(smooth)，射线的求交、圆点和抓着的面板都用滤过的；换了设备或取不到时从头滤
  private locate(vr: Vr, h: Hand, dt: number): Located {
    const controller = vr.controller(h.name);
    const device = controller?.index ?? -1;
    if (device !== h.device) {
      h.aim = null;
      h.device = device;
    }
    const tip = controller?.tip ? matOf(controller.tip) : null;
    if (controller) {
      const note = tipNote(h.name, { model: controller.model, mat: tip });
      if (note && note.text !== h.noted) this.deps.log(note.text, note.level);
      h.noted = note?.text ?? '';
    }
    const p = controller ? vr.pose(h.name) : null;
    const mount = p?.valid ? { pose: p.mat } : null;
    h.aim = mount && tip ? this.deps.smooth(h.aim, mul(mount.pose, tip), dt) : null;
    return { tip: h.aim && filteredPose(h.aim), mount };
  }

  // 一只手的指尖的射线对每块显示着的面板求交；附着在这只手上的面板不算。
  // 附着在头显或手上的面板一律以此处计算的姿态求交，不用 SteamVR 的求交。SteamVR 的求交结果晚一两帧
  private aim(vr: Vr, hand: HandIndex, tip: Mat34 | null, shapes: readonly StageShape[], now: number): HandAim {
    if (!tip) return { tip, hits: shapes.map(() => null) };
    const { source, dir } = ray(tip);
    const { check, native } = this.deps.hit;
    const hits = shapes.map(s => {
      if (!reaches(hand, s)) return null;
      if (native && s.anchor === 'world') return nativeHit(vr.hit(`${hand} ${s.key}`, s.key, source, dir), s, source);
      return rayQuad(source, dir, s.pose, s.span, s.width, s.height);
    });
    const aim: HandAim = { tip, hits };
    if (check && !native) this.check(vr, shapes, aim, source, dir, now);
    return aim;
  }

  // 核对求交：对该手所指向的面板(固定于空间的)额外问一次 SteamVR 的求交，回来的落点和这一帧算的相差 HIT_CHECK_PIXELS 以上时记录日志
  private check(vr: Vr, shapes: readonly StageShape[], aim: HandAim, source: Vec3, dir: Vec3, now: number): void {
    const index = pickHit(aim);
    const shape = shapes[index];
    const mine = aim.hits[index];
    if (!shape || !mine || shape.anchor !== 'world' || now - this.checkedAt < HIT_CHECK_LOG_MS) return;
    this.checkedAt = now;
    vr.ask(shape.key, source, dir).then(hit => {
      const theirs = nativeHit(hit, shape, source);
      if (theirs && Math.abs(theirs.x - mine.x) < HIT_CHECK_PIXELS && Math.abs(theirs.y - mine.y) < HIT_CHECK_PIXELS) return;
      this.deps.log(`hit check ${shape.id}: js ${mine.x},${mine.y} native ${theirs ? `${theirs.x},${theirs.y}` : 'none'}`, 'warn');
    }, () => undefined);
  }

  // 读取双手按键，组合为本帧的输入
  private read(vr: Vr, shapes: readonly StageShape[], aims: readonly HandAim[], options: DisplayOptions): Frame {
    let toggle = false;
    let quick1 = false;
    let quick2 = false;
    const pressed = (action: string, hand: XrHand): boolean => {
      const b = vr.button(action, hand);
      return b.changed && b.down;
    };
    const input = (i: HandIndex): HandInput => {
      const hand = SIDES[i];
      if (pressed(ACTIONS.toggle, hand)) toggle = true;
      const click = vr.button(ACTIONS.click, hand);
      const grab = vr.button(ACTIONS.grab, hand);
      if (pressed(ACTIONS.quick1, hand)) quick1 = true;
      if (pressed(ACTIONS.quick2, hand)) quick2 = true;
      return { tip: aims[i]?.tip ?? null, hits: aims[i]?.hits ?? [], click, grab };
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
        vr.layers.patch(hand.dot, pose ? { place: { space: vr.space, mat: pose }, shown: true } : { shown: false });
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

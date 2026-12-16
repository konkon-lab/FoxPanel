// 和 SteamVR 的一次连接：探测、连接、动作句柄、四个角标、每帧循环、断开。
// 每帧：取事件和姿态 → 算取景矩形 → 更新动作集(取景框显示着、需屏蔽游戏按键时使用最高优先级) → 读握把(键和力度)和扳机 → 推进一步手势状态 →
// 角标依手势事件显示、移动、隐藏 → 将事件和本帧交给外部模块(截图流程、译文的悬浮窗口)。
// 任一环节出错或 SteamVR 退出时断开，随后按探测间隔重连。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Axis, Handle } from '../../_shared/openvr/api.ts';
import { mul, type Mat34 } from '../../_shared/openvr/mat.ts';
import { Probe, tickMs } from '../../_shared/openvr/probe.ts';
import { EVENT_QUIT, HMD_DEVICE, MAX_DEVICES, PRIORITY_BLOCK, ROLE_LEFT, ROLE_RIGHT, type Eye } from '../../_shared/openvr/structs.ts';
import { errorText } from '../../_shared/util.ts';
import type { SnapBackend, SnapGpu, SnapLink, SnapVr } from './api.ts';
import { frameRect, type EyeView, type Rect } from './frame.ts';
import { blocks, REST, stepGesture, type GestureEvent, type GestureState, type Grip } from './gesture.ts';
import { Marks } from './marks.ts';
import type { Framing } from './settings.ts';

const TICK_MAX_MS = 50;              // 手势计时中单帧计入的最长时间(毫秒)：长于最慢帧间隔、短于取消取景的时间，卡顿的单帧不会一次计满

// 动作清单(vr/actions.json)里的名字
export const ACTION_SET = '/actions/capture';
export const ACTION_FRAME = '/actions/capture/in/Frame';   // 取景键(默认是握把)：两只手同时按住取景
export const ACTION_SQUEEZE = '/actions/capture/in/Squeeze';   // 握把力度(0–1)：可报告力度的手柄据此判断握把是否按下或松开
export const ACTION_SHOOT = '/actions/capture/in/Shoot';   // 扳机：截图
// 摇杆使用单独的动作集：取景期间屏蔽握把和扳机时，摇杆输入仍传给游戏
export const MOVE_SET = '/actions/move';
export const ACTION_STICK = '/actions/move/in/Stick';      // 摇杆：游戏中的移动和转向
export const STICK_MIN = 0.3;                              // 摇杆推离中心达到此值(0–1)视为正在移动
const SOURCES = ['/user/hand/left', '/user/hand/right'] as const;
const ROLES = [ROLE_LEFT, ROLE_RIGHT] as const;

export interface SessionDeps {
  log(text: string, level?: LogLevel): void;
  appKey: string;                  // SteamVR 中的应用键(与应用清单和各绑定文件中一致)；悬浮窗口的键以它开头
  appManifest: string;             // SteamVR 应用清单的路径
  actionManifest: string;          // 动作清单(actions.json)的路径
  blockInput(): boolean;           // 取景框显示期间握把和扳机不传给游戏
  framing(): Framing;              // 取景设置：角标的颜色和不透明度、握把力度、按住时长
  changed(): void;                 // 连接状态变了
  attach(link: SnapLink): void;    // 已连接：本次连接的 SteamVR 和显卡设备
  detach(): void;                  // 即将断开：释放本次连接中创建的资源
  gesture(event: GestureEvent): void;   // 手势事件；断开时若取景框仍在显示，追加一个 hide 事件
  pull(): void;                    // 非取景状态(手势空闲且本帧未开始取景)下扳机由松开变为按下
  moving(): void;                  // 任一摇杆推离中心期间每帧一次，在 tick 之前
  tick(): void;                    // 每帧一次，在这一帧的手势事件之后
}

// 摇杆已推离中心
const pushed = ({ x, y }: Axis): boolean => Math.hypot(x, y) >= STICK_MIN;

interface Actions { set: Handle; frame: Handle; squeeze: Handle; shoot: Handle; move: Handle; stick: Handle; sources: readonly [Handle, Handle] }

export class Session {
  private readonly deps: SessionDeps;
  private readonly backend: SnapBackend;
  private vr: SnapVr | null = null;
  private gpu: SnapGpu | null = null;
  private actions: Actions | null = null;
  private corners: Marks | null = null;
  private attached = false;            // attach 调过、detach 还没调
  private loop: NodeJS.Timeout | undefined;
  private readonly probe: Probe;
  private last = 0;                    // 上一帧的时间(ms)
  private state: GestureState = REST;  // 手势的状态
  private head: Mat34 | null = null;   // 这一帧头显的姿态；无效时为 null

  // backend：探测和建连接的方式(原生的是 native.ts 的 NATIVE)
  constructor(deps: SessionDeps, backend: SnapBackend) {
    this.deps = deps;
    this.backend = backend;
    this.probe = new Probe({
      connected: () => this.connected, running: () => backend.running(), connect: () => this.connect(), failed: () => this.release(), log: deps.log,
    });
  }

  get connected(): boolean {
    return this.vr !== null;
  }

  // 角标：未连接时不执行任何操作
  readonly marks = {
    busy: (rect: Rect): void => { this.corners?.busy(rect); },
    hide: (): void => { this.corners?.hide(); },
  };

  // 开始探测和连接；已经开始了时不做
  start(): void {
    this.probe.start();
  }

  stop(): void {
    this.probe.stop();
    this.disconnect();
  }

  // 单眼本帧的姿态和视锥，附带其图像的宽高；未连接或头显姿态无效时为 null
  view(eye: Eye, width: number, height: number): EyeView | null {
    const { vr, head } = this;
    return vr && head ? { head, pose: mul(head, vr.eyeToHead(eye)), frustum: vr.frustum(eye), width, height } : null;
  }

  private connect(): void {
    const { log, appKey, appManifest, actionManifest } = this.deps;
    const link = this.backend.connect({ appManifest, appKey, actionManifest, log });
    const { vr } = link;
    this.vr = vr;
    this.gpu = link.gpu;
    this.actions = {
      set: vr.handle('set', ACTION_SET),
      frame: vr.handle('action', ACTION_FRAME),
      squeeze: vr.handle('action', ACTION_SQUEEZE),
      shoot: vr.handle('action', ACTION_SHOOT),
      move: vr.handle('set', MOVE_SET),
      stick: vr.handle('action', ACTION_STICK),
      sources: [vr.handle('source', SOURCES[0]), vr.handle('source', SOURCES[1])],
    };
    this.corners = new Marks(vr, appKey, this.deps.framing(), log);
    const interval = tickMs(vr.refreshRate());
    this.attached = true;
    this.deps.attach(link);
    this.state = REST;
    this.head = null;
    this.last = performance.now();
    this.loop = setInterval(() => this.tick(), interval);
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
    const framing = this.state.phase === 'framing';
    this.state = REST;
    this.head = null;
    if (this.attached) {
      this.attached = false;
      try {
        if (framing) this.deps.gesture({ kind: 'hide' });
        this.deps.detach();
      } catch (e) {
        this.deps.log(`vr: ${errorText(e)}`, 'error');
      }
    }
    if (this.actions) {
      try { vr.activate({ set: this.actions.set, priority: 0 }); } catch { /* 已断开 */ }
    }
    try { this.corners?.destroy(); } catch { /* 已断开 */ }
    this.corners = null;
    this.actions = null;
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
    const { vr, actions, corners } = this;
    if (!vr || !actions || !corners) return;
    const now = performance.now();
    const dtMs = Math.min(now - this.last, TICK_MAX_MS);
    this.last = now;
    try {
      if (vr.events().includes(EVENT_QUIT)) return this.disconnect();
      const pose = vr.poses();
      const head = pose(HMD_DEVICE);
      this.head = head.valid ? head.mat : null;
      const hand = (role: number): Mat34 | null => {
        const device = vr.roleIndex(role);
        const p = device >= 1 && device < MAX_DEVICES ? pose(device) : null;
        return p?.valid ? p.mat : null;
      };
      const rect = frameRect(this.head, hand(ROLES[0]), hand(ROLES[1]));
      vr.activate({ set: actions.set, priority: this.deps.blockInput() && blocks(this.state) ? PRIORITY_BLOCK : 0 }, { set: actions.move, priority: 0 });
      const [left, right] = actions.sources;
      const triggers = [vr.button(actions.shoot, left), vr.button(actions.shoot, right)] as const;
      const shoot = triggers.some(b => b.changed && b.down);
      const idle = this.state.phase === 'idle';
      const { state, event } = stepGesture(this.state, {
        grips: [this.grip(vr, actions, left), this.grip(vr, actions, right)],
        triggers: [triggers[0].down, triggers[1].down],
        shoot,
        rect,
        dtMs,
      }, this.deps.framing());
      this.state = state;
      if (event) {
        this.mark(corners, event);
        this.deps.gesture(event);
      }
      if (shoot && idle && state.phase === 'idle') this.deps.pull();
      if (actions.sources.some(source => pushed(vr.vector(actions.stick, source)))) this.deps.moving();
      this.deps.tick();
    } catch (e) {
      this.deps.log(`vr: ${errorText(e)}`, 'error');
      this.disconnect();
    }
  }

  // 一只手的握把这一帧的读数。默认绑定里取景键和力度都来自握把，这时只看力度；取景键绑定到其他按键时，以该按键按下为准
  private grip(vr: SnapVr, { frame, squeeze }: Actions, source: Handle): Grip {
    const force = vr.axis(squeeze, source);
    const { down } = vr.button(frame, source);
    if (force === null || !down) return { force, key: down };
    const from = vr.origin('digital', frame, source);
    return { force, key: from !== null && from !== vr.origin('analog', squeeze, source) };
  }

  // 角标依手势事件显示、移动；取消和截图时隐藏(截图后的角标由截图流程经 marks 显示)
  private mark(corners: Marks, event: GestureEvent): void {
    switch (event.kind) {
      case 'show': return corners.show(event.rect);
      case 'move': return corners.move(event.rect);
      case 'hide':
      case 'capture': return corners.hide();
    }
  }
}

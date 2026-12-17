// 一次截图的流程：隐藏取景框和上次的译文并等待若干帧 → 获取眼睛的图像 → 识别文字 → 计算文字所在的平面 → 各行并成段落 → 逐段翻译，
// 每段有了结果就重画译文页、发布状态。再次截图或清空时，前次未完成的流程作废，其后返回的结果不予采用；
// 断开时尚未取得图像的记为失败，已取得图像的照常识别和翻译(结果显示在面板中)。
// 取图、识别、翻译、角标、译文页、计时均为注入项，本模块不直接调用原生库。

import type { LogLevel } from '@konkon-lab/foxpanel-sdk';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { position, type Mat34 } from '../../_shared/openvr/mat.ts';
import { errorText } from '../../_shared/util.ts';
import { sideOf, spotOf, type Block, type Side, type Spot } from './blocks.ts';
import { quadOf, resultQuad, sheetSize, type Placement, type Rect } from './frame.ts';
import type { Grabbed, GrabStep } from './grab.ts';
import type { Line, Seen } from './ocr-protocol.ts';
import { palette } from './palette.ts';
import { paragraphsOf } from './paragraphs.ts';
import type { Settings } from './settings.ts';
import { skipOf } from './skip.ts';
import { joined, partsOf } from './split.ts';
import { IDLE_SHOT, type Item, type ItemFault, type ShotFault, type ShotPhase, type ShotState } from './state.ts';

export const SETTLE_TICKS = 3;    // 隐藏取景框和上次译文后取图前等待的帧数
export const MAX_SEGMENTS = 40;   // 单次截图保留段落数的上限，超出部分舍弃
export const MAX_CHARS = 500;     // 单段字数上限，超出的段落不翻译
export const READ_MS = 30_000;    // 识别的最长等待时间(毫秒)，超时则本次截图记为失败(ocr)
export const FAIL_STREAK = 3;     // 翻译服务连续出错达到该段数后，其余段落不再提交

// 识别等到了时限
export class ReadTimeout extends Error {
  constructor() {
    super(`recognition did not finish in ${READ_MS} ms`);
  }
}

// 进行中的一次取图
export interface Capture {
  step(): GrabStep;   // 每帧一次；显卡设备丢了时抛出
  cancel(): void;
}

// 译文页和它的悬浮窗口
export interface SheetPort {
  // 放到这个位置(head 是取图那一刻头显的姿态)，页面的宽高设为 size
  open(quad: Placement & { head: Mat34 }, size: { width: number; height: number }): void;
  draw(blocks: Block[]): void;   // 页面画成这几块
  show(on: boolean): void;       // 是否允许显示(取景期间不允许)
  clear(): void;                 // 隐藏并清空页面
}

export interface ShotDeps {
  grab(rect: Rect): Capture | null;                                // 开始取眼睛的图像；未连接 SteamVR 时为 null
  read(bitmap: Bitmap, signal: AbortSignal): Promise<Seen>;        // 识别位图里的文字，传入的位图此后不可再用，结果里交回同一份像素；signal 中止时这一次作废、按 signal 的原因失败
  after(ms: number, run: () => void): () => void;                  // ms 毫秒后调 run；返回的函数取消它
  surface(grabbed: Grabbed, lines: readonly Line[], rect: Rect): Promise<Rect | null>;   // 文字所在平面上容纳各行文字的矩形；无须计算或无法计算时为 null
  unavailable(): string | null;                                    // 当前无法翻译的原因(写入日志的英文)；可翻译时为 null
  translate(text: string, target: string): string | Promise<string>;
  settings(): Pick<Settings, 'target' | 'merge' | 'display'>;   // 目标语言、各行合并为段落的条件、译文的显示方式
  marks: { busy(rect: Rect): void; hide(): void };                 // 取景框的角标
  sheet: SheetPort;
  publish(): void;                                                 // state 变了
  log(text: string, level?: LogLevel): void;
}

// 一段：原文、在译文页里的位置(无法换算到页面上时为 null，该段仅显示在结果面板中)、对齐和颜色
interface Segment {
  text: string;
  spot: Spot | null;
  align: Side;
  bg: string;
  fg: string;
}

const BUSY: readonly ShotPhase[] = ['settling', 'grabbing', 'reading', 'translating'];
const LAID: readonly ShotPhase[] = ['grabbing', 'reading', 'translating', 'done'];   // 译文的位置已由所取的图像确定
const cut = (text: string): string => [...text].slice(0, MAX_CHARS).join('');
const failed = (original: string, fault: ItemFault, detail: string): Item => ({ original, translated: null, status: 'failed', fault, detail });

export class Shot {
  private readonly deps: ShotDeps;
  private epoch = 0;                              // 截图序号(清空、断开时同样加 1)；未完成流程的结果返回时编号不符则丢弃
  private current: ShotState = IDLE_SHOT;
  private rect: Rect | null = null;               // 这次截图的取景矩形
  private settled = 0;                            // 隐藏后经过的帧数
  private grabbing: Capture | null = null;
  private reading: AbortController | null = null; // 进行中的识别
  private segments: Segment[] = [];
  private warned = false;                         // 本次截图已记录过无法翻译的日志
  private framed = false;                         // 取景框显示中：角标由取景框使用，此处不作改动
  private hidden = false;                         // 取得图像之后玩家移动过或连接已断开：本次的译文不再显示，结果仅列在面板中
  private stopped = false;                        // 组件停用了

  constructor(deps: ShotDeps) {
    this.deps = deps;
  }

  get state(): ShotState {
    return this.current;
  }

  // 按这个取景矩形截图；上一次没做完的作废
  capture(rect: Rect): void {
    if (BUSY.includes(this.current.phase)) {
      const pending = this.current.items.filter(i => i.status === 'pending').length;
      this.deps.log(`capture replaced, dropped ${pending} pending segments`);
    }
    this.halt();
    this.framed = false;
    this.deps.sheet.clear();
    this.deps.sheet.show(true);
    this.rect = rect;
    this.settled = 0;
    this.segments = [];
    this.warned = false;
    this.hidden = false;
    this.set({ ...IDLE_SHOT, phase: 'settling' });
  }

  // 取景框出现(on 为真)时隐藏译文，取景取消时恢复；取消时若前次截图仍在识别，角标恢复为识别期间的状态
  framing(on: boolean): void {
    this.framed = on;
    this.deps.sheet.show(!on);
    if (!on && this.current.phase === 'reading') this.mark(this.rect);
  }

  // 每个显示帧调用一次。显卡设备丢失时本次截图记为失败(image)并抛出该错误
  tick(): void {
    const { rect } = this;
    if (!rect) return;
    if (this.current.phase === 'settling') {
      if (this.settled < SETTLE_TICKS) {
        this.settled++;
        return;
      }
      this.grabbing = this.deps.grab(rect);
      if (!this.grabbing) return this.fail('image', 'steamvr is not connected');
      this.set({ ...this.current, phase: 'grabbing' });
    }
    if (this.current.phase !== 'grabbing' || !this.grabbing) return;
    let step: GrabStep;
    try {
      step = this.grabbing.step();
    } catch (e) {
      this.grabbing = null;
      this.fail('image', errorText(e));
      throw e;
    }
    if (step.kind === 'pending') return;
    this.grabbing = null;
    if (step.kind === 'failed') return this.fail(step.fault, step.detail);
    const quad = resultQuad(rect, position(step.view.pose));
    if (!quad) return this.fail('view', 'the eye is not in front of the frame');
    this.mark(rect);
    // 在识别期间加载页面；测得文字的距离后移至文字所在的平面
    if (!this.hidden) this.deps.sheet.open({ ...quad, head: step.view.head }, sheetSize(rect));
    this.set({ ...this.current, phase: 'reading' });
    this.run(this.epoch, step, rect).catch((e: unknown) => this.deps.log(`capture stopped: ${errorText(e)}`, 'error'));
  }

  // 玩家在游戏中移动：译文与原文的位置不再对应，收起译文，本次截图的译文不再显示；识别和翻译照常进行。
  // 尚未取得图像时不受影响
  leave(): void {
    if (this.hidden || !LAID.includes(this.current.phase)) return;
    this.hidden = true;
    this.mark(null);
    this.deps.sheet.clear();
    if (this.current.original) this.set({ ...this.current, original: false });
    this.deps.log('the player moved, translation hidden');
  }

  // 译文页在译文和原文之间切换：有译文的段落改为显示另一种文字。识别完成前或失败时不可切换
  flip(): void {
    const { phase, original } = this.current;
    if (this.hidden || (phase !== 'translating' && phase !== 'done')) return;
    this.current = { ...this.current, original: !original };
    this.draw();
    this.deps.publish();
  }

  // 清空：未完成的流程作废，隐藏译文，恢复为未截图的初始状态
  clear(): void {
    this.halt();
    this.rect = null;
    this.segments = [];
    this.mark(null);
    this.deps.sheet.clear();
    this.set(IDLE_SHOT);
  }

  // 与 SteamVR 的连接即将断开：尚未取得图像的本次截图记为失败(image)，释放进行中的取图。
  // 已取得图像的照常识别和翻译，已有结果予以保留，译文页随连接关闭，不再视为显示原文；组件停用后不执行任何操作
  detached(): void {
    const { phase, original } = this.current;
    if (this.stopped) return;
    this.hidden = true;
    if (original) this.set({ ...this.current, original: false });
    if (phase !== 'settling' && phase !== 'grabbing') return;
    this.halt();
    this.deps.log('capture failed (image): steamvr disconnected', 'warn');
    this.set({ ...this.current, phase: 'failed', fault: 'image' });
  }

  // 组件停用：未完成的流程作废，之后不再发布
  stop(): void {
    this.stopped = true;
    this.halt();
    this.rect = null;
  }

  // 未完成的取图、识别、翻译全部作废
  private halt(): void {
    this.epoch++;
    this.grabbing?.cancel();
    this.grabbing = null;
    this.reading?.abort(new Error('capture replaced'));
    this.reading = null;
  }

  private set(state: ShotState): void {
    this.current = state;
    this.deps.publish();
  }

  // 角标显示为识别期间的状态(rect 为位置)或隐藏(null)；取景框显示时不作改动
  private mark(rect: Rect | null): void {
    if (this.framed) return;
    if (rect && !this.hidden) this.deps.marks.busy(rect);
    else this.deps.marks.hide();
  }

  // 本次截图失败：记录日志，隐藏角标和译文
  private fail(fault: ShotFault, detail: string): void {
    this.deps.log(`capture failed (${fault}): ${detail}`, fault === 'view' ? 'warn' : 'error');
    this.mark(null);
    this.deps.sheet.clear();
    this.set({ ...this.current, phase: 'failed', fault, original: false });
  }

  // 识别、合并段落、逐段翻译；epoch 为开始时的编号，中途编号不符即终止。
  // 识别超过 READ_MS 记为失败(ocr)；译文无法绘制或状态无法发布记为失败(show)
  private async run(epoch: number, sent: Grabbed, rect: Rect): Promise<void> {
    const reading = this.reading = new AbortController();
    const untimed = this.deps.after(READ_MS, () => reading.abort(new ReadTimeout()));
    let target: string;
    try {
      const { lines, bitmap } = await this.deps.read(sent.bitmap, reading.signal);
      if (epoch !== this.epoch) return;
      const grabbed = { ...sent, bitmap };
      this.reading = null;
      const found = lines.length ? await this.deps.surface(grabbed, lines, rect) : null;
      if (epoch !== this.epoch) return;
      if (found && !this.hidden) this.deps.sheet.open({ ...quadOf(found), head: grabbed.view.head }, sheetSize(found));
      const settings = this.deps.settings();
      target = settings.target;
      this.segments = this.segmentsOf(lines, settings, grabbed, found ?? rect);
    } catch (e) {
      if (epoch !== this.epoch) return;
      this.reading = null;
      this.fail('ocr', errorText(e));
      return;
    } finally {
      untimed();
    }
    try {
      const { segments } = this;
      this.deps.log(`read ${segments.length} segments, translating to ${target}`);
      this.current = { ...this.current, phase: segments.length ? 'translating' : 'done', items: segments.map(s => ({ original: cut(s.text), translated: null, status: 'pending', fault: null, detail: null })) };
      this.draw();
      this.mark(null);
      this.deps.publish();
      let streak = 0;                    // 翻译服务连续出错的段数
      let gaveUp: string | null = null;  // 停止提交翻译服务时为最后一段的错误；仍在提交时为 null
      for (const [i, segment] of segments.entries()) {
        const item = await this.translated(segment.text, target, gaveUp);
        if (epoch !== this.epoch) return;
        if (item.status === 'done') streak = 0;
        else if (item.fault === 'error' && gaveUp === null && ++streak === FAIL_STREAK) {
          gaveUp = item.detail ?? 'translation failed';
          const left = segments.length - i - 1;
          if (left) this.deps.log(`${FAIL_STREAK} segments in a row failed, the other ${left} are not sent to the translator`, 'warn');
        }
        this.current = { ...this.current, phase: i === segments.length - 1 ? 'done' : 'translating', items: this.current.items.with(i, item) };
        this.draw();
        this.deps.publish();
      }
    } catch (e) {
      if (epoch === this.epoch) this.fail('show', errorText(e));
    }
  }

  // 将识别出的各行合并为段落，计算各段在译文页中的位置、对齐和颜色；超出 MAX_SEGMENTS 的段落舍弃
  private segmentsOf(lines: readonly Line[], { merge, display }: Pick<Settings, 'merge' | 'display'>, grabbed: Grabbed, rect: Rect): Segment[] {
    const all = paragraphsOf(lines, merge).filter(p => p.text.trim() !== '');
    if (all.length > MAX_SEGMENTS) this.deps.log(`${all.length} segments found, only the first ${MAX_SEGMENTS} are kept`, 'warn');
    return all.slice(0, MAX_SEGMENTS).map(p => {
      const [left, top, , , right, bottom] = p.quad;
      return {
        text: p.text.trim(),
        spot: spotOf(p, lines, grabbed.box, grabbed.view, rect),
        align: display.align === 'auto' ? sideOf(p, lines) : display.align,
        ...palette(grabbed.bitmap, { left, top, right, bottom }, display),
      };
    });
  }

  // 段落的结果：无需翻译、过长、无法翻译的不提交翻译服务；gaveUp 非 null 时同样不提交，以该原因记为翻译失败
  private async translated(text: string, target: string, gaveUp: string | null): Promise<Item> {
    const original = cut(text);
    if (skipOf(text, target)) return { original, translated: null, status: 'skipped', fault: null, detail: null };
    const chars = [...text].length;
    if (chars > MAX_CHARS) return failed(original, 'long', `${chars} chars, at most ${MAX_CHARS} per segment`);
    if (gaveUp !== null) return failed(original, 'error', gaveUp);
    const why = this.deps.unavailable();
    if (why !== null) {
      if (!this.warned) this.deps.log(`cannot translate: ${why}`, 'warn');
      this.warned = true;
      return failed(original, 'translator', why);
    }
    const { epoch } = this;
    try {
      const done: string[] = [];
      for (const part of partsOf(text)) {
        done.push(await this.deps.translate(part, target));
        // 本次截图已作废：其余部分不再提交
        if (epoch !== this.epoch) break;
      }
      return { original, translated: joined(done, target), status: 'done', fault: null, detail: null };
    } catch (e) {
      this.deps.log(`translation failed: ${errorText(e)}`, 'warn');
      return failed(original, 'error', errorText(e));
    }
  }

  // 按当前状态绘制译文页：待翻译的绘制虚线框，有译文的依切换状态绘制译文或原文，无需翻译和翻译失败的不绘制(保留原画面)
  private draw(): void {
    if (this.hidden) return;
    const blocks = this.segments.flatMap((segment, i): Block[] => {
      const item = this.current.items[i];
      if (!segment.spot || !item || (item.status !== 'pending' && item.status !== 'done')) return [];
      const text = this.current.original && item.status === 'done' ? item.original : item.translated;
      return [{ ...segment.spot, text, align: segment.align, bg: segment.bg, fg: segment.fg }];
    });
    this.deps.sheet.draw(blocks);
  }
}

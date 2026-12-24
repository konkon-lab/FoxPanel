// 将软件线中的采样送入播放端点的流，按设备取走采样的速度从线中取出：流开始前垫入 AHEAD_SAMPLES 个静音，
// 此后每次 tick 按设备取走的数量从线中取出等量采样补足(线中不足的部分为静音)，流中始终保有 AHEAD_SAMPLES 个尚未取走的采样。
// 线的读位置因此与驱动一样按实际速度前进，续写(feed.ts)保留的余量得以成立；两次 tick 的间隔短于 AHEAD_SAMPLES 时不断音。
// 线中有采样时才启动流；线空 IDLE_MS 后停止并清空流(打开着的流会使系统不进入睡眠)。仅调用传入的线和流，不调用系统。

import type { RenderStream } from './audio-client.ts';
import { SAMPLE_RATE } from './layout.ts';
import type { SoftLine } from './soft-line.ts';

export const AHEAD_SAMPLES = SAMPLE_RATE / 10;   // 流中保持的尚未取走的采样数(100 毫秒)：声音因此延迟同样时长，取消一段时这些采样已无法修改
export const IDLE_MS = 1000;                     // 线为空持续这一时长后停止流(毫秒)

export class LineRender {
  private readonly line: SoftLine;
  private readonly stream: RenderStream;
  private playing = false;
  private emptySince: number | null = null;   // 线持续为空的起始时刻；有采样时为 null

  constructor(line: SoftLine, stream: RenderStream) {
    this.line = line;
    this.stream = stream;
  }

  // 流是否在播放；仅供测试观察
  get active(): boolean {
    return this.playing;
  }

  // now 为单调时钟(毫秒)。流的调用失败时抛出，调用方随后应调用 close
  tick(now: number): void {
    const pending = this.line.pending;
    if (!this.playing) {
      if (pending === 0) return;
      this.stream.write(new Int16Array(Math.min(AHEAD_SAMPLES, this.stream.frames)));
      this.stream.start();
      this.playing = true;
      this.emptySince = null;
      return;
    }
    if (pending > 0) this.emptySince = null;
    else this.emptySince ??= now;
    if (this.emptySince !== null && now - this.emptySince >= IDLE_MS) {
      this.stream.stop();
      this.stream.reset();
      this.line.skip();
      this.playing = false;
      this.emptySince = null;
      return;
    }
    const taken = AHEAD_SAMPLES - this.stream.padding();
    if (taken > 0) this.stream.write(this.line.take(Math.min(taken, this.stream.frames)));
  }

  // 停止并释放流；出错时不抛出
  close(): void {
    try {
      if (this.playing) this.stream.stop();
    } catch {
      // 端点已失效时无法停止，仍然释放
    }
    this.playing = false;
    this.stream.close();
  }
}

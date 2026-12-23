import type { Clock } from '../src/main/clock.ts';

// 手动推进的时钟：到期的计时按先后调用，调用期间登记的计时到期时同样调用
export class ManualClock implements Clock {
  private time: number;
  private timers: { at: number; fn: () => void }[] = [];

  // start 是起始时间(毫秒)；要和系统时间比较的内容给 Date.now()
  constructor(start = 1_000_000) {
    this.time = start;
  }

  readonly now = (): number => this.time;

  readonly setTimer = (fn: () => void, ms: number): (() => void) => {
    const timer = { at: this.time + ms, fn };
    this.timers.push(timer);
    return () => { this.timers = this.timers.filter(t => t !== timer); };
  };

  // 尚未到期也未取消的计时数
  get pending(): number {
    return this.timers.length;
  }

  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const [next] = this.timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at);
      if (!next) break;
      this.timers = this.timers.filter(t => t !== next);
      this.time = Math.max(this.time, next.at);
      next.fn();
    }
    this.time = end;
  }
}

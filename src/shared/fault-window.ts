// 时间窗内的出错次数：组件进程、VR 运行时的工作线程、VR 通道的共享内存、显示方的面板都按它判断是否停止重试。

export class FaultWindow {
  private readonly ms: number;     // 时间窗的长度(毫秒)
  private times: number[] = [];    // 时间窗内各次出错的时刻(毫秒)

  constructor(ms: number) {
    this.ms = ms;
  }

  // 记录 now 时的一次出错，返回时间窗内的次数(含本次)
  add(now: number): number {
    this.times = [...this.times.filter(t => now - t < this.ms), now];
    return this.times.length;
  }

  // 重新计数
  clear(): void {
    this.times = [];
  }
}

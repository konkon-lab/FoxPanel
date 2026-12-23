// 主进程各部分的计时：由入口接入系统时钟，测试以手动推进的时钟替代。

export interface Clock {
  now(): number;                                     // 当前时间(毫秒)
  setTimer(fn: () => void, ms: number): () => void;  // 过 ms 毫秒调 fn；返回取消函数
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

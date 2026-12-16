// 待交的值：只留最新的一个，停止 ms 毫秒后提交给 deliver；未到时限需要结束时用 flush 立即提交。

export interface Settle<T> {
  push(value: T): void;   // 记下一个值，从头等 ms 毫秒
  flush(): void;          // 有待提交的值时立即提交，否则不做处理
}

export function createSettle<T>(ms: number, deliver: (value: T) => void): Settle<T> {
  let waiting: { value: T; timer: ReturnType<typeof setTimeout> } | undefined;
  function flush(): void {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    const { value } = waiting;
    waiting = undefined;
    deliver(value);
  }
  function push(value: T): void {
    clearTimeout(waiting?.timer);
    waiting = { value, timer: setTimeout(flush, ms) };
  }
  return { push, flush };
}

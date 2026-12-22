// 警告日志的限频：同一个原因在间隔内只写一行。只有数据和函数，不导入 electron。

export const WARN_MS = 10_000;   // 同一个原因的警告日志最少隔这么久写一行(毫秒)

// 返回的函数回答一个键这一次是否放行：键第一次出现，或距它上次放行已满 ms 毫秒时为 true。now 是当前时间(毫秒)，不给时用系统时钟
export function throttle(ms: number, now: () => number = Date.now): (key: string) => boolean {
  const passed = new Map<string, number>();   // 键 → 上次放行的时间
  return key => {
    const time = now();
    const last = passed.get(key);
    if (last !== undefined && time - last < ms) return false;
    passed.set(key, time);
    return true;
  };
}

// 译文字号：在给定范围内查找可容纳的最大整数。

export const FONT_MIN = 10;   // 译文最小的字号(CSS 像素)

// lo 至 hi(含两端)之间使 fits 为真的最大整数；fits 须满足单调性(小于某值时为真，超过后为假)。均不满足或 hi 小于 lo 时返回 lo
export function fitSize(fits: (px: number) => boolean, lo: number, hi: number): number {
  let low = lo;         // 已知可容纳的值(或下限)
  let high = hi + 1;    // 已知无法容纳的值(或上限之外)
  if (high <= low + 1 || !fits(low)) return lo;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return low;
}

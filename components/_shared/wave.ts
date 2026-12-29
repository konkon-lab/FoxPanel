// 语音输入的波形(Wave.vue)的尺寸和计算，以及语音条、浮窗共用的倒计时文字的秒数。

export const BAR_PITCH_PX = 8;   // 相邻两根竖条的间距(条宽 4 加间隙 4，像素)
export const STEP_MS = 100;      // 每隔多久加一根竖条(毫秒)，与一帧音频的时长相同

const BAR_MIN_PX = 4;    // 没有声音时竖条的高度(像素)
const BAR_MAX_PX = 40;   // 音量为 1 时竖条的高度(像素)

// 音量(0–1)对应的竖条高度(像素)
export const barHeight = (level: number): number => Math.round(BAR_MIN_PX + (BAR_MAX_PX - BAR_MIN_PX) * Math.min(1, Math.max(0, level)));

// 在右端加上 level(null = 不加)，保持恰好 count 根：不足时左边补 0，超出时去掉最旧的
export function pushLevel(levels: readonly number[], level: number | null, count: number): number[] {
  const next = level === null ? [...levels] : [...levels, level];
  if (next.length >= count) return next.slice(next.length - count);
  return [...new Array<number>(count - next.length).fill(0), ...next];
}

// 倒计时显示的秒数：剩余的毫秒数向上取整，至少为 1
export const secondsLeft = (leftMs: number): number => Math.max(1, Math.ceil(leftMs / 1000));

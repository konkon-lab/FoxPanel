// DeepSeek 的标价(人民币)和计费量；限时折扣不算。表里没有的对话模型返回 undefined(只记用量不算钱)。

// 对话：元 / 百万 Token，高峰时段的价。hit、miss 分别为命中、未命中缓存的输入
const CHAT_PRICE: Readonly<Record<string, { hit: number; miss: number; output: number }>> = {
  'deepseek-flash': { hit: 0.04, miss: 2, output: 8 },
  'deepseek-v4-pro': { hit: 0.3, miss: 9, output: 27 },
};
const OFF_PEAK = 0.5;         // 空闲时段价格与高峰时段价格之比
const TTS_PER_10K = 3;        // 合成：元 / 万计费字符
const ASR_PER_HOUR = 0.78;    // 识别：元 / 小时
const BEIJING_MS = 8 * 3600_000;   // 北京时间比 UTC 早这么多毫秒

// 高峰时段：北京时间周一到周五的 9–12 点、14–18 点。法定节假日全天按空闲时段计价，此处无法识别节假日，按工作日计算
export function isPeak(now: Date): boolean {
  const t = new Date(now.getTime() + BEIJING_MS);
  const day = t.getUTCDay();
  const hour = t.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
}

// 一次对话的费用：hit、miss、output 是 Token 数，now 是请求的时间
export function chatCost(model: string, tokens: { hit: number; miss: number; output: number }, now: Date): number | undefined {
  const p = CHAT_PRICE[model];
  if (p === undefined) return undefined;
  const peak = (tokens.hit * p.hit + tokens.miss * p.miss + tokens.output * p.output) / 1e6;
  return isPeak(now) ? peak : peak * OFF_PEAK;
}

// 合成的计费字符：汉字算 2 个，其余算 1 个
export function ttsChars(text: string): number {
  let n = 0;
  for (const ch of text) n += /\p{Script=Han}/u.test(ch) ? 2 : 1;
  return n;
}

export const ttsCost = (chars: number): number => (chars / 10000) * TTS_PER_10K;

// 识别的计费秒数：一次请求的音频时长(毫秒)，不足 1 秒按 1 秒
export const asrSeconds = (durationMs: number): number => Math.ceil(durationMs / 1000);

export const asrCost = (seconds: number): number => (seconds / 3600) * ASR_PER_HOUR;

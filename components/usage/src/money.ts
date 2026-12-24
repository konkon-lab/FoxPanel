// 金额和用量数字的显示。

const SYMBOL: Readonly<Record<string, string>> = { CNY: '¥', USD: '$', EUR: '€', JPY: '¥' };

// 币种符号和金额，digits = 小数位数；不认识的币种写代码加空格
export const money = (v: number, currency: string, digits: number): string => `${SYMBOL[currency] ?? `${currency} `}${v.toFixed(digits)}`;

// 用量数字：整数原样，小数保留 1 位，带千分位
export const amount = (v: number): string => (Number.isInteger(v) ? v : Math.round(v * 10) / 10).toLocaleString();

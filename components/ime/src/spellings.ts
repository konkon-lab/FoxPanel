// 可选读法：一种按键对应几种读法的 rime 方案(九宫格拼音)，在会话属性 spellings 里给出输入串里第一个读法未固定的音节能选的读法。
// 属性的内容按行：第一行是「输入\t显示的输入串(当前一段)里读法已固定部分的字数」，其后每行一个读法「读法\t选用后的输入」，
// 输入串正在使用的读法前加 *。方案不写该属性、属性对应的不是当前输入时，没有可选读法。

export const SPELLINGS_PROPERTY = 'spellings';

const OPTIONS_MAX = 64;   // 一个音节最多列出的读法数
const TEXT_MAX = 16;      // 一个读法最长的字符数

// 一个可选读法：text 是显示的读法，input 是选用后的输入
export interface Spelling {
  text: string;
  input: string;
}

export interface Spellings {
  options: Spelling[];
  current: number | null;   // 输入串正在使用的是第几个；均不是时为 null
  fixed: number;            // 显示的输入串(当前一段)里读法已固定部分的字数
}

export const NO_SPELLINGS: Spellings = { options: [], current: null, fixed: 0 };

// 属性的内容；input 是 rime 当前的输入。格式不符的行忽略
export function parseSpellings(property: string, input: string): Spellings {
  const [head = '', ...lines] = property.split('\n');
  const [of, count = ''] = head.split('\t');
  if (!input || of !== input || !/^\d+$/.test(count)) return NO_SPELLINGS;
  const options: Spelling[] = [];
  let current: number | null = null;
  for (const line of lines.slice(0, OPTIONS_MAX)) {
    const [mark = '', next = ''] = line.split('\t');
    const text = mark.replace(/^\*/, '');
    if (!text || text.length > TEXT_MAX || !next) continue;
    if (mark !== text) current = options.length;
    options.push({ text, input: next });
  }
  return { options, current, fixed: Number(count) };
}

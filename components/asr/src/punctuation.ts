// 识别出的文字的标点处理(设置 punctuation)。只算出处理后的文字和句末被移除的部分，不访问键盘。

// 标点方式，与清单里的选项相同：
// smart = 句末的句号不要，其余保留；full = 说完的一句句末没有标点时补句号；
// space = 断句的标点替换为空格，句末的不要；bare = 句末的标点均不要，句中的保留
export const MODES = ['smart', 'full', 'space', 'bare'] as const;
export type Mode = typeof MODES[number];

// 处理后的一句
export interface Shaped {
  text: string;
  cut: string;   // 句末被移除的部分在后面接着另一句时应有的样子(句号、问号，space 方式为一个空格)；没有移除时为空串
}

const PERIODS = '。．｡.';                  // 句号
const MARKS = `${PERIODS}，、､；：？！,;:?!…‥`;   // 断句的标点
const PERIOD_SET = new Set(PERIODS);
const MARK_SET = new Set(MARKS);
const WORD = /[0-9A-Za-z]/;               // 夹在这类字符之间的半角标点属于数字或单词(3.5、10:30)，不算断句
const FULL_STOP = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;   // 以这些文字结尾的句子补全角句号，其余补半角

// i 处的字符是否为断句的标点
function isMark(text: string, i: number): boolean {
  const ch = text.charAt(i);
  if (!MARK_SET.has(ch)) return false;
  return !(ch.charCodeAt(0) < 0x80 && WORD.test(text.charAt(i - 1)) && WORD.test(text.charAt(i + 1)));
}

// 句末连续的标点从哪里开始；句末没有标点时等于长度
function tailStart(text: string): number {
  let i = text.length;
  while (i > 0 && MARK_SET.has(text.charAt(i - 1))) i--;
  return i;
}

// 句末恰好一个句号时移除它；省略号(连续的点)和别的标点保持不变
function smart(text: string): Shaped {
  const from = tailStart(text);
  const tail = text.slice(from);
  if (tail.length !== 1 || !PERIOD_SET.has(tail)) return { text, cut: '' };
  return { text: text.slice(0, from).trimEnd(), cut: tail };
}

// 句末没有标点时补句号
function full(text: string): Shaped {
  const last = text.charAt(text.length - 1);
  if (!last || /[\p{P}\p{S}]/u.test(last)) return { text, cut: '' };
  return { text: text + (FULL_STOP.test(last) ? '。' : '.'), cut: '' };
}

// 句末的标点均移除
function bare(text: string): Shaped {
  const from = tailStart(text);
  return { text: text.slice(0, from).trimEnd(), cut: text.slice(from) };
}

// 断句的标点连同两侧的空白替换为一个空格，句末的移除
function spaced(text: string): Shaped {
  let out = '';
  let gap = false;   // 上一段是标点，下一个字之前补一个空格
  for (let i = 0; i < text.length; i++) {
    if (isMark(text, i)) {
      gap = true;
      continue;
    }
    const ch = text.charAt(i);
    if (gap && /\s/.test(ch)) continue;
    if (gap) out = `${out.trimEnd()} `;
    gap = false;
    out += ch;
  }
  return { text: out.trim(), cut: gap ? ' ' : '' };
}

// 按标点方式处理一句已去除首尾空白的文字。final 为假(没说完的半句)时 full 不补句号
export function shape(text: string, mode: Mode, final: boolean): Shaped {
  switch (mode) {
    case 'smart': return smart(text);
    case 'full': return final ? full(text) : { text, cut: '' };
    case 'space': return spaced(text);
    case 'bare': return bare(text);
  }
}

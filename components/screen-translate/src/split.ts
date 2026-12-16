// 长段落的拆分和译文的拼接(纯函数)：一次翻译的文字过长时，翻译服务可能超时或截断译文，因此在句末断开，分几次翻译。

import { textWeight } from '../../_shared/language.ts';

export const PART_WEIGHT = 320;   // 一次翻译的工作量上限(见 textWeight)：约 160 个汉字或 320 个字母

// 断开的位置，依次尝试：句末标点之后，逗号、顿号、分号之后，空白处；标点留在前一部分，其后紧接的标点、后引号、后括号同样留在前一部分
const BREAKS = [/(?<=[。！？!?…][」』”’）)》】]*|\.\s)(?![。！？!?…」』”’）)》】])/u, /(?<=[，、；：]|[,;:]\s)/u, /(?<=\s)/u];

const fits = (text: string): boolean => textWeight(text) <= PART_WEIGHT;

// 相邻的几部分合并，合并后仍不超过上限
function join(parts: readonly string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last !== undefined && fits(last + part)) out[out.length - 1] = last + part;
    else out.push(part);
  }
  return out;
}

// 没有可断开的位置时按工作量截断
function chop(text: string): string[] {
  const out: string[] = [];
  let part = '';
  for (const c of text) {
    if (part && !fits(part + c)) {
      out.push(part);
      part = '';
    }
    part += c;
  }
  return part ? [...out, part] : out;
}

// 将一段文字拆成各次翻译的部分；不超过上限时仅一部分
export function partsOf(text: string): string[] {
  const split = (s: string, level: number): string[] => {
    if (fits(s)) return [s];
    const at = BREAKS[level];
    return at ? join(s.split(at).flatMap(p => split(p, level + 1))) : chop(s);
  };
  return split(text, 0).map(p => p.trim()).filter(Boolean);
}

// 各部分的译文接成一段；target 是译文的语言(语言标签)，中文、日文、粤语之间不加空格
export const joined = (parts: readonly string[], target: string): string => parts.join(/^(zh|ja|yue)\b/i.test(target) ? '' : ' ');

// 个人词库里的词：rime 用户词库导出、导入用的文本(每行 词\t编码\t次数，# 开头的是说明)的解析和生成，
// 词和拼音的核对，按汉字给出拼音，筛选和分页。均为纯函数。

import { hasEmoji } from './emoji.ts';

// 个人词库里的一条：code 是各音节以空格分隔的拼音，count 是选用过的次数
export interface UserWord {
  text: string;
  code: string;
  count: number;
}

export const WORD_MAX = 32;      // 一个词最多的字数
export const PAGE_SIZE = 50;     // 列表一页的条数

// 导出的文本里的各条；说明、缺列和次数不是整数的行忽略
export function parseWords(exported: string): UserWord[] {
  return exported.split(/\r?\n/).flatMap(line => {
    if (line.startsWith('#')) return [];
    const [text, code, count] = line.split('\t');
    const n = Number(count);
    return text && code?.trim() && count && Number.isInteger(n) ? [{ text, code: code.trim(), count: n }] : [];
  });
}

// 导入用的文本；count 为负的一条是删除该词
export const wordLines = (words: readonly UserWord[]): string => words.map(w => `${w.text}\t${w.code}\t${String(w.count)}\n`).join('');

// 输入的拼音整理成编码：小写，音节之间一个空格，ü 写成 v
export const normalizeCode = (code: string): string => code.trim().toLowerCase().replace(/ü/g, 'v').split(/[\s']+/).filter(Boolean).join(' ');

// 一个要添加的词不合格的地方：text = 词为空、过长、含空白、控制字符(rime 读到 U+001A 即视为文件结束)或 emoji、
// 以 # 开头(导入的文本里 # 开头的行是说明)；code = 拼音的音节数与字数不同，或有不认识的音节。合格时为 null
export function wordFault(text: string, code: string, syllables: ReadonlySet<string>): 'text' | 'code' | null {
  const chars = [...text];
  if (!chars.length || chars.length > WORD_MAX || /[\s\p{Cc}]/u.test(text) || text.startsWith('#') || hasEmoji(text)) return 'text';
  const parts = code.split(' ');
  return parts.length === chars.length && parts.every(part => syllables.has(part)) ? null : 'code';
}

// 各汉字的读音：取自拼音词库的单字表(每行 字\t拼音\t权重)，一个字取权重最大的读音
export class Readings {
  readonly syllables: ReadonlySet<string>;          // 表里出现过的全部音节
  private readonly best = new Map<string, string>();   // 字 → 权重最大的读音

  constructor(dict: string) {
    const weights = new Map<string, number>();
    const syllables = new Set<string>();
    for (const line of dict.split(/\r?\n/)) {
      const [char, code, weight] = line.split('\t');
      if (!char || !code || [...char].length !== 1 || !/^[a-z]+$/.test(code)) continue;
      syllables.add(code);
      const value = Number(weight) || 0;
      if (value > (weights.get(char) ?? -1)) {
        weights.set(char, value);
        this.best.set(char, code);
      }
    }
    this.syllables = syllables;
  }

  // text 各字的读音，以空格分隔；有表里没有的字时为空串
  of(text: string): string {
    const codes = [...text].map(char => this.best.get(char));
    return codes.every(code => code !== undefined) ? codes.join(' ') : '';
  }
}

// 列表的一页：matched 是符合 query 的条数，page 是实际所在的页(从 0 起，超出时为最后一页)
export interface WordsPage {
  matched: number;
  page: number;
  items: UserWord[];
}

// 选用过的词(次数大于 0)里符合 query 的，按次数从多到少、次数相同按拼音排序后的第 page 页。
// query 为空时全部符合；否则词里含 query，或拼音(不计空格)以 query 开头
export function wordsPage(words: readonly UserWord[], query: string, page: number): WordsPage {
  const q = query.trim().toLowerCase();
  const letters = q.replace(/[\s']/g, '');
  const matched = words.filter(w => w.count > 0 && (!q || w.text.includes(q) || (letters !== '' && w.code.replace(/ /g, '').startsWith(letters))))
    .sort((a, b) => b.count - a.count || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const last = Math.max(0, Math.ceil(matched.length / PAGE_SIZE) - 1);
  const at = Math.min(Math.max(0, Math.trunc(page) || 0), last);
  return { matched: matched.length, page: at, items: matched.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE) };
}

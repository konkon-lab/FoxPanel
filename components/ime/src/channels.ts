// 输入法组件主进程部分和主窗口部分之间往来的数据和收窄：语言信息、搜狗词库的导入情况、个人词库(LangsInfo)经 ctx.state 发布，操作经总线频道
// (总线是公共的，别的组件也能往这些频道发)。
import type { Labels } from '@konkon-lab/foxpanel-sdk';
import { isCount, isObject } from '../../_shared/util.ts';
import type { UserWord } from './user-words.ts';

export const MODE = 'yanuo.ime/mode';             // 主窗口 → 主进程：{ id: 语言组件 id, mode: 模式 id }
export const SOGOU = 'yanuo.ime/sogou';           // 主窗口 → 主进程：导入搜狗词库
export const WORDS = 'yanuo.ime/words';           // 主窗口 → 主进程：个人词库的一个操作(WordsOp)

// 搜狗词库的导入情况
export interface SogouState {
  words: number;          // 已导入的词条数，0 = 未导入
  importing: boolean;     // 正在导入
  error: string | null;   // 本次加载以来最近一次导入失败的原因(给用户看)；未失败、再次导入时为 null
}

// 个人词库的一个操作
export type WordsOp =
  | { op: 'load' }                                        // 读出用户词库和词库文件夹里的文件
  | { op: 'view'; query: string; page: number }           // 列表换筛选文字或页(从 0 起)
  | { op: 'reading'; text: string }                       // 按字给出一个词的拼音
  | { op: 'add'; text: string; code: string }             // 添加一个词，code 是各音节以空格分隔的拼音
  | { op: 'remove'; words: Pick<UserWord, 'text' | 'code'>[] }   // 删除几个词(最多一页)
  | { op: 'clear' }                                       // 删除全部
  | { op: 'export' }                                      // 导出到词库文件夹
  | { op: 'import'; file: string };                       // 导入词库文件夹里的一个文件

// 个人词库的操作失败的原因：notReady = 输入法尚未就绪；failed = 词库无法读写；text、code = 要添加的词、拼音不合格；
// file = 文件不在词库文件夹里或其中没有可导入的词
export type WordsError = 'notReady' | 'failed' | 'text' | 'code' | 'file';
const WORDS_ERRORS: readonly unknown[] = ['notReady', 'failed', 'text', 'code', 'file'] satisfies WordsError[];

// 个人词库最近一次操作做成的事：导出的文件名、添加的词、导入的条数
export type WordsDone = { kind: 'exported'; file: string } | { kind: 'added'; text: string } | { kind: 'imported'; count: number };

// 个人词库的情况
export interface WordsState {
  loaded: boolean;            // 已读出过词库
  busy: boolean;              // 正在执行操作
  total: number;              // 选用过的词的条数
  query: string;              // 列表的筛选文字
  page: number;               // 列表所在的页，从 0 起
  matched: number;            // 符合筛选的条数
  items: UserWord[];          // 这一页的词
  reading: { text: string; code: string } | null;   // 最近一次查询的词和按字给出的拼音(有不认识的字时为空串)
  files: string[];            // 词库文件夹里可导入的文件名，新的在前
  done: WordsDone | null;     // 最近一次读写词库或文件的操作是导出、添加或导入且成功时为其结果；这类操作开始时为 null，view、reading 不改变它
  error: WordsError | null;   // 最近一次读写词库或文件的操作失败的原因，这类操作开始时和成功时为 null；view、reading 只在自身失败时写入
}

export const NO_WORDS: WordsState = {
  loaded: false, busy: false, total: 0, query: '', page: 0, matched: 0, items: [], reading: null, files: [], done: null, error: null,
};

// 词库文件夹在数据文件夹里的位置(/ 分隔)
export const WORDS_DIR = 'rime/words';

export interface LangsInfo {
  // 全部能用的语言；pinyin = 用拼音的用户词库(能导入搜狗词库、管理个人词库)
  langs: { id: string; pinyin: boolean; modes: { id: string; label: Labels }[] }[];
  modes: Record<string, string>;   // 各语言当前的模式
  sogou: SogouState;
  words: WordsState;
}

const isStrings = (v: unknown): v is Record<string, string> => isObject(v) && Object.values(v).every(x => typeof x === 'string');
const isLabels = (v: unknown): v is Labels => typeof v === 'string' || isStrings(v);
const isMode = (v: unknown): v is LangsInfo['langs'][number]['modes'][number] => isObject(v) && typeof v['id'] === 'string' && isLabels(v['label']);
const isLang = (v: unknown): v is LangsInfo['langs'][number] =>
  isObject(v) && typeof v['id'] === 'string' && typeof v['pinyin'] === 'boolean' && Array.isArray(v['modes']) && v['modes'].every(isMode);
const isSogou = (v: unknown): v is SogouState =>
  isObject(v) && typeof v['words'] === 'number' && typeof v['importing'] === 'boolean' && (v['error'] === null || typeof v['error'] === 'string');
const isWord = (v: unknown): v is UserWord => isObject(v) && typeof v['text'] === 'string' && typeof v['code'] === 'string' && typeof v['count'] === 'number';
const isReading = (v: unknown): v is NonNullable<WordsState['reading']> => isObject(v) && typeof v['text'] === 'string' && typeof v['code'] === 'string';
function isDone(v: unknown): v is WordsDone {
  if (!isObject(v)) return false;
  switch (v['kind']) {
    case 'exported': return typeof v['file'] === 'string';
    case 'added': return typeof v['text'] === 'string';
    case 'imported': return isCount(v['count']);
    default: return false;
  }
}

// 个人词库的情况；格式不正确时返回 null
export function parseWordsState(v: unknown): WordsState | null {
  if (!isObject(v)) return null;
  const { loaded, busy, total, query, page, matched, items, reading, files, done, error } = v;
  if (typeof loaded !== 'boolean' || typeof busy !== 'boolean' || !isCount(total) || typeof query !== 'string' || !isCount(page) || !isCount(matched)) return null;
  if (!Array.isArray(items) || !items.every(isWord) || !(reading === null || isReading(reading))) return null;
  if (!Array.isArray(files) || !files.every(f => typeof f === 'string') || !(done === null || isDone(done))) return null;
  if (!(error === null || WORDS_ERRORS.includes(error))) return null;
  return { loaded, busy, total, query, page, matched, items, reading, files, done, error: error as WordsError | null };
}

// 主进程部分发布的语言信息；格式不正确时返回 null
export function parseLangsInfo(v: unknown): LangsInfo | null {
  if (!isObject(v)) return null;
  const { langs, modes, sogou } = v;
  if (!Array.isArray(langs) || !langs.every(isLang)) return null;
  if (!isStrings(modes) || !isSogou(sogou)) return null;
  const words = parseWordsState(v['words']);
  return words && { langs, modes, sogou, words };
}

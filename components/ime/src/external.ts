// 外接输入引擎(远程服务 keyboard-engine)：提供方的语言在语言列表里的 id；提供方发布的状态、回的结果来自其他组件，在此收窄后使用。

import type { CandidateItem, CandidateSlice, KeyboardEngineInput, KeyboardEngineResult, KeyboardEngineState, KeyboardEngineUpdate } from '@konkon-lab/foxpanel-sdk';
import { isInputId, MAX_SLICE } from '../../_shared/keyboard-engine.ts';
import { isObject } from '../../_shared/util.ts';

const NAME_MAX = 80;       // 语言名字最多几个字符
const SHORT_MAX = 8;       // 语言键上的字最多几个字符
const TEXT_MAX = 65536;    // 输入串、一次上屏的文字最多几个字符
const WORD_MAX = 4096;     // 一个候选最多几个字符
const INPUTS_MAX = 32;     // 一个引擎最多提供几种语言
const LANG_TAG = /^[a-z]{2,8}(?:-[a-z\d]{1,8})*$/i;

// 提供方的一种语言在语言列表里的 id
export const externalId = (provider: string, input: string): string => `${provider}:${input}`;

// 语言列表里的 id 在提供方一侧的语言 id；不是该提供方的语言时为 null
export const inputOf = (provider: string, id: string): string | null => (id.startsWith(externalId(provider, '')) ? id.slice(provider.length + 1) : null);

// 候选的标识、续取的位置：非负整数
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

// 候选列表里格式对的那些
function readItems(list: readonly unknown[]): CandidateItem[] {
  return list.flatMap((raw: unknown): CandidateItem[] => {
    if (!isObject(raw)) return [];
    const { index, text } = raw;
    return isIndex(index) && typeof text === 'string' && text && text.length <= WORD_MAX ? [{ index, text }] : [];
  });
}

// 一种语言；格式不对时为 null
function readInput(raw: unknown): KeyboardEngineInput | null {
  if (!isObject(raw)) return null;
  const { id, name, short, lang } = raw;
  if (!isInputId(id) || typeof name !== 'string' || !name || name.length > NAME_MAX) return null;
  if (typeof short !== 'string' || !short || short.length > SHORT_MAX || typeof lang !== 'string' || !LANG_TAG.test(lang)) return null;
  return { id, name, short, lang };
}

// 一次操作后的输入状态；格式不对时为 null
export function readEngineResult(raw: unknown): KeyboardEngineResult | null {
  if (!isObject(raw)) return null;
  const { revision, handled, composition, compositionCaret, candidates, next, commit } = raw;
  if (!isIndex(revision) || typeof handled !== 'boolean' || typeof composition !== 'string' || composition.length > TEXT_MAX) return null;
  if (!isIndex(compositionCaret) || compositionCaret > composition.length || typeof commit !== 'string' || commit.length > TEXT_MAX) return null;
  if (!Array.isArray(candidates) || candidates.length > MAX_SLICE || (next !== null && !isIndex(next))) return null;
  return { revision, handled, composition, compositionCaret, candidates: readItems(candidates), next, commit };
}

// 提供方自己发生的变化；格式不对时为 null
function readUpdate(raw: unknown): KeyboardEngineUpdate | null {
  const result = readEngineResult(raw);
  return result && isObject(raw) && isInputId(raw['input']) ? { ...result, input: raw['input'] } : null;
}

// 提供方发布的状态：舍弃格式错误或 id 重复的语言；状态不是对象时为 null
export function readEngineState(raw: unknown): KeyboardEngineState | null {
  if (!isObject(raw)) return null;
  const list: unknown = raw['inputs'];
  const inputs: KeyboardEngineInput[] = [];
  for (const item of Array.isArray(list) ? list.slice(0, INPUTS_MAX) : []) {
    const input = readInput(item);
    if (input && !inputs.some(i => i.id === input.id)) inputs.push(input);
  }
  return { inputs, update: readUpdate(raw['update']) };
}

// 从 after 续取到的一段候选；格式不对时为 null。续取位置停在 after 时视为已取完，避免使用方重复续取同一位置
export function readSlice(raw: unknown, after: number): CandidateSlice | null {
  if (!isObject(raw)) return null;
  const { items, next } = raw;
  if (!Array.isArray(items) || items.length > MAX_SLICE || (next !== null && !isIndex(next))) return null;
  return { items: readItems(items), next: next === after ? null : next };
}

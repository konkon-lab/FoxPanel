// 输入语言：语言组件清单里给 keyboard 服务的数据(contributes.keyboard)的校验，当前语言和模式，用到的 rime 方案。

import type { ImeDef, ImePack, Labels, Manifest, PackMode, Text, UiLang } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';
import { HANGUL_KEYS } from './hangul.ts';

// 四叶草拼音：搜狗词库导入到它的用户词库
export const PINYIN_SCHEMA = 'clover';

// 一种已安装的语言：所用键盘布局尚未确定(取决于当前启用的布局组件)
export type Lang = ImeDef & Pick<ImePack, 'id' | 'name'>;

// 在用的一个布局组件和它生效着提供的布局名(同一布局名仅所选提供者生效)
export interface LayoutOffer {
  id: string;
  provides: readonly string[];
}

// 清单 requires 里必需的服务名：语言组件和外接输入引擎的组件把布局名写在其中
export const requiredOf = (m: Pick<Manifest, 'requires'>): string[] => Object.entries(m.requires).filter(([, need]) => !need.optional).map(([name]) => name);

// 清单 provides 里有服务 name
export const isProviderOf = (m: Pick<Manifest, 'provides'>, name: string): boolean => Object.hasOwn(m.provides, name);

// 一种语言用的键盘布局：布局组件的 id 和语言在 requires 里写的布局名
export interface LayoutMatch {
  id: string;
  name: string;
}

// 一种语言用的键盘布局：必需的服务名 requires 由哪个布局组件生效着提供，取排在最前的布局组件；
// 它提供了 requires 中的几个名字时取 requires 里排在最前的；一个都没有时为 null
export function layoutOf(requires: readonly string[], layouts: readonly LayoutOffer[]): LayoutMatch | null {
  for (const { id, provides } of layouts) {
    const name = requires.find(x => provides.includes(x));
    if (name !== undefined) return { id, name };
  }
  return null;
}

// 一种语言都没有时用：直接打字母
export const FALLBACK_PACK: ImePack = {
  id: '', name: 'ABC', short: 'A', lang: 'en', engine: 'rime', schema: '', enter: 'raw', latin: false, layout: '', layoutName: '',
  modes: [{ id: 'direct', direct: true, label: 'ABC', key: 'A', lang: 'en' }],
};

// 每种语言的文字各取第一个字
function firstChar(t: Labels): Labels {
  const first = (s: string): string => [...s][0] ?? '';
  return typeof t === 'string' ? first(t) : Object.fromEntries(Object.entries(t).map(([locale, s]) => [locale, first(s)]));
}

// 只有一种模式的语言的那个模式：名称与语言一致
export const onlyMode = (name: Labels, lang: string): PackMode => ({ id: 'default', label: name, key: firstChar(name), lang });

// 该语言的当前模式：未保存或无法识别时使用第一个
export function modeOf(pack: ImePack, modes: Readonly<Record<string, string>>): PackMode {
  const id = modes[pack.id];
  return pack.modes.find(m => m.id === id) ?? pack.modes[0]!;
}

// 当前语言：未选择(空串)、未安装或已停用时使用第一个已启用的语言
export function currentPack(on: readonly ImePack[], lang: string): ImePack {
  return on.find(p => p.id === lang) ?? on[0] ?? FALLBACK_PACK;
}

// 日志、报错和 short 的默认值用的名字(优先使用简体中文，缺失时使用第一项)
export const nameOf = (t: Text): string => (typeof t === 'string' ? t : t['zh-Hans'] ?? Object.values(t)[0] ?? '');

// 用到的全部 rime 方案
export const schemasOf = (p: ImeDef): string[] => (p.engine === 'rime' ? [...new Set([p.schema, ...p.modes.flatMap(m => (m.schema ? [m.schema] : []))])] : []);

// ---------- 校验 ----------

const MODE_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const SCHEMA_ID = /^[A-Za-z0-9_.-]{1,64}$/;
// 界面语言：SDK 仅提供类型，表中缺少某种语言时类型检查报错
const UI_LANGS = Object.keys({ 'zh-Hans': true, 'zh-Hant': true, ja: true, en: true, ko: true } satisfies Record<UiLang, true>) as UiLang[];

// 可以不写的字符串字段
function opt(o: Record<string, unknown>, key: string, at: string): string | undefined {
  const v = o[key];
  if (v !== undefined && typeof v !== 'string') throw new Error(`${at}${key} 必须为字符串`);
  return v;
}

// 必须有的字符串字段
function str(o: Record<string, unknown>, key: string, at: string): string {
  const v = opt(o, key, at);
  if (v === undefined) throw new Error(`${at}${key} 必须为字符串`);
  return v;
}

function schemaId(s: string): string {
  if (!SCHEMA_ID.test(s)) throw new Error(`方案名 ${s} 无效`);
  return s;
}

// 检查清单的 contributes.keyboard(方案文件在不在由 langs.ts 查)；name = 组件名，用于补全 short 和没有写 modes 时的模式；校验失败时抛出带原因的 Error
export function parseIme(raw: unknown, name: Text): ImeDef {
  const at = 'contributes.keyboard.';
  if (!isObject(raw)) throw new Error('contributes.keyboard 必须为对象');
  const engine = opt(raw, 'engine', at) ?? 'rime';
  if (engine !== 'rime' && engine !== 'hangul') throw new Error('contributes.keyboard.engine 只能是 rime 或 hangul');
  const schema = engine === 'rime' ? schemaId(str(raw, 'schema', at)) : '';
  const short = (opt(raw, 'short', at) ?? [...nameOf(name)][0] ?? '').trim();
  if (!short || [...short].length > 4) throw new Error('contributes.keyboard.short 须为 1–4 个字符');
  const modesRaw = raw['modes'] ?? [];
  if (!Array.isArray(modesRaw)) throw new Error('contributes.keyboard.modes 必须为列表');
  const lang = opt(raw, 'lang', at) ?? 'und';
  const modes = modesRaw.map((m: unknown, i) => parseMode(m, i, lang));
  if (new Set(modes.map(m => m.id)).size !== modes.length) throw new Error('contributes.keyboard.modes 里有重复的 id');
  const enter = opt(raw, 'enter', at) ?? 'raw';
  if (enter !== 'raw' && enter !== 'rime') throw new Error('contributes.keyboard.enter 只能是 raw 或 rime');
  const latin = raw['latin'] ?? false;
  if (typeof latin !== 'boolean') throw new Error('contributes.keyboard.latin 必须为 true / false');
  const def: ImeDef = {
    short, schema, enter, latin, engine, lang,
    modes: modes.length ? modes : [onlyMode(name, lang)],
  };
  if (raw['keycaps'] !== undefined) def.keycaps = parseKeycaps(raw['keycaps']);
  else if (engine === 'hangul') def.keycaps = HANGUL_KEYS;
  return def;
}

// packLang = 语言的文字语言：模式没写 lang 时用它；没写 key 时取名字的第一个字
function parseMode(m: unknown, i: number, packLang: string): PackMode {
  const at = `contributes.keyboard.modes 第 ${i + 1} 个`;
  if (!isObject(m)) throw new Error(`${at}不是对象`);
  const id = str(m, 'id', at);
  if (!MODE_ID.test(id)) throw new Error(`${at}的 id 无效`);
  const label = parseLabels(m['label'], at);
  const key = opt(m, 'key', at)?.trim();
  if (key !== undefined && (!key || [...key].length > 2)) throw new Error(`${at}的 key 须为 1–2 个字符`);
  const mode: PackMode = { id, label, key: key ?? firstChar(label), lang: opt(m, 'lang', at) ?? packLang };
  const schema = opt(m, 'schema', at);
  if (schema !== undefined) mode.schema = schemaId(schema);
  const sw = m['switches'];
  if (sw !== undefined) {
    if (!isObject(sw) || !Object.values(sw).every(v => typeof v === 'boolean')) throw new Error(`${at}的 switches 必须为「开关名: true / false」`);
    mode.switches = sw as Record<string, boolean>;
  }
  if (m['direct'] !== undefined) {
    if (typeof m['direct'] !== 'boolean') throw new Error(`${at}的 direct 必须为 true / false`);
    if (m['direct']) mode.direct = true;
  }
  const output = opt(m, 'output', at);
  if (output !== undefined) {
    if (output !== 'composition' && output !== 'katakana') throw new Error(`${at}的 output 只能是 composition 或 katakana`);
    mode.output = output;
  }
  const predict = opt(m, 'predict', at);
  if (predict !== undefined) {
    if (predict !== 'hans' && predict !== 'hant') throw new Error(`${at}的 predict 只能是 hans 或 hant`);
    mode.predict = predict;
  }
  return mode;
}

function parseLabels(l: unknown, at: string): Labels {
  if (typeof l === 'string' && l.trim()) return l.trim();
  if (isObject(l)) {
    const out: Partial<Record<UiLang, string>> = {};
    for (const k of UI_LANGS) {
      const v = l[k];
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    if (Object.keys(out).length) return out;
  }
  throw new Error(`${at}缺少 label`);
}

function parseKeycaps(k: unknown): Record<string, readonly [string, string?]> {
  if (!isObject(k)) throw new Error('contributes.keyboard.keycaps 必须为「字母: [常规, Shift]」');
  const out: Record<string, readonly [string, string?]> = {};
  for (const [letter, v] of Object.entries(k)) {
    const ok = /^[a-z]$/.test(letter) && Array.isArray(v) && v.length >= 1 && v.length <= 2 && v.every(x => typeof x === 'string' && x);
    if (!ok) throw new Error(`contributes.keyboard.keycaps 的 ${letter} 无效`);
    const [a, b] = v as string[];
    out[letter] = b ? [a!, b] : [a!];
  }
  return out;
}

// 主进程、组件进程、页面都用的小函数：外部输入的收窄、错误转文字、系统语言对到界面语言、页面交给宿主的值转成普通数据。

import { LOCALES, type Locale } from './public/base.ts';

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// 不小于 0 的安全整数：个数、序号、编号
export const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

// 按步长 step 的小数位把 n 取整：步长 1 得整数，0.05 保留两位小数
export const toStep = (n: number, step: number): number => Number(n.toFixed(String(step).split('.')[1]?.length ?? 0));

// 「字符串 → 字符串」的表：不是对象时为空，值不是字符串的项忽略
export const stringMap = (v: unknown): Record<string, string> =>
  (isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : {});

// 表里键 key 的值，只看表自己的键；没有这个键时为 undefined。
// 键由组件命名(服务名、插槽名)时用它读取：constructor 这类名字直接取会得到对象的内置属性
export const ownValue = <T>(table: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  (table && Object.hasOwn(table, key) ? table[key] : undefined);

export const isLocale = (v: unknown): v is Locale => (LOCALES as readonly unknown[]).includes(v);

// 抛出的值 → 错误文字，始终非空：没有 message 的错误用它的名字，有错误码时附上，如 AggregateError (ECONNREFUSED)
export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e) || 'unknown error';
  if (e.message) return e.message;
  const code = 'code' in e && typeof e.code === 'string' ? ` (${e.code})` : '';
  return `${e.name || 'Error'}${code}`;
}

// 系统语言(BCP 47) → 界面语言：繁体地区用繁体，其他中文用简体，不支持的用英语
export function matchLocale(tag: string): Locale {
  const l = tag.toLowerCase();
  if (l.startsWith('zh')) return /hant|tw|hk|mo/.test(l) ? 'zh-Hant' : 'zh-Hans';
  if (l.startsWith('ja')) return 'ja';
  if (l.startsWith('ko')) return 'ko';
  return 'en';
}

// 普通对象：原型是 Object.prototype 或 null
const isPlain = (v: object): boolean => {
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

// 数组和普通对象逐层重建一份，其余的值(二进制、函数、Date 等)原样交出；同一个对象出现几次时重建的也是同一份。
// 响应式代理按普通对象读，重建出来的不再是代理，能过页面的 contextBridge
export function plainData(v: unknown, seen = new Map<object, unknown>()): unknown {
  if (typeof v !== 'object' || v === null) return v;
  const had = seen.get(v);
  if (had !== undefined) return had;
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    seen.set(v, out);
    for (const x of v as unknown[]) out.push(plainData(x, seen));
    return out;
  }
  if (!isPlain(v)) return v;
  const out: Record<string, unknown> = {};
  seen.set(v, out);
  for (const [k, x] of Object.entries(v)) out[k] = plainData(x, seen);
  return out;
}

// 页面里用的宿主接口(window.fox)：每个方法的参数先经 plainData 再交给 preload
export function plainApi<T extends object>(api: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, fn] of Object.entries(api)) {
    out[k] = typeof fn === 'function' ? (...args: unknown[]): unknown => (fn as (...a: unknown[]) => unknown)(...args.map(x => plainData(x))) : fn;
  }
  return out as T;
}

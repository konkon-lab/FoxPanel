// 平台的能力约定 translator(翻译服务)的使用侧，供使用翻译服务的功能共用：将一段文字交给一个翻译服务，计时、收窄返回的结果、缓存最近的译文。
// translatorClient 由调用方指定翻译服务；chosenTranslator 使用设置里选用的翻译服务，并说明它为何不可用。

import type { MainContext, TranslatorState } from '@konkon-lab/foxpanel-sdk';
import { isObject } from './util.ts';

export const ANSWER_MS = 12_000;   // 单次翻译的等待上限(毫秒)：长于约定中翻译服务的 10 秒时限，短于远程调用默认的 15 秒

// 执行翻译的服务
export interface TranslatorPort {
  id(): string;   // 该翻译服务的组件 id，用于错误信息
  call(text: string, target: string, prompt: string): Promise<unknown>;   // 返回值尚未收窄
}

export interface TranslatorClient {
  // 翻译一段：原文和提示词去掉首尾空白，原文为空时不翻译并返回空串；缓存命中(含翻译中的)时复用，失败结果不保留在缓存中
  translate(text: string, target: string, prompt: string): string | Promise<string>;
  clear(): void;   // 清空缓存；进行中的翻译照常结束，结果不写入缓存
}

// work 在 ms 毫秒里没有结果时以 late 返回的错误失败；之后到达的结果或失败均忽略
function within<T>(work: Promise<T>, ms: number, late: () => Error): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(late()), ms);
    work.then(
      value => { clearTimeout(timer); resolve(value); },
      (e: unknown) => { clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); },
    );
  });
}

// size 为缓存保留的最近译文条数，已满时按写入顺序淘汰最早的条目；目标语言、提示词、原文均相同才视为同一条
export function translatorClient(port: TranslatorPort, size: number): TranslatorClient {
  const cache = new Map<string, Promise<string>>();   // 目标语言、提示词、原文 → 还在翻译的或翻译好的译文，按放进去的先后

  // 将文本交由该翻译服务处理；返回结果收窄后使用
  async function ask(text: string, target: string, prompt: string): Promise<string> {
    const id = port.id();
    const result: unknown = await within(
      port.call(text, target, prompt),
      ANSWER_MS,
      () => new Error(`${id} did not answer in ${ANSWER_MS / 1000}s`),
    );
    const translated = typeof result === 'string' ? result.trim() : '';
    if (!translated) throw new Error(`${id} returned something other than text`);
    return translated;
  }

  return {
    translate(raw, target, rawPrompt) {
      const text = raw.trim();
      if (!text) return text;
      const prompt = rawPrompt.trim();
      const key = JSON.stringify([target, prompt, text]);
      const hit = cache.get(key);
      if (hit) return hit;
      const asked = ask(text, target, prompt);
      cache.set(key, asked);
      const oldest = cache.keys().next().value;
      if (cache.size > size && oldest !== undefined) cache.delete(oldest);
      asked.catch(() => { if (cache.get(key) === asked) cache.delete(key); });
      return asked;
    },
    clear: () => cache.clear(),
  };
}

// 别的组件发布的 translator 状态的收窄；不合约定时为 null
export function translatorState(raw: unknown): TranslatorState | null {
  return isObject(raw) && typeof raw['prompt'] === 'boolean' ? { prompt: raw['prompt'] } : null;
}

// 无法翻译的原因：unselected 未选用翻译服务；stopped 所选翻译服务未运行(未启用、加载失败，或未发布合约定的状态)。
// text 为写入日志的英文，写法与 chosen.ts 一致
export interface TranslatorFault {
  kind: 'unselected' | 'stopped';
  text: string;
}

// 所选的翻译服务
export interface ChosenTranslator {
  readonly fault: TranslatorFault | null;   // 可用时为 null
  readonly state: TranslatorState | null;   // 它发布的状态；不可用时为 null
  // 翻译一段(规则同 TranslatorClient.translate)；不可用时抛出异常
  translate(text: string, target: string, prompt: string): string | Promise<string>;
  watch(fn: () => void): () => void;        // fault 或 state 可能有变化时回调；返回取消函数
}

// 使用所选的翻译服务。provider 是设置里 role: provider 那一项的组件 id，空 = 未选用；它是 translator 生效的提供方且已发布状态时可用。
// size 是缓存里留的最近译文条数，所选翻译服务不可用时清空缓存(它重载之后译文可能不同)
export function chosenTranslator(ctx: MainContext, provider: string, size: number): ChosenTranslator {
  const line = ctx.relay.use('translator');
  const client = translatorClient({
    id: () => provider,
    call: (text, target, prompt) => line.call('translate', text, target, prompt),
  }, size);
  const watchers = new Set<() => void>();
  const state = (): TranslatorState | null => (line.provider === provider ? translatorState(line.state) : null);
  const fault = (): TranslatorFault | null => {
    if (provider === '') return { kind: 'unselected', text: 'no translator is selected' };
    return state() === null ? { kind: 'stopped', text: `${provider} is not running` } : null;
  };

  line.watch(() => {
    if (fault() !== null) client.clear();
    for (const fn of [...watchers]) fn();
  });

  return {
    get fault() { return fault(); },
    get state() { return state(); },
    translate(text, target, prompt) {
      const why = fault();
      if (why !== null) throw new Error(why.text);
      return client.translate(text, target, prompt);
    },
    watch(fn) {
      watchers.add(fn);
      return () => { watchers.delete(fn); };
    },
  };
}

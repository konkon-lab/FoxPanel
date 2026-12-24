import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import type { Caller, MainContext, RecognizerState } from '@konkon-lab/foxpanel-sdk';

export const FRAME_BYTES = 3200;   // 100 毫秒的 16 kHz 单声道 16 位 PCM
const APP_DIR = path.join(os.tmpdir(), 'foxpanel-test-app');   // 假上下文里的程序目录(不建出来)

// 语音输入组件发来的调用的调用者
export const ASR: Caller = { component: 'yanuo.asr', where: 'process' };

type Impl = Record<string, (caller: Caller, ...args: unknown[]) => unknown>;

// 提供远程服务 recognizer 的组件(主进程部分)接在假的上下文上：它发布的状态记在 states 里，记的用量、日志(带级别)也记着；
// begin、audio、end、cancel 像语音输入组件那样发调用，call 换一个调用者或给不合格的参数；dispose 做组件卸载时的清理。
// 识别服务不使用总线和其他远程服务，使用即判为失败。
// config 是组件自己的设置，exposed 是清单 requires 的服务交出的设置(服务名 → 设置项)，parts 替换或补充上下文的成员
export function mountRecognizer(
  plugin: { apply(ctx: MainContext): void },
  config: Record<string, unknown> = {},
  exposed: Record<string, Record<string, unknown>> = {},
  parts: Record<string, unknown> = {},
) {
  const disposers: (() => void)[] = [];
  const watchers = new Set<(active: boolean) => void>();   // 把手的 watch 的回调
  let impl: Impl = {};
  const m = {
    states: [] as RecognizerState[],
    usage: [] as unknown[],
    logs: [] as string[],
    call: (method: string, caller: Caller, ...args: unknown[]): unknown => impl[method]?.(caller, ...args),
    begin: (session: number): void => { impl['begin']?.(ASR, session); },
    audio: (session: number, pcm: unknown = new ArrayBuffer(FRAME_BYTES)): void => { impl['audio']?.(ASR, session, pcm); },
    end: (session: number): void => { impl['end']?.(ASR, session); },
    cancel: (session: number): void => { impl['cancel']?.(ASR, session); },
    // 发布过的各条结果，按序号：[序号, 哪一次, 文字, 说完没有]
    results: (): [number, number, string, boolean][] => m.states.flatMap((s, i) => (
      s.seq > (m.states[i - 1]?.seq ?? 0) ? [[s.seq, s.session, s.text, s.final] as [number, number, string, boolean]] : []
    )),
    // 最近发布的状态里的 failed
    failed: (): number | undefined => m.states.at(-1)?.failed,
    // 宿主告知登记生效没有
    active: (on: boolean): void => { for (const fn of [...watchers]) fn(on); },
    dispose: (): void => { for (const d of disposers.splice(0)) d(); },
  };
  const ctx = {
    id: 'yanuo.test',
    config,
    exposed,
    appDir: APP_DIR,
    bus: { send: () => assert.fail('识别服务不应使用总线'), on: () => assert.fail('识别服务不应使用总线') },
    relay: {
      use: () => assert.fail('识别服务不用别的远程服务'),
      every: () => assert.fail('识别服务不用别的远程服务'),
      serve: (name: string, served: Impl) => {
        assert.equal(name, 'recognizer');
        impl = served;
        return {
          active: true,
          watch: (fn: (active: boolean) => void) => {
            watchers.add(fn);
            return () => { watchers.delete(fn); };
          },
          publish: (state: RecognizerState) => { m.states.push({ ...state }); },
          close: () => undefined,
        };
      },
    },
    log: (text: string, level = 'info') => { m.logs.push(level === 'info' ? text : `${level} ${text}`); },
    get: (name: string) => (name === 'usage' ? { add: (e: unknown) => { m.usage.push(e); } } : undefined),
    effect: (make: () => () => void) => { disposers.push(make()); },
    inject: () => assert.fail('识别服务不应获取 osc'),
    ...parts,
  };
  plugin.apply(ctx as unknown as MainContext);
  return m;
}

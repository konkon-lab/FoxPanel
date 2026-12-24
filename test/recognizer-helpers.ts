import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import type { Caller, MainContext, MainServices, RecognizerState } from '@konkon-lab/foxpanel-sdk';
import { loadMain, type Parts } from './component-context.ts';
import { ServedRelay } from './served-relay.ts';

export const FRAME_BYTES = 3200;   // 100 毫秒的 16 kHz 单声道 16 位 PCM
const APP_DIR = path.join(os.tmpdir(), 'foxpanel-test-app');   // 假上下文里的程序目录(不建出来)

// 语音输入组件发来的调用的调用者
export const ASR: Caller = { component: 'yanuo.asr', where: 'process' };

const refuse = (what: string) => (): never => assert.fail(`识别服务不应使用${what}`);

// 加载提供远程服务 recognizer 的组件(主进程部分)：它发布的状态为 states，记的用量、日志(带级别)也记着；
// begin、audio、end、cancel 像语音输入组件那样发调用，call 换一个调用者或给不合格的参数；active 告知登记生效(为假：转为待命)；unload 卸载组件。
// 识别服务不使用总线、OSC 和其他远程服务，使用即判为失败。
// config 是组件自己的设置，exposed 是清单 requires 的服务交出的设置(服务名 → 设置项)，parts 替换或补充上下文的成员
export async function mountRecognizer(
  t: TestContext,
  plugin: { apply(ctx: MainContext): void },
  config: Record<string, unknown> = {},
  exposed: Record<string, Record<string, unknown>> = {},
  parts: Parts<MainServices> = {},
) {
  const relay = new ServedRelay('yanuo.test');
  const usage: unknown[] = [];
  const logs: string[] = [];
  const call = (method: string, caller: Caller, ...args: unknown[]): void => { void relay.call('recognizer', caller, method, ...args); };
  const states = (): RecognizerState[] => relay.published.map(([, state]) => state as RecognizerState);
  const { unload } = await loadMain(t, plugin, {
    id: 'yanuo.test',
    config,
    exposed,
    appDir: APP_DIR,
    bus: { send: refuse('总线'), on: refuse('总线') },
    relay: { use: refuse('别的远程服务'), every: refuse('别的远程服务'), serve: relay.serve },
    log: (text, level = 'info') => { logs.push(level === 'info' ? text : `${level} ${text}`); },
    ...parts,
  }, {
    owned: relay.owned,
    provided: { usage: { add: e => { usage.push(e); } }, osc: { on: refuse(' OSC') } },
  });
  assert.deepEqual(relay.open, ['recognizer']);
  return {
    usage, logs, call, unload,
    get states() { return states(); },
    begin: (session: number): void => call('begin', ASR, session),
    audio: (session: number, pcm: unknown = new ArrayBuffer(FRAME_BYTES)): void => call('audio', ASR, session, pcm),
    end: (session: number): void => call('end', ASR, session),
    cancel: (session: number): void => call('cancel', ASR, session),
    // 发布过的各条结果，按序号：[序号, 哪一次, 文字, 说完没有]
    results: (): [number, number, string, boolean][] => states().flatMap((s, i, all) => (
      s.seq > (all[i - 1]?.seq ?? 0) ? [[s.seq, s.session, s.text, s.final] as [number, number, string, boolean]] : []
    )),
    // 最近发布的状态里的 failed
    failed: (): number | undefined => states().at(-1)?.failed,
    active: (on: boolean): void => relay.activate('recognizer', on),
  };
}

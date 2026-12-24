// 云服务测试的共用部分：记录请求并按测试给出的内容响应的 fetch，百炼和 DeepSeek 的主组件交出的设置，合成服务和翻译服务的加载。
// 识别服务的加载在 recognizer-helpers.ts
import type { TestContext } from 'node:test';
import type { Caller, MainContext, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import { loadMain } from './component-context.ts';
import { ServedRelay } from './served-relay.ts';

// 一次请求；请求头是调用 fetch 时给出的原样
export interface Sent {
  url: string;
  method: string | undefined;
  headers: unknown;
  body: unknown;
}

// 替换 fetch：记录请求，每次以 reply 给出的状态和内容响应；测试结束时还原
export function fakeFetch(t: TestContext, reply: () => { status: number; body: string | Uint8Array<ArrayBuffer> }): Sent[] {
  const sent: Sent[] = [];
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method, headers: init.headers, body: init.body });
    const { status, body } = reply();
    return Promise.resolve(new Response(body, { status }));
  });
  return sent;
}

// 清单 requires 的服务交出的设置：服务名 → 设置项
export type Exposed = Record<string, Record<string, unknown>>;

export const DOMAIN = 'dashscope.aliyuncs.com';   // 百炼的接入域名

// 百炼的主组件交出的密钥和接入域名、DeepSeek 的主组件交出的密钥；未填写的密钥为空串
export const bailianExposed = (apiKey = 'sk-test', domain = DOMAIN): Exposed => ({ aliyun: { apiKey, domain } });
export const deepseekExposed = (apiKey = 'sk-test'): Exposed => ({ deepseek: { apiKey } });

const TTS: Caller = { component: 'yanuo.tts', where: 'process' };
const MT: Caller = { component: 'yanuo.mt', where: 'process' };

// 加载一个合成服务或翻译服务的主进程部分；config 是组件自己的设置。served 是登记的服务名和发布的状态，usage 是记录的用量，
// logs 是日志(级别不是 info 的带级别)；synth、translate 按宿主的方式把一次调用交给组件登记的实现，默认的调用者是语音合成组件、翻译组件。
// 上下文里没有总线：结果只能直接返回给调用者
export async function mountProvider(t: TestContext, plugin: { apply(ctx: MainContext): unknown }, config: Record<string, unknown>, exposed: Exposed) {
  const relay = new ServedRelay('yanuo.test');
  const usage: unknown[] = [];
  const logs: string[] = [];
  await loadMain(t, plugin, {
    id: 'yanuo.test', config, exposed, relay,
    log: (text, level = 'info') => { logs.push(level === 'info' ? text : `${level} ${text}`); },
  }, { owned: relay.owned, provided: { usage: { add: e => { usage.push(e); } } } });
  return {
    served: relay.published, usage, logs,
    synth: (text: unknown, caller = TTS): Promise<SynthesizedAudio> => relay.call('synthesizer', caller, 'synthesize', text) as Promise<SynthesizedAudio>,
    translate: (text: unknown, target: unknown, prompt: unknown = '', caller = MT): Promise<unknown> => relay.call('translator', caller, 'translate', text, target, prompt),
  };
}

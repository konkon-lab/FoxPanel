// 心跳的间隔和各事件的公共字段。

import { sendEvent } from './events.ts';
import { DEFAULT_HEARTBEAT_MINUTES } from './state.ts';

// 每个事件都携带的标识
export interface Beat {
  device: string;    // 设备标识
  session: string;   // 会话标识：程序本次运行的随机值
  app: string;       // 程序版本
}

// 按间隔调用 send；返回用于停止的函数
export function startBeats(send: () => void, minutes = DEFAULT_HEARTBEAT_MINUTES): () => void {
  const every = setInterval(send, minutes * 60_000);
  return () => clearInterval(every);
}

// 发送一个名为 name 的事件，details 是该事件特有的字段；返回回执给出的心跳间隔(见 sendEvent)，接收端未受理或 cancel 中止时抛出异常
export function postBeat(endpoint: string, beat: Beat, name: string, details: Record<string, unknown>, cancel: AbortSignal): Promise<number | null> {
  return sendEvent(endpoint, {
    type: 'track', payload: { name, profileId: beat.device, properties: { session: beat.session, app: beat.app, ...details } },
  }, cancel);
}

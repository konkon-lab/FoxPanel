// 向接收地址发送一个事件：请求体和标识头由 @openpanel/sdk 组成，请求由本文件发出，失败时不自动重试。

import { OpenPanel } from '@openpanel/sdk';
import { heartbeatMinutes } from './state.ts';

const CLIENT = 'bca0db79-b259-4aa4-b2ba-271ffc64374e';   // 项目的公开写入标识
const SDK = { sdk: 'foxpanel', sdkVersion: '2' };
const TIMEOUT_MS = 10_000;                               // 一次请求的最长等待时间(毫秒)

export interface EventBody {
  type: 'track';
  payload: { profileId: string; name: string; properties: Record<string, unknown> };
}

// 发送并校验受理回执，返回回执给出的心跳间隔(分钟)；回执缺少该字段或值无效时为 null。
// 未受理、超时或 cancel 中止时抛出异常
export async function sendEvent(endpoint: string, body: EventBody, cancel?: AbortSignal): Promise<number | null> {
  const url = new URL(endpoint);
  if (url.pathname !== '/track') throw new Error('invalid telemetry endpoint');
  const { profileId, name, properties } = body.payload;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  signal.throwIfAborted();
  const client = new OpenPanel({ clientId: CLIENT, apiUrl: url.origin, ...SDK });
  client.api.fetch = async <Req, Res>(path: string, payload: Req): Promise<Res | null> => {
    const res = await fetch(url.origin + path, {
      method: 'POST', redirect: 'error', signal, body: JSON.stringify(payload),
      headers: {
        'content-type': 'application/json', 'openpanel-client-id': CLIENT,
        'openpanel-sdk-name': SDK.sdk, 'openpanel-sdk-version': SDK.sdkVersion,
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json() as Res;
  };
  const response = await client.track(name, { ...properties, profileId });
  if (!response?.sessionId || response.deviceId !== profileId) throw new Error('event not accepted');
  return heartbeatMinutes('heartbeatMinutes' in response ? response.heartbeatMinutes : undefined);
}

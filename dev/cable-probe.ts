// 开发用的探针：在 VB-CABLE 的播放端点上打开一条 48 kHz 单声道 16 位的流，写入 1 秒 440 Hz 的正弦波，输出各步骤的结果。
// 声音仅进入虚拟线，不经扬声器。用法：node dev/cable-probe.ts

import { mixFormat, openRender, type RenderStream } from '../src/main/virtual-mic/audio-client.ts';
import { describeEndpoint, plainInterfaceName, scanEndpoints } from '../src/main/virtual-mic/endpoints.ts';
import { SAMPLE_RATE } from '../src/main/virtual-mic/layout.ts';

const INTERFACE = 'VB-Audio Virtual Cable';   // 驱动写入的设备接口名称
const SPEAKERS = 1;                           // 外形：扬声器(两个播放端点中的普通端点)

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const opened = scanEndpoints('render', device => {
  const endpoint = describeEndpoint('render', device);
  if (endpoint.state !== 'active' || endpoint.interfaceName === null || plainInterfaceName(endpoint.interfaceName) !== INTERFACE) return null;
  console.log(JSON.stringify({ endpoint: endpoint.name, formFactor: endpoint.formFactor, mix: mixFormat(device) }));
  return endpoint.formFactor === SPEAKERS ? openRender(device) : null;
});
const stream: RenderStream | undefined = opened[0];
if (!stream) throw new Error('没有找到在用的 VB-CABLE 播放端点');

console.log(JSON.stringify({ frames: stream.frames, padding: stream.padding() }));
const total = SAMPLE_RATE;
const tone = Int16Array.from({ length: total }, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE)));
let sent = 0;
let low = Infinity;
const began = performance.now();
stream.start();
while (sent < total) {
  const padding = stream.padding();
  low = Math.min(low, padding);
  const room = Math.min(stream.frames - padding, total - sent);
  if (room > 0) {
    stream.write(tone.subarray(sent, sent + room));
    sent += room;
  }
  await sleep(10);
}
while (stream.padding() > 0) await sleep(10);
console.log(JSON.stringify({ sent, lowestPadding: low, elapsedMs: Math.round(performance.now() - began) }));
stream.stop();
stream.reset();
stream.close();
console.log('ok');

// 媒体页面里的麦克风采集(语音输入组件的媒体页部分用)：按主进程部分的指示开关麦克风，转成 16 kHz 单声道 16 位 PCM，每 100 毫秒一帧回传主进程部分。

import type { PageContext } from '@konkon-lab/foxpanel-sdk';
import { ASR_FRAME_MS, ASR_SAMPLE_RATE } from '../pcm.ts';
import { textSetting } from '../settings.ts';
import { errorText } from '../util.ts';

const FRAME_SAMPLES = ASR_SAMPLE_RATE * ASR_FRAME_MS / 1000;   // 一帧的采样数

// 主进程部分和媒体页部分之间的总线频道名
export interface MicChannels {
  mic: string;     // 主进程 → 媒体页：开(true)/ 关麦克风
  pcm: string;     // 媒体页 → 主进程：一帧 PCM(格式见 ../pcm.ts)
  error: string;   // 媒体页 → 主进程：麦克风无法打开，数据为原因
}

// 音频线程：浮点采样转换为 16 位 PCM，累积满一帧后发送
const WORKLET = `
class PcmCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(${FRAME_SAMPLES}); this.fill = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (const v of ch) {
      const s = Math.max(-1, Math.min(1, v));
      this.buf[this.fill++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.fill === ${FRAME_SAMPLES}) {
        this.port.postMessage(this.buf.buffer, [this.buf.buffer]);
        this.buf = new Int16Array(${FRAME_SAMPLES});
        this.fill = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
`;

// 已打开的麦克风：采集用的音频上下文和设备的流
interface Capture {
  audio: AudioContext;
  stream: MediaStream;
}

// 将音频线程的代码加载到 audio
async function addWorklet(audio: AudioContext): Promise<void> {
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  try {
    await audio.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// 打开麦克风并开始采集，每帧交给 frame；获取设备后出错时停止设备、关闭音频上下文并抛出异常
async function open(deviceId: string, frame: (pcm: ArrayBuffer) => void): Promise<Capture> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  let audio: AudioContext | undefined;
  try {
    audio = new AudioContext({ sampleRate: ASR_SAMPLE_RATE });
    await addWorklet(audio);
    const node = new AudioWorkletNode(audio, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 0 });
    node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => frame(e.data);
    audio.createMediaStreamSource(stream).connect(node);
    return { audio, stream };
  } catch (e) {
    for (const t of stream.getTracks()) t.stop();
    await audio?.close().catch(() => undefined);
    throw e;
  }
}

async function close(c: Capture): Promise<void> {
  for (const t of c.stream.getTracks()) t.stop();
  await c.audio.close();
}

// 根据 channels.mic 开关设置 micDevice 所选的麦克风(空 = 系统默认)，采集的帧发送至 channels.pcm；组件卸载时关闭
export function micCapture(ctx: PageContext, channels: MicChannels): void {
  const deviceId = textSetting(ctx.config, 'micDevice');
  let capture: Capture | null = null;

  async function start(): Promise<void> {
    capture ??= await open(deviceId, pcm => ctx.bus.send(channels.pcm, pcm));
  }

  async function stop(): Promise<void> {
    const c = capture;
    capture = null;
    if (c) await close(c);
  }

  // 开启和关闭操作按队列依次执行：关闭须等待之前的开启完成后执行，麦克风不会在关闭之后才打开
  let queue = Promise.resolve();
  const enqueue = (step: () => Promise<void>, failed: (e: unknown) => void): void => {
    queue = queue.then(step).catch(failed);
  };
  const turnOn = (): void => enqueue(start, e => ctx.bus.send(channels.error, errorText(e)));
  const turnOff = (): void => enqueue(stop, e => ctx.log(`close microphone: ${errorText(e)}`, 'warn'));

  ctx.bus.on(channels.mic, on => (on === true ? turnOn() : turnOff()));
  ctx.effect(() => turnOff);
}

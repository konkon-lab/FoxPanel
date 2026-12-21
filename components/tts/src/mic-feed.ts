// 将媒体页部分解码所得的采样送入虚拟麦克风：一句一段，段的编号即句子编号。

import type { VirtualMicService } from '@konkon-lab/foxpanel-sdk';
import { frameBytes } from '../../_shared/pcm.ts';
import { errorText, isObject } from '../../_shared/util.ts';
import { MIC_CHUNK_BYTES, MIC_SAMPLE_RATE } from './channels.ts';

const MIC = 0;    // 送入编号为 0 的虚拟麦克风
const KEEP = 32;  // 媒体页部分未发回任何消息的句子最多保留最近的句数，更早的不再等待

// 交给虚拟麦克风的声音相对实际时间的最大超前量(毫秒)，超出时等待
export const LEAD_MS = 10_000;

// 一块采样的时长(毫秒)：单声道 16 位
const durationMs = (pcm: Uint8Array): number => pcm.length / 2 / MIC_SAMPLE_RATE * 1000;

export interface MicFeed {
  expect(seq: number): void;     // 该句已交给媒体页部分，等待其采样
  receive(data: unknown): void;  // 媒体页部分发来的一条消息(收窄后使用)
  lost(): void;                  // 虚拟麦克风无法送入声音：等待中的句子均作废，排队中的块不送出
  close(): void;                 // 排队中的块均不送出
}

// 计时：当前时刻(毫秒，只增)和等待一段时间(毫秒)
export interface MicTiming {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const TIMING: MicTiming = {
  now: () => performance.now(),
  sleep: ms => new Promise(resolve => { setTimeout(resolve, ms); }),
};

type Mic = Pick<VirtualMicService, 'begin' | 'audio' | 'end' | 'cancel'>;

// 一句的第一块到达时开始一段，各块按序号送出，最后一块之后结束该段；虚拟麦克风未接受的句子，其余下的块不送出。
// 不在等待中的句子的块、格式不符的消息不处理；块的序号不匹配或采样不合格时该句作废，已开始的段取消。
// 已交出的声音比实际时间超前 LEAD_MS 以上时，下一块等到超前量不超过 LEAD_MS 才交出，后续句子随之等待。
// 媒体页部分发完一句才发下一句：一句的消息到达时，编号比它小且仍在等待的句子无法收齐，已开始的段就此结束
export function micFeed(mic: Mic, log: (text: string, level?: 'warn' | 'error') => void, timing: MicTiming = TIMING): MicFeed {
  const waiting = new Map<number, number>();   // 句子编号 → 下一块的序号
  let chain = Promise.resolve();               // 各块依次处理
  let heard = 0;                               // 媒体页部分发回过消息的句子中的最大编号
  let closed = false;
  let runStart = 0;                            // 本轮第一块交出的时刻
  let runMs = 0;                               // 本轮已交出声音的时长(毫秒)

  const drop = (seq: number, next: number, why: string): void => {
    waiting.delete(seq);
    if (next > 0) mic.cancel(seq);
    log(`sentence ${seq} dropped: ${why}`, 'warn');
  };

  // 编号小于 seq 且仍在等待的句子不再等待：已开始的段结束(已交出的仍播放完毕)，各记一行日志
  const abandon = (seq: number): void => {
    for (const [old, next] of [...waiting]) {
      if (old >= seq) continue;
      waiting.delete(old);
      if (next > 0) mic.end(old);
      log(next > 0 ? `sentence ${old} ended early: the rest of it did not arrive` : `sentence ${old} dropped: no samples arrived`, 'warn');
    }
  };

  // 等待至已交出的声音比实际时间超前不超过 LEAD_MS；已交出的声音按实际时间已播放完毕时，本轮从当前时刻重新计算
  async function pace(): Promise<void> {
    for (;;) {
      const now = timing.now();
      if (now - runStart >= runMs) {
        runStart = now;
        runMs = 0;
        return;
      }
      const over = runMs - (now - runStart) - LEAD_MS;
      if (over <= 0 || closed) return;
      await timing.sleep(over);
    }
  }

  async function take(seq: number, index: unknown, last: unknown, raw: unknown): Promise<void> {
    const next = waiting.get(seq);
    if (closed || next === undefined) return;
    abandon(seq);
    const pcm = frameBytes(raw);
    if (index !== next) return drop(seq, next, 'chunks out of order');
    if (typeof last !== 'boolean' || !pcm || pcm.length === 0 || pcm.length > MIC_CHUNK_BYTES || pcm.length % 2 !== 0) return drop(seq, next, 'not PCM');
    await pace();
    if (closed || waiting.get(seq) !== next) return;
    if (next === 0 && !await mic.begin(seq, MIC)) {
      waiting.delete(seq);
      return log(`sentence ${seq} dropped: the virtual microphone did not take it`, 'warn');
    }
    if (closed) return;
    mic.audio(seq, pcm);
    runMs += durationMs(pcm);
    if (last) {
      mic.end(seq);
      waiting.delete(seq);
    } else {
      waiting.set(seq, next + 1);
    }
  }

  // 解码失败的一句：不再等待其采样
  const failed = (seq: number): void => {
    if (closed || !waiting.has(seq)) return;
    abandon(seq);
    waiting.delete(seq);
  };

  return {
    // 发回过消息的句子不在此处清除：其块正在排队等待交出
    expect(seq) {
      waiting.set(seq, 0);
      for (const old of [...waiting.keys()]) {
        if (old > heard && old <= seq - KEEP) waiting.delete(old);
      }
    },
    receive(data) {
      if (closed || !isObject(data)) return;
      const { seq, index, last, pcm } = data;
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) return;
      if (waiting.has(seq)) heard = Math.max(heard, seq);
      if (data['failed'] === true) {
        chain = chain.then(() => failed(seq));
        return;
      }
      chain = chain.then(() => take(seq, index, last, pcm)).catch((e: unknown) => log(`virtual microphone failed: ${errorText(e)}`, 'error'));
    },
    // 核心在麦克风断开时已丢弃已交出的声音，此处不再取消；节拍从头计算
    lost() {
      if (closed || waiting.size === 0) return;
      log(`${waiting.size} sentence(s) dropped: the virtual microphone stopped`, 'warn');
      waiting.clear();
      runStart = 0;
      runMs = 0;
    },
    close() {
      closed = true;
    },
  };
}

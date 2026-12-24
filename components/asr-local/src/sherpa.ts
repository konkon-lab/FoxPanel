// 识别引擎的实现：用 sherpa-onnx 的原生库加载模型。仅在工作线程中使用(加载模型和解码均会阻塞线程)。

import type sherpaModule from 'sherpa-onnx-node';
import path from 'node:path';
import { fileAt } from '../../_shared/model-library.ts';
import { ASR_SAMPLE_RATE } from '../../_shared/pcm.ts';
import type { Engine, Segmenter, Streamer, Transcriber } from './engine.ts';
import { History } from './history.ts';
import { LARGE, LARGE_TOKENIZER, STREAMING, VAD, WHOLE, type Tier } from './models.ts';

const FEATURE_DIM = 80;            // 模型所需的特征维数
const PROVIDER = 'cpu';            // 仅在处理器上运行
const SILENCE_BEFORE_SEC = 2.4;    // 尚未输出文字时，静音达到该时长视为一句结束(秒)
const SILENCE_AFTER_SEC = 0.8;     // 已输出文字后，静音达到该时长视为一句结束(秒)
const SENTENCE_MAX_SEC = 20;       // 单句最大时长(秒)，达到后强制断句
const TAIL_SEC = 0.6;              // 音频结束时追加的静音(秒)，用于完成末尾文字的解码
const VAD_THRESHOLD = 0.5;         // 断句：人声概率超过该值时判定为正在说话
const VAD_SILENCE_SEC = 0.5;       // 断句：静音达到该时长视为一句结束(秒)
const VAD_SPEECH_SEC = 0.25;       // 断句：人声短于该时长时不视为一句(秒)
const VAD_WINDOW = 512;            // 断句模型每次看的采样数
const VAD_BUFFER_SEC = 60;         // 断句缓冲区保留音频的最大时长(秒)
const WHOLE_LANGUAGE = 'zh';       // 整句模型按普通话识别

const LEAD_SAMPLES = Math.round(ASR_SAMPLE_RATE * 0.3);   // 断句切出的语句向前额外包含的采样数(0.3 秒)
const HISTORY_EXTRA_SEC = 5;       // 保留的音频时长超出单句上限的秒数

const featConfig = { sampleRate: ASR_SAMPLE_RATE, featureDim: FEATURE_DIM };

// sherpa-onnx-node 模块(工作线程按程序给的地址加载)
export type Sherpa = typeof sherpaModule;

function streamerOf(sherpa: Sherpa, dir: string, threads: number): Streamer {
  const rec = new sherpa.OnlineRecognizer({
    featConfig,
    modelConfig: {
      transducer: { encoder: fileAt(dir, STREAMING.encoder), decoder: fileAt(dir, STREAMING.decoder), joiner: fileAt(dir, STREAMING.joiner) },
      tokens: fileAt(dir, STREAMING.tokens), numThreads: threads, provider: PROVIDER, debug: 0,
    },
    decodingMethod: 'greedy_search',
    enableEndpoint: 1,
    rule1MinTrailingSilence: SILENCE_BEFORE_SEC,
    rule2MinTrailingSilence: SILENCE_AFTER_SEC,
    rule3MinUtteranceLength: SENTENCE_MAX_SEC,
  });
  let stream = rec.createStream();
  const accept = (samples: Float32Array): void => {
    stream.acceptWaveform({ samples, sampleRate: ASR_SAMPLE_RATE });
    while (rec.isReady(stream)) rec.decode(stream);
  };
  return {
    accept,
    text: () => rec.getResult(stream).text.trim(),
    endpoint: () => rec.isEndpoint(stream),
    finish: () => accept(new Float32Array(Math.round(ASR_SAMPLE_RATE * TAIL_SEC))),
    // 每句使用新的识别流：同一流重置后模型仍保留上一句的上下文，相同音频会识别出不同文字
    reset: () => { stream = rec.createStream(); },
  };
}

function segmenterOf(sherpa: Sherpa, dir: string): Segmenter {
  const vad = new sherpa.Vad({
    sileroVad: {
      model: fileAt(dir, VAD.model), threshold: VAD_THRESHOLD, minSilenceDuration: VAD_SILENCE_SEC, minSpeechDuration: VAD_SPEECH_SEC,
      windowSize: VAD_WINDOW, maxSpeechDuration: SENTENCE_MAX_SEC,
    },
    sampleRate: ASR_SAMPLE_RATE, numThreads: 1, provider: PROVIDER, debug: 0,
  }, VAD_BUFFER_SEC);
  const history = new History(Math.round(ASR_SAMPLE_RATE * (SENTENCE_MAX_SEC + HISTORY_EXTRA_SEC)));
  return {
    accept(samples) {
      history.push(samples);
      vad.acceptWaveform(samples);
    },
    take() {
      const out: Float32Array[] = [];
      while (!vad.isEmpty()) {
        // 采样复制到 JS 自有内存：Electron 不允许将原生库的内存用作缓冲区
        const { start, samples } = vad.front(false);
        vad.pop();
        // 断句给出的语句从人声已开始处起算：向前额外包含一小段，以保证句首文字完整
        out.push(history.slice(Math.max(0, start - LEAD_SAMPLES), start + samples.length) ?? samples);
      }
      return out;
    },
    speaking: () => vad.isDetected(),
    flush: () => vad.flush(),
    reset() {
      vad.reset();
      history.reset();
    },
  };
}

function transcriberOf(sherpa: Sherpa, dir: string, threads: number): Transcriber {
  const rec = new sherpa.OfflineRecognizer({
    featConfig,
    modelConfig: {
      senseVoice: { model: fileAt(dir, WHOLE.model), language: WHOLE_LANGUAGE, useInverseTextNormalization: 1 },
      tokens: fileAt(dir, WHOLE.tokens), numThreads: threads, provider: PROVIDER, debug: 0,
    },
  });
  return transcriberOver(rec);
}

// 以语言模型解码的整句模型；itn 开着才带标点
function largeTranscriberOf(sherpa: Sherpa, dir: string, threads: number): Transcriber {
  const rec = new sherpa.OfflineRecognizer({
    featConfig,
    modelConfig: {
      funasrNano: {
        encoderAdaptor: fileAt(dir, LARGE.encoderAdaptor), llm: fileAt(dir, LARGE.llm), embedding: fileAt(dir, LARGE.embedding),
        tokenizer: path.join(dir, ...LARGE_TOKENIZER.split('/')), itn: 1,
      },
      tokens: '', numThreads: threads, provider: PROVIDER, debug: 0,
    },
  });
  return transcriberOver(rec);
}

function transcriberOver(rec: InstanceType<Sherpa['OfflineRecognizer']>): Transcriber {
  return {
    transcribe(samples) {
      const stream = rec.createStream();
      stream.acceptWaveform({ samples, sampleRate: ASR_SAMPLE_RATE });
      rec.decode(stream);
      return rec.getResult(stream).text;
    },
  };
}

// 加载一档要的模型；dir 是模型文件夹，threads 是识别用的线程数。文件缺了、坏了时抛出异常
export function loadEngine(sherpa: Sherpa, dir: string, tier: Tier, threads: number): Engine {
  const streamer = streamerOf(sherpa, dir, threads);
  if (tier === 'instant') return { streamer, whole: null };
  const transcriber = tier === 'best' ? largeTranscriberOf(sherpa, dir, threads) : transcriberOf(sherpa, dir, threads);
  return { streamer, whole: { segmenter: segmenterOf(sherpa, dir), transcriber } };
}

// 合成引擎的实现：经 koffi 调 vendor/tts/qwen.dll(qwen.h 的 C 接口，第 6 版)。
// 引擎在自有线程中计算并回调，回调需等待 JS 返回，因此需等待的调用均使用 koffi 异步调用，避免阻塞 JS 线程。

import koffi from 'koffi';
import { loadLib, proto, struct } from '../../_shared/ffi.ts';
import type { Line, LoadModel, Timbre } from './engine.ts';
import type { Language } from './text.ts';
import { concat } from './wav.ts';

const ABI = 6;                       // qwen.h 的结构体版本
const PATCH = ' patch 1';            // 打过补丁的引擎的版本号末尾(scripts/vendor-tts.engine.patch)
const STACK = 8 * 1024 * 1024;       // 异步调用的栈(字节)：koffi 默认的 128 KB 不足以完成显卡驱动初始化
const LOG_ERROR = 3;                 // 引擎日志的级别：错误
const AVX2 = 40;                     // PF_AVX2_INSTRUCTIONS_AVAILABLE：引擎用到的处理器指令

// 语言标签 → 引擎认的语言名
const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  zh: 'chinese', ja: 'japanese', en: 'english', ko: 'korean', de: 'german', fr: 'french', ru: 'russian', pt: 'portuguese', es: 'spanish', it: 'italian',
};

// koffi 的栈大小只能在进程加载第一个库之前改：本组件调用原生库的文件(本文件和 gpu.ts)都在导入这个文件之后才加载库。
// 组件在进程里重新加载时已经改过
if ((koffi.config().async_stack_size ?? 0) < STACK) koffi.config({ async_stack_size: STACK });

const CHUNK = 'bool FoxQwenChunk(const float *samples, int count, void *data)';
const LOG = 'void FoxQwenLog(int level, const char *text, void *data)';

// 引擎函数；需等待引擎线程返回的均采用异步调用
interface Native {
  load(params: object): Promise<bigint | null>;
  free(handle: bigint): Promise<void>;
  say(handle: bigint, params: object): Promise<number>;
  timbre(handle: bigint, samples: Float32Array, out: object): Promise<number>;
  freeTimbre(out: object): void;
  loadDefaults(): Record<string, unknown>;
  sayDefaults(): Record<string, unknown>;
  lastError(): string;   // 引擎日志中最近一条错误，读取后清空
}

type Callback<T> = (error: Error | null, result: T) => void;
interface Func {
  (...args: unknown[]): unknown;
  async(...args: unknown[]): void;
}

// koffi 的异步调用 → promise
function later<T>(fn: unknown, ...args: unknown[]): Promise<T> {
  return new Promise((resolve, reject) => {
    const done: Callback<T> = (e, result) => { if (e) reject(e); else resolve(result); };
    (fn as Func).async(...args, done);
  });
}

// 复制 count 个数值：Electron 不允许以原生内存作缓冲区
const floats = (pointer: unknown, count: number): Float32Array => new Float32Array(koffi.decode(pointer, koffi.array('float', count, 'Typed')) as Float32Array);
const ints = (pointer: unknown, count: number): Int32Array => new Int32Array(koffi.decode(pointer, koffi.array('int32_t', count, 'Typed')) as Int32Array);

// 引擎的日志回调注册后始终有效，因此每个 dll 仅绑定一次
const bound = new Map<string, Native>();
function bind(dll: string): Native {
  let native = bound.get(dll);
  if (!native) bound.set(dll, native = bindNew(dll));
  return native;
}

function bindNew(dll: string): Native {
  const Chunk = proto(CHUNK);
  const Log = proto(LOG);
  const LoadParams = struct('FoxQwenLoad', {
    abi_version: 'int', talker_path: 'const char *', codec_path: 'const char *', use_fa: 'bool', clamp_fp16: 'bool',
    max_batch: 'int', codec_chunk_sec: 'float', device: 'const char *',
  });
  const SayParams = struct('FoxQwenSay', {
    abi_version: 'int', text: 'const char *', lang: 'const char *', instruct: 'const char *', speaker: 'const char *',
    ref_audio_24k: 'void *', ref_n_samples: 'int', ref_text: 'const char *',
    seed: 'int64_t', max_new_tokens: 'int', temperature: 'float', top_k: 'int', top_p: 'float', repetition_penalty: 'float',
    subtalker_temperature: 'float', subtalker_top_k: 'int', subtalker_top_p: 'float',
    dump_dir: 'const char *', cancel: 'void *', cancel_user_data: 'void *', on_chunk: koffi.pointer(Chunk), on_chunk_user_data: 'void *',
    ref_spk_emb: 'const float *', ref_spk_dim: 'int', ref_codes: 'const int32_t *', ref_T: 'int',
  });
  const TimbreOut = struct('FoxQwenTimbre', { ref_spk_emb: 'void *', ref_spk_dim: 'int', ref_codes: 'void *', ref_T: 'int', num_codebooks: 'int' });

  if (!loadLib('kernel32.dll').func('IsProcessorFeaturePresent', 'int', ['uint32_t'])(AVX2)) throw new Error('this processor has no AVX2');
  const lib = loadLib(dll);
  const version = lib.func('qt_version', 'const char *', [])() as string;
  if (!version.endsWith(PATCH)) throw new Error(`${dll} is ${version}, not the engine this component needs`);

  let error = '';
  const onLog = koffi.register((level: number, text: string) => { if (level >= LOG_ERROR) error = text; }, koffi.pointer(Log));
  lib.func('qt_log_set', 'void', [koffi.pointer(Log), 'void *'])(onLog, null);

  const load = lib.func('qt_init', 'void *', [koffi.pointer(LoadParams)]);
  const free = lib.func('qt_free', 'void', ['void *']);
  const say = lib.func('qt_synthesize', 'int', ['void *', koffi.pointer(SayParams), 'void *']);
  const timbre = lib.func('qt_extract_voice_ref', 'int', ['void *', 'const float *', 'int', koffi.inout(koffi.pointer(TimbreOut))]);
  const freeTimbre = lib.func('qt_voice_ref_free', 'void', [koffi.inout(koffi.pointer(TimbreOut))]);
  const defaults = (name: string, type: unknown) => {
    const fn = lib.func(name, 'void', [koffi.out(koffi.pointer(type as ReturnType<typeof struct>))]);
    return (): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      fn(out);
      if (out['abi_version'] !== ABI) throw new Error(`the engine has interface version ${String(out['abi_version'])}, not ${ABI}`);
      return out;
    };
  };
  return {
    load: params => later(load, params),
    free: handle => later(free, handle),
    say: (handle, params) => later(say, handle, params, null),
    timbre: (handle, samples, out) => later(timbre, handle, samples, samples.length, out),
    freeTimbre: out => { freeTimbre(out); },
    loadDefaults: defaults('qt_init_default_params', LoadParams),
    sayDefaults: defaults('qt_tts_default_params', SayParams),
    lastError() {
      const text = error;
      error = '';
      return text;
    },
  };
}

// 参考音频相关参数
const reference = (v: Timbre): object => ({ ref_spk_emb: v.speaker, ref_spk_dim: v.speaker.length, ref_codes: v.codes, ref_T: v.frames, ref_text: v.text });

// 引擎：dll 是 qwen.dll 的路径。第一次加载模型时才加载它；文件缺失或不是打过补丁的版本时，模型加载失败
export function qwen(dll: string): LoadModel {
  return async (talker, codec) => {
    const n = bind(dll);
    const handle = await n.load({ ...n.loadDefaults(), talker_path: talker, codec_path: codec });
    if (!handle) throw new Error(n.lastError() || 'the engine did not start');
    const failed = (code: number): Error => new Error(n.lastError() || `the engine returned ${code}`);
    return {
      async say(line: Line) {
        const parts: Float32Array[] = [];
        const onChunk = koffi.register((pointer: unknown, count: number) => {
          parts.push(floats(pointer, count));
          return line.onAudio();
        }, koffi.pointer(proto(CHUNK)));
        try {
          const code = await n.say(handle, {
            ...n.sayDefaults(), text: line.text, lang: LANGUAGE_NAMES[line.language], seed: line.seed, max_new_tokens: line.frames, on_chunk: onChunk,
            ...(typeof line.voice === 'string' ? { instruct: line.voice } : reference(line.voice)),
          });
          if (code !== 0) throw failed(code);
        } finally {
          koffi.unregister(onChunk);
        }
        return concat(parts);
      },
      async timbre(samples, text) {
        const out = { ref_spk_emb: null, ref_spk_dim: 0, ref_codes: null, ref_T: 0, num_codebooks: 0 };
        const code = await n.timbre(handle, samples, out);
        if (code !== 0) throw failed(code);
        try {
          return { speaker: floats(out.ref_spk_emb, out.ref_spk_dim), codes: ints(out.ref_codes, out.ref_T * out.num_codebooks), frames: out.ref_T, codebooks: out.num_codebooks, text };
        } finally {
          n.freeTimbre(out);
        }
      },
      close: () => n.free(handle),
    };
  };
}

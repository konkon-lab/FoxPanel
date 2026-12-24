// 在显卡上加载模型和合成：加载前核对剩余显存，加载后预热；合成时降低自身的显卡调度优先级，优先保障其他程序。
// 何时加载和释放由调度决定(components/_shared/model-runner.ts)。

import type { Line, LoadModel, Model, Timbre } from './engine.ts';
import type { Gpu } from './gpu.ts';

const STUCK_MS = 1000;           // 使用显卡期间超过此时长无进展时取消降低优先级，直至当前步骤完成(毫秒)
const WATCH_MS = 100;            // 使用显卡期间的检查间隔(毫秒)
const SPARE = 512 * 1024 ** 2;   // 加载模型后需保留的最小显存(字节)
const LOW = 256 * 1024 ** 2;     // 模型已加载且空闲时，剩余显存低于此值即释放模型(字节)

// 供任务使用的模型：合成语句，从参考音频提取音色
export interface Speaker {
  say(line: Omit<Line, 'onAudio'>): Promise<Float32Array>;
  timbre(samples: Float32Array, text: string): Promise<Timbre>;
}

// 一组模型怎么加载
export interface Plan {
  talker: string;   // 两个模型文件的路径
  codec: string;
  memory: number;   // 加载后用多少显存(字节)：权重、缓存和计算用的缓冲
  warm(speaker: Speaker): Promise<void>;   // 加载完成后预热合成一句：使驱动编译着色器，并检查能否正常发声
}

// 剩余显存不足以加载模型；free、need 分别为剩余和所需字节数
export class LowMemory extends Error {
  readonly free: number;
  readonly need: number;

  constructor(free: number, need: number) {
    const gb = (n: number): string => (n / 1024 ** 3).toFixed(1);
    super(`not enough GPU memory: ${gb(free)} GB free, ${gb(need)} GB needed`);
    this.free = free;
    this.need = need;
  }
}

// 执行使用显卡的一步；交给 work 的 moved 在有进展时调用
type Use = <T>(work: (moved: () => void) => Promise<T>) => Promise<T>;

// 不改变优先级
const plainly: Use = work => work(() => undefined);

// 默认降低优先级让渡其他程序；显卡占满且长时间无进展时暂停让渡，当前步骤完成后恢复
const yielding = (gpu: Gpu): Use => async work => {
  let last = Date.now();
  let pushing = false;
  const watch = setInterval(() => {
    if (pushing || Date.now() - last < STUCK_MS) return;
    pushing = true;
    gpu.yield(false);
  }, WATCH_MS);
  try {
    return await work(() => { last = Date.now(); });
  } finally {
    clearInterval(watch);
    if (pushing) gpu.yield(true);
  }
};

// 模型的两项操作均经 use 使用显卡；signal 中止后不再开始，进行中的合成停止，均以其原因失败
function speakerOf(model: Model, use: Use, signal: AbortSignal): Speaker {
  return {
    async say(line) {
      signal.throwIfAborted();
      try {
        return await use(moved => model.say({ ...line, onAudio: () => { moved(); return !signal.aborted; } }));
      } catch (e) {
        signal.throwIfAborted();
        throw e;
      }
    },
    async timbre(samples, text) {
      signal.throwIfAborted();
      return use(() => model.timbre(samples, text));
    },
  };
}

// 任务使用的模型：使用显卡时让渡其他程序
export const sharedSpeaker = (model: Model, gpu: Gpu, signal: AbortSignal): Speaker => speakerOf(model, yielding(gpu), signal);

// 按 plan 加载一组模型并预热，预热失败时释放；剩余显存不足(包括没有专用显存)时抛出 LowMemory，无法读取显存时不核对。
// 加载和预热期间不降低优先级：显卡被占满时加载将无法完成。signal 中止时预热停止
export async function loadModel(load: LoadModel, gpu: Gpu, plan: Plan, signal: AbortSignal): Promise<Model> {
  const m = gpu.memory();
  const need = plan.memory + SPARE;
  if (m && m.total - m.used < need) throw new LowMemory(m.total - m.used, need);
  gpu.yield(false);
  try {
    const model = await load(plan.talker, plan.codec);
    try {
      await plan.warm(speakerOf(model, plainly, signal));
    } catch (e) {
      await model.close();
      throw e;
    }
    return model;
  } finally {
    gpu.yield(true);
  }
}

// 模型已加载且空闲时提前释放的原因：显存即将被其他程序耗尽；不必释放时为 null
export function runningOut(gpu: Gpu): string | null {
  const m = gpu.memory();
  return m && m.total - m.used < LOW ? 'GPU memory is running out' : null;
}

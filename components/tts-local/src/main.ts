// 本地的合成服务(主进程部分)：登记成远程服务 synthesizer，由语音合成组件选用；模型经原生库 vendor/tts/qwen.dll 跑在显卡上。
// 音色由音色设计模型按描述生成参考音频并保存，合成时由说话模型依据该参考音频发声，因此每句均为同一人声。
// 同时负责模型文件的下载和删除、音色的设计和存取；界面在主窗口部分，试听在媒体页部分。

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locale, MainContext, StatusItem, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import { downloadFault } from '../../_shared/download-fault.ts';
import { fileAt, freeSpace, Library } from '../../_shared/model-library.ts';
import { ModelRunner, type ModelPack } from '../../_shared/model-runner.ts';
import { serveSynthesizer } from '../../_shared/speech.ts';
import { errorText, isObject } from '../../_shared/util.ts';
import { AUDIO, DESIGN, KEEP, MODELS, PLAY, PLAYED, VOICE } from './channels.ts';
import { Design } from './design.ts';
import type { Line, LoadModel, Model, Timbre } from './engine.ts';
import { windowsGpu, type Gpu } from './gpu.ts';
import { modelsOf, packsOf } from './models.ts';
import { qwen } from './qwen.ts';
import { loadModel, LowMemory, runningOut, sharedSpeaker, type Plan, type Speaker } from './speaker.ts';
import {
  DESCRIPTION_CHARS, isPack, PACKS, readPlaying, SIZES, TAKES,
  type LocalState, type MemoryFault, type Pack, type Playing, type Size, type Voice,
} from './state.ts';
import { clean, framesFor, languageOf, languageSetting, pieces, readable, type Language } from './text.ts';
import { nameOf, Voices } from './voices.ts';
import { audible, concat, fromWav, level, toWav } from './wav.ts';

const GB = 1024 ** 3;
const MAX_CHARS = 500;             // 单次合成的最大字数
const SYNTHESIZE_MS = 40_000;      // 单句从接收到合成完成的时限(毫秒)，排队和加载模型都算在内；比语音合成组件等的时间短
const DESIGN_IDLE_MS = 2 * 60_000; // 音色设计模型空闲超过此时长后释放(毫秒)；说话模型的空闲时长由设置决定
const MAX_IDLE_MIN = 120;          // 设置中闲置时长的上限(分钟)
const DEFAULT_IDLE_MIN = 10;       // 闲置时长超出范围时采用的默认值(分钟)
const VOICE_KEY = 'voice';         // 组件数据里的键：选用的音色的 id
const ENGINE = ['vendor', 'tts', 'qwen.dll'];   // 引擎在程序目录里的位置

// 各组模型说最长的一段时用的显存(字节)：按实测峰值留有余量取值
const MEMORY: Readonly<Record<Pack, Readonly<Record<Size, number>>>> = {
  speak: { '1.7b': 2.9 * GB, '0.6b': 1.9 * GB },
  design: { '1.7b': 2.5 * GB, '0.6b': 2.5 * GB },
};

// 模型加载后的预热语句：篇幅较长，以便驱动编译各类着色器；亦作为音色设计模型合成时的描述
const WARM_TEXT = '你好，很高兴认识你，今天天气真不错。';
const WARM_VOICE = '年轻女性，声音自然。';

// 设计音色时合成的文本：保存后作为该音色的参考音频，按界面语言选择
const DESIGN_TEXT: Readonly<Record<Locale, string>> = {
  'zh-Hans': '大家好呀，很高兴认识你们。今天天气特别好，我们一起去看看新的地图，拍几张照片吧。',
  'zh-Hant': '大家好呀，很高興認識你們。今天天氣特別好，我們一起去看看新的地圖，拍幾張照片吧。',
  ja: 'みなさん、こんにちは。お会いできてうれしいです。今日はとても天気がいいので、一緒に新しいマップを見に行きましょう。',
  en: "Hi everyone, it's so nice to meet you. The weather is lovely today, so let's go and check out the new map together.",
  ko: '여러분 안녕하세요, 만나서 정말 반가워요. 오늘 날씨가 정말 좋으니까 같이 새로운 맵을 보러 가요.',
};

const STATUS_LABEL = { 'zh-Hans': '本地语音', 'zh-Hant': '本機語音', ja: 'ローカル音声', en: 'Local speech', ko: '로컬 음성' };

// 涉及原生库、网络、磁盘空间和时钟的依赖，测试时替换为模拟实现
export interface Deps {
  engine(dll: string): LoadModel;
  gpu(log: (text: string) => void): Gpu;
  fetch: typeof fetch;
  space(dir: string): Promise<number>;   // 该文件夹所在磁盘的剩余字节数
  presets: string;                       // 组件内置音色的文件夹
  deadline(): AbortSignal;               // 一句合成的时限：从收到这一句算起，到时中止
}

// 设置的收窄
export const sizeSetting = (raw: unknown): Size => SIZES.find(s => s === raw) ?? '1.7b';
export const idleSetting = (raw: unknown): number => (typeof raw === 'number' && raw >= 0 && raw <= MAX_IDLE_MIN ? raw : DEFAULT_IDLE_MIN) * 60_000;

// 设置里的模型文件夹：未填写时位于数据文件夹；不是完整路径时抛出异常，组件加载失败
export function folderSetting(raw: unknown, data: string): string {
  const chosen = typeof raw === 'string' ? raw.trim() : '';
  if (!chosen) return path.join(data, 'models');
  if (!path.isAbsolute(chosen)) throw new Error(`the model folder has to be a full path: ${chosen}`);
  return chosen;
}

// 加载、设计出错的原因 → 状态里的写法
export function memoryFault(e: Error | null): MemoryFault | null {
  if (!e) return null;
  return e instanceof LowMemory ? { kind: 'memory', free: e.free, need: e.need } : { kind: 'other', text: e.message };
}

// 合成一段；无声时更换随机种子重试一次，仍无声则报错
async function speakPiece(speaker: Speaker, text: string, language: Language, voice: Timbre): Promise<Float32Array> {
  for (let i = 0; i < 2; i++) {
    const samples = await speaker.say({ text, language, voice, frames: framesFor(text), seed: crypto.randomInt(2 ** 31) });
    if (audible(samples)) return samples;
  }
  throw new Error('no sound was produced');
}

export function localSynthesizer(deps: Deps): { name: string; apply(ctx: MainContext): void } {
  return {
    name: 'yanuo.tts-local',
    apply(ctx) {
      const size = sizeSetting(ctx.config['size']);
      const language = languageSetting(ctx.config['language']);
      const data = path.join(ctx.dataDir, 'tts-local');
      const folder = folderSetting(ctx.config['folder'], data);

      const voices = new Voices(deps.presets, data);
      const talker = modelsOf('speak', size).talker.sha256.slice(0, 16);   // 说话模型：提取的音色数据以该模型为键保存
      let picked = '';                        // 选用的音色，可能已被删除
      let playing: Playing | null = null;     // 当前试听的音频
      let serial = 0;                         // 最近交给媒体页的那一段的序号
      let closed = false;

      // 当前音色：已选用的音色；未选用或已删除时取第一个
      const current = (list: readonly Voice[]): string => (list.find(v => v.id === picked) ?? list[0])?.id ?? '';
      const voice = (): string => current(voices.list());

      // 音色数据；尚未提取时由说话模型从参考音频提取并保存
      const timbreOf = async (speaker: Speaker, id: string): Promise<Timbre> => {
        const sample = voices.sample(id);
        const had = voices.timbre(sample, talker);
        if (had) return had;
        const made = await speaker.timbre(fromWav(sample.wav), sample.text);
        voices.keepTimbre(sample, talker, made);
        return made;
      };

      const changed = (): void => {
        if (closed) return;
        ctx.state.set(state());
        ctx.status.set(status());
      };
      // 出错时记录一行日志；组件停用导致的中断不计为错误
      const failed = (what: string, e: unknown): void => {
        if (!closed) ctx.log(`${what}: ${errorText(e)}`, 'error');
      };
      const library = new Library({
        dir: folder, packs: packsOf(size), fetch: deps.fetch, space: deps.space, storage: ctx.storage, log: ctx.log, changed,
      });
      const engine = deps.engine(path.join(ctx.appDir, ...ENGINE));
      const gpu = deps.gpu(text => ctx.log(text, 'warn'));
      // 一组模型的调度参数；warmVoice 为预热语句使用的音色或描述
      const packOf = (pack: Pack, idleMs: number, warmVoice: (speaker: Speaker) => Promise<Line['voice']>): ModelPack<Model> => {
        const files = modelsOf(pack, size);
        const plan: Plan = {
          talker: fileAt(folder, files.talker), codec: fileAt(folder, files.codec), memory: MEMORY[pack][size],
          async warm(speaker) {
            const samples = await speaker.say({ text: WARM_TEXT, language: 'zh', voice: await warmVoice(speaker), frames: framesFor(WARM_TEXT), seed: 1 });
            if (!audible(samples)) throw new Error('no audio was produced on this GPU');
          },
        };
        return { name: `${pack} models`, idleMs, ready: () => library.ready(pack), load: closing => loadModel(engine, gpu, plan, closing) };
      };
      const models = new ModelRunner<Pack, Model>({
        packs: {
          speak: packOf('speak', idleSetting(ctx.config['idle']), speaker => timbreOf(speaker, voice())),
          design: packOf('design', DESIGN_IDLE_MS, () => Promise.resolve(WARM_VOICE)),
        },
        early: () => runningOut(gpu), log: ctx.log, changed,
      });

      const state = (): LocalState => {
        const list = voices.list();
        const { loading, fault } = models.state;
        return {
          size, packs: PACKS.map(pack => ({ pack, ...library.progress(pack) })), downloading: library.downloading, downloadFault: downloadFault(library.error),
          loading, engineFault: memoryFault(fault?.error ?? null), engineFaultPack: fault?.pack ?? null,
          voices: list, voice: current(list), designing: design.designing, takes: design.count, designFault: memoryFault(design.error), playing,
        };
      };

      // 状态栏项：下载进度；服务被使用时显示模型是否已加载
      const status = (): StatusItem | null => {
        if (library.downloading) {
          const { total, have } = library.progress(library.downloading);
          return { led: 'wait', label: STATUS_LABEL, value: `${Math.floor((100 * have) / total)}%` };
        }
        if (!serving.used) return null;
        if (models.state.loading) return { led: 'wait', label: STATUS_LABEL };
        return { led: models.state.pack === 'speak' ? 'ok' : 'idle', label: STATUS_LABEL };
      };

      // 使用一组模型执行任务，使用显卡时让渡其他程序；until 中止时任务以其原因失败
      const using = <T>(pack: Pack, job: (speaker: Speaker) => Promise<T>, until?: AbortSignal): Promise<T> =>
        models.run(pack, (model, signal) => job(sharedSpeaker(model, gpu, signal)), until);

      // 合成一句
      const synthesize = async (raw: string): Promise<SynthesizedAudio> => {
        if ([...raw].length > MAX_CHARS) throw new Error(`at most ${MAX_CHARS} chars per sentence`);
        const lang = language ?? languageOf(raw);
        const text = clean(raw, lang);
        if (!readable(text)) throw new Error('nothing to read');
        return using('speak', async speaker => {
          const timbre = await timbreOf(speaker, voice());
          const parts: Float32Array[] = [];
          for (const piece of pieces(text)) parts.push(await speakPiece(speaker, piece, lang, timbre));
          return { audio: toWav(concat(parts)), mime: 'audio/wav' };
        }, deps.deadline());
      };
      const serving = serveSynthesizer(ctx, synthesize);

      // 服务被使用且说话模型下载完整时预先加载，避免首句等待；无法加载的原因见状态和日志
      const prepare = (): void => {
        if (!serving.used || !library.ready('speak')) return;
        using('speak', async speaker => { await timbreOf(speaker, voice()); }).catch((e: unknown) => failed('cannot load the model', e));
      };

      // 试听：交由媒体页播放并附带本段序号；what 为 null 时停止当前播放
      const play = (what: Playing | null): void => {
        const take = what && 'take' in what ? design.sample(what.take) : undefined;
        const wav = !what ? null : 'voice' in what ? voices.sample(what.voice).wav : take ? toWav(take) : null;
        playing = wav ? what : null;
        ctx.bus.send(AUDIO, wav ? { serial: ++serial, wav } : null);
        changed();
      };

      const pick = async (id: string): Promise<void> => {
        picked = id;
        changed();
        await ctx.storage.set(VOICE_KEY, id);
      };

      // 设计音色：以音色设计模型用不同种子合成同一段文本 TAKES 次，有声的结果经响度调整后作为候选
      const design = new Design({
        voices, failed, changed,
        make: (description, text, each) => using('design', async speaker => {
          for (let i = 0; i < TAKES; i++) {
            const samples = await speaker.say({ text, language: languageOf(text), voice: description, frames: framesFor(text), seed: crypto.randomInt(2 ** 31) });
            if (audible(samples)) each(level(samples));
          }
        }),
      });

      const onModels = async (v: unknown): Promise<void> => {
        if (!isObject(v)) return;
        const { action, pack } = v;
        if (action === 'cancel') library.cancel();
        if (!isPack(pack)) return;
        if (action === 'download' && await library.download(pack)) prepare();
        if (action === 'remove') await models.vacate(pack,() => library.remove(pack));
      };

      const onKeep = async (v: unknown): Promise<void> => {
        const name = isObject(v) ? nameOf(v['name']) : null;
        const id = isObject(v) && typeof v['take'] === 'number' && name ? design.keep(v['take'], name) : null;
        if (id === null) return;
        await pick(id);
        prepare();
      };

      const onVoice = async (v: unknown): Promise<void> => {
        if (!isObject(v) || typeof v['id'] !== 'string') return;
        const id = v['id'];
        const name = nameOf(v['name']);
        if (v['action'] === 'use') {
          await pick(id);
          prepare();
        }
        if (v['action'] === 'rename' && name) voices.rename(id, name);
        if (v['action'] === 'remove') voices.remove(id);
        if (v['action'] !== 'use') changed();
      };

      const tell = (what: string, run: () => void | Promise<void>): void => {
        Promise.resolve().then(run).catch((e: unknown) => failed(`${what} failed`, e));
      };
      ctx.bus.on(MODELS, v => tell('models', () => onModels(v)));
      ctx.bus.on(DESIGN, v => {
        const description = isObject(v) && typeof v['description'] === 'string' ? [...v['description'].trim()].slice(0, DESCRIPTION_CHARS).join('') : '';
        if (!description) return;
        play(null);
        tell('design', () => design.start(description, DESIGN_TEXT[ctx.app.info.locale]));
      });
      ctx.bus.on(KEEP, v => tell('saving the voice', () => onKeep(v)));
      ctx.bus.on(VOICE, v => tell('voice', () => onVoice(v)));
      ctx.bus.on(PLAY, v => tell('playing', () => play(readPlaying(v))));
      // 仅当播放结束的是当前音频或媒体页已重新加载(null)时视为停止播放：上一段的结束通知可能晚于下一段的请求到达
      ctx.bus.on(PLAYED, v => {
        if (v !== null && v !== serial) return;
        playing = null;
        changed();
      });

      // 读取选用的音色；此后服务开始被使用时加载模型，不再被使用时释放(因闲置释放后不因其他变化重新加载)，
      // 读取音色期间已被使用的随即加载；继续下载上次卸载时未完成的模型组
      tell('starting', async () => {
        const stored = await ctx.storage.get(VOICE_KEY);
        if (typeof stored === 'string') picked = stored;
        if (closed) return;
        serving.watchUsed(used => {
          if (used) prepare();
          else models.release().catch((e: unknown) => failed('cannot unload the model', e));
          changed();
        });
        if (serving.used) prepare();
        changed();
        if (await library.resume()) prepare();
      });
      // 下载结束且模型释放后卸载才完成：重新加载时宿主在此之后加载新实例
      ctx.effect(() => async () => {
        closed = true;
        await Promise.all([
          library.close(),
          models.close().catch((e: unknown) => ctx.log(`cannot unload the model: ${errorText(e)}`, 'error')),
        ]);
      });
    },
  };
}

export default localSynthesizer({
  engine: qwen,
  gpu: windowsGpu,
  fetch,
  space: freeSpace,
  presets: fileURLToPath(new URL('./voices/', import.meta.url)),
  deadline: () => AbortSignal.timeout(SYNTHESIZE_MS),
});

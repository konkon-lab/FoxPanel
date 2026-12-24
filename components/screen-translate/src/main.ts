// 截图翻译(主进程部分)：两只手柄框出画面的一块，截下那只眼的图像，在本机识别文字，交给所选的翻译服务翻译，
// 译文画在原文的位置上，结果也列在面板里。此处组装以下各部分：经 ctx.xr 的会话、截图流程、译文的悬浮层、
// 识别文字的工作线程、模型文件、翻译服务、总线频道和状态。

import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { unlessAborted } from '../../_shared/abortable.ts';
import type { Bitmap } from '../../_shared/bitmap.ts';
import { loadLib } from '../../_shared/ffi.ts';
import { fileAt, freeSpace, Library } from '../../_shared/model-library.ts';
import { ownName } from '../../_shared/own-name.ts';
import { readModelsOp } from '../../_shared/pack-state.ts';
import { chosenTranslator } from '../../_shared/translator-client.ts';
import { errorText } from '../../_shared/util.ts';
import { workerLink } from '../../_shared/worker-link.ts';
import { DRAWN, MODELS, OP, PROMPT, readDrawn, readOp, readPromptPatch, SHEET, SHEET_READY } from './channels.ts';
import { textPlane } from './depth.ts';
import { grab } from './grab.ts';
import { Layer, SHEET_FPS } from './layer.ts';
import { connect, type Link, type OcrPort } from './ocr-client.ts';
import { DICTS, MODELS_FOLDER, packsOf, READERS, RTL_PACKS, RUNTIME, type Pack } from './ocr-models.ts';
import type { Seen, Setup } from './ocr-protocol.ts';
import { cleanPrompt, DEFAULT_PROMPT, PROMPT_KEY, readPrompt } from './prompt.ts';
import { sampleName, SAMPLES_FOLDER, saveSample, type Sample } from './sample.ts';
import { Session } from './session.ts';
import { readSettings } from './settings.ts';
import { ReadTimeout, Shot } from './shot.ts';
import { isPack, type Shared } from './state.ts';

export const SHEET_ENTRY = 'canvas.js';   // 译文页在组件包里的入口
export const SHEET_KEY = 'result';        // 译文悬浮层的键
export const CACHE_SIZE = 200;            // 缓存的译文条数上限，相同原文不重复翻译
export const IDLE_MS = 5 * 60_000;        // 闲置超过该时长(毫秒)后工作线程释放模型

// 涉及原生库、工作线程、网络和磁盘的依赖项，测试中以模拟实现替代
export interface MountOptions {
  dir?: string;                             // 组件包的文件夹(worker.js 在里面)，不给时是这个文件所在的
  worker?: (setup: Setup) => Link;          // 起识别文字的工作线程，不给时起 worker.js
  koffi?: () => string;                     // 程序自带的 koffi 模块的地址，不给时照模块名找
  pin?: (dll: string) => void;              // 在本线程加载运行库并常驻；未提供时用 koffi 加载
  fetch?: typeof fetch;
  space?: (dir: string) => Promise<number>; // 这个文件夹所在的磁盘剩的字节数
}

export function mount(ctx: MainContext, options: MountOptions = {}): void {
  const dir = options.dir ?? path.dirname(fileURLToPath(import.meta.url));
  const log: MainContext['log'] = (text, level) => ctx.log(text, level);
  const modelDir = path.join(ctx.dataDir, ...MODELS_FOLDER);
  const runtime = path.join(ctx.appDir, ...RUNTIME);
  let settings = readSettings(ctx.config, ctx.app.info.locale);
  let prompt = DEFAULT_PROMPT;
  let edited = false;                     // 本次加载中提示词已修改：读取到的已保存提示词不予采用
  let closed = false;
  let port: OcrPort | null = null;        // 识别文字的工作线程；首次识别时启动
  const retired: Promise<void>[] = [];    // 已替换的各工作线程的结束过程
  let idle: NodeJS.Timeout | undefined;   // 到期后令工作线程释放模型
  let vacating: Promise<unknown> = Promise.resolve();   // 进行中的模型文件删除；没有时为已完成的 Promise
  let saving = Promise.resolve();         // 各份测距样本依次保存

  const provider = String(ctx.config['provider'] ?? '');   // 所选翻译服务的组件 id，空 = 未选用
  const translator = chosenTranslator(ctx, provider, CACHE_SIZE);

  const title = ownName(ctx);   // 状态栏项的名字
  // 识别引擎不能使用的原因；可使用时为 null
  const engineFault = (): string | null => {
    if (port && 'reason' in port.state) return port.state.reason;
    return fs.existsSync(runtime) ? null : `${runtime} is missing`;
  };
  const state = (): Shared => ({
    connected: session.connected,
    shot: shot.state,
    reader: settings.reader,
    library: library.state(),
    engineFault: engineFault(),
    prompt,
    promptIsDefault: prompt === DEFAULT_PROMPT,
    translator: {
      id: provider || null,
      name: ctx.app.info.components.find(c => c.id === provider)?.name ?? null,
      prompt: translator.state?.prompt ?? null,
    },
  });
  const changed = (): void => {
    if (closed) return;
    ctx.state.set(state());
    ctx.status.set(library.status(title));
  };
  // 出错的记一行日志；组件停用之后的不算出错
  const tell = (what: string, run: () => Promise<unknown>): void => {
    run().catch((e: unknown) => {
      if (!closed) log(`${what}: ${errorText(e)}`, 'error');
    });
  };

  const library = new Library<Pack>({
    dir: modelDir, packs: packsOf(), fetch: options.fetch ?? fetch, space: options.space ?? freeSpace, storage: ctx.storage, log, changed,
  });

  // 替换工作线程 used(仍为当前线程时)：其完成清理后退出，下次识别时启动新线程
  const retire = (used: OcrPort, why: string): void => {
    if (port !== used) return;
    port = null;
    log(`the recognition thread is replaced: ${why}`, 'warn');
    retired.push(used.stop().catch((e: unknown) => log(`cannot stop the recognition thread: ${errorText(e)}`, 'error')));
    changed();
  };

  // 使用设置中选定的模型组识别位图中的文字，识别前按设置处理位图；运行库缺失或该组模型未下载完整时返回失败，不改用其他模型组。
  // 加载完成之后出错或退出的工作线程改用新线程，加载时失败的不替换；识别超时的线程同样替换(可能已无响应)
  const read = (bitmap: Bitmap, signal: AbortSignal): Promise<Seen> => {
    const pack = settings.reader;
    if (!fs.existsSync(runtime)) return Promise.reject(new Error(`${runtime} is missing`));
    if (!library.ready(pack)) return Promise.reject(new Error(`the ${pack} models are not downloaded`));
    if (port?.state.kind === 'gone') retire(port, port.state.reason);
    if (!port) {
      // 本线程同样加载运行库并保持至进程结束：工作线程被终止时，其会话和线程池未释放，
      // 若运行库随该线程卸载，仍在运行的线程将失去代码
      try {
        (options.pin ?? loadLib)(runtime);
      } catch (e) {
        log(`cannot keep onnxruntime loaded: ${errorText(e)}`, 'warn');
      }
      const files = READERS[pack];
      const setup: Setup = {
        koffi: (options.koffi ?? (() => import.meta.resolve('koffi')))(),
        dll: runtime,
        reader: { det: fileAt(modelDir, files.det), rec: fileAt(modelDir, files.rec), dict: path.join(ctx.appDir, ...DICTS, files.dict), rtl: RTL_PACKS.includes(pack) },
        enhance: settings.enhance,
        threads: settings.threads,
        gpu: settings.gpu,
      };
      port = connect((options.worker ?? (s => workerLink(path.join(dir, 'worker.js'), s)))(setup), log, changed);
    }
    const used = port;
    clearTimeout(idle);
    const rest = (): void => {
      clearTimeout(idle);
      if (!closed) idle = setTimeout(() => tell('cannot unload the models', () => port?.unload() ?? Promise.resolve()), IDLE_MS);
    };
    const work = used.read(bitmap, signal);
    work.then(rest, (e: unknown) => {
      if (e instanceof ReadTimeout) retire(used, e.message);
      rest();
    });
    return work;
  };

  // 删除一组模型文件：已加载的模型占用文件，工作线程释放模型后再删除。各次删除依次进行
  const vacate = (pack: Pack): Promise<void> => {
    const done = vacating.then(async () => {
      await port?.unload();
      await library.remove(pack);
    });
    vacating = done.catch(() => undefined);
    return done;
  };

  // 等待各次删除完成，包括等待期间新加入的；signal 中止时按其原因失败。等到识别的时限说明工作线程没有释放模型，予以替换，删除随后继续
  const vacated = async (signal: AbortSignal): Promise<void> => {
    const used = port;
    let last: Promise<unknown>;
    try {
      do {
        last = vacating;
        await unlessAborted(last, signal);
      } while (last !== vacating);
    } catch (e) {
      if (used && e instanceof ReadTimeout) retire(used, e.message);
      throw e;
    }
  };

  // 保存一份测距样本；截图流程不等待它完成
  const keep = (sample: Sample): void => {
    const name = sampleName(new Date());
    saving = saving.then(() => saveSample(path.join(ctx.dataDir, ...SAMPLES_FOLDER), name, sample)).then(
      folder => log(`the images of both eyes are saved in ${folder}`),
      (e: unknown) => log(`cannot save the images of both eyes: ${errorText(e)}`, 'warn'),
    );
  };

  const layer = new Layer({
    now: () => performance.now(),
    log,
    key: SHEET_KEY,
    entry: SHEET_ENTRY,
    open: size => ctx.canvas.open(SHEET_ENTRY, { ...size, scale: 1, fps: SHEET_FPS }),
    send: sheet => ctx.bus.send(SHEET, sheet),
    display: () => settings.display,
    set: layers => session.layers('sheet', layers),
    state: () => session.layerState(SHEET_KEY),
  });

  const session: Session = new Session({
    xr: ctx.xr,
    log,
    blockInput: () => settings.blockInput,
    framing: () => settings.framing,
    changed,
    detach: reason => {
      shot.detached(reason);
      layer.detach();
    },
    gesture: event => {
      if (event.kind === 'show') shot.framing(true);
      else if (event.kind === 'hide') shot.framing(false);
      else if (event.kind === 'capture') shot.capture(event.rect);
    },
    moving: () => {
      const { pin, hideOnMove } = settings.display;
      if (hideOnMove && pin === 'world') shot.leave();
    },
    pull: () => {
      if (settings.display.triggerToggle && layer.live) shot.flip();
    },
    tick: () => {
      shot.tick();
      layer.tick();
    },
  });

  const after = (ms: number, run: () => void): (() => void) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  };
  const shot: Shot = new Shot({
    grab: (rect, signal) => grab({ eye: (eye, box) => session.eye(eye, box), head: () => session.headPose(), after, log }, settings.eye, rect, signal),
    // 删除模型文件期间不识别：否则待删除的模型会重新加载
    read: async (bitmap, signal) => {
      await vacated(signal);
      return read(bitmap, signal);
    },
    surface: async (grabbed, lines, rect) => {
      // 跟随视线的译文不贴合原文
      if (settings.display.pin === 'head') return null;
      const started = performance.now();
      try {
        if (!grabbed.pair) throw new Error('no image of the other eye from the same frame');
        const { rect: plane, meters, tilt, used, windows } = await textPlane(grabbed, grabbed.pair, lines, rect, () => setImmediate());
        log(`text is ${meters.toFixed(2)} m away, tilted ${tilt.toFixed(0)} deg: ${used} of ${windows} windows, ${Math.round(performance.now() - started)} ms`);
        return plane;
      } catch (e) {
        const reason = errorText(e);
        log(`cannot measure the distance to the text: ${reason}`, 'warn');
        if (settings.keepFailures && grabbed.pair) keep({ main: grabbed, pair: grabbed.pair, lines, rect, reason });
        return null;
      }
    },
    unavailable: () => translator.fault,
    // 提示词仅提供给状态中声明支持提示词的翻译服务
    translate: (text, target) => translator.translate(text, target, translator.state?.prompt ? prompt : ''),
    after,
    settings: () => settings,
    busy: rect => session.busy(rect),
    sheet: layer,
    publish: changed,
    log,
  });

  // 界面语言变化：随界面语言设定的目标语言同步更新；翻译服务名称依新的组件列表更新
  ctx.app.watch(info => {
    settings = readSettings(ctx.config, info.locale);
    changed();
  });
  translator.watch(changed);

  ctx.bus.on(OP, v => {
    if (readOp(v)) shot.clear();
  });
  ctx.bus.on(DRAWN, v => {
    const drawn = readDrawn(v);
    if (drawn) layer.drawn(drawn);
  });
  ctx.bus.on(SHEET_READY, () => layer.resend());
  ctx.bus.on(MODELS, v => {
    const op = readModelsOp(v, isPack);
    if (!op) return;
    if (op.action === 'cancel') library.cancel();
    else if (op.action === 'download') tell('download', () => library.download(op.pack));
    else tell('cannot delete the models', () => vacate(op.pack));
  });
  ctx.bus.on(PROMPT, v => {
    const patch = readPromptPatch(v);
    if (patch === undefined) return;
    const text = patch ? cleanPrompt(patch.text) : null;
    edited = true;
    prompt = text ?? DEFAULT_PROMPT;
    changed();
    tell('cannot save the prompt', () => (text === null ? ctx.storage.delete(PROMPT_KEY) : ctx.storage.set(PROMPT_KEY, text)));
  });

  tell('cannot read the prompt', async () => {
    const saved = readPrompt(await ctx.storage.get(PROMPT_KEY));
    if (closed || edited) return;
    prompt = saved;
    changed();
  });
  changed();
  tell('download', () => library.resume());
  session.start();

  // 下载和删除结束、工作线程退出(模型已释放)后卸载方告完成：重新加载时宿主在此之后加载新实例
  ctx.effect(() => async () => {
    closed = true;
    clearTimeout(idle);
    shot.stop();
    session.stop();
    layer.close();
    await Promise.all([library.close(), port?.stop(), vacating, saving, ...retired]);
  });
}

export default {
  name: 'yanuo.screen-translate',
  apply(ctx: MainContext): void {
    mount(ctx);
  },
};

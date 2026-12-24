// 本地的翻译服务(主进程部分)：登记成远程服务 translator，由翻译组件选用；模型在处理器上运行。
// 模型文件由用户在组件详情里下载，放在数据文件夹；未下载时仍进行登记，每次翻译均返回失败。

import path from 'node:path';
import type { MainContext, StatusItem } from '@konkon-lab/foxpanel-sdk';
import { downloadFault } from '../../_shared/download-fault.ts';
import { textWeight } from '../../_shared/language.ts';
import { fileAt, freeSpace, Library, type ModelFile } from '../../_shared/model-library.ts';
import { ModelRunner } from '../../_shared/model-runner.ts';
import { serveTranslator } from '../../_shared/translation.ts';
import { errorText, isObject } from '../../_shared/util.ts';
import { MODELS } from './channels.ts';
import type { LoadEngine } from './engine.ts';
import { llamaEngine } from './llama.ts';
import { MODEL, threadsOf } from './models.ts';
import { promptFor } from './prompt.ts';
import type { LocalState } from './state.ts';

const MAX_WEIGHT = 500;            // 单次翻译的工作量上限(见 textWeight)：250 个汉字或 500 个字母，空闲的处理器上可在时限内完成
const ANSWER_MS = 10_000;          // 单句从接收到翻译完成的时限(毫秒)，含排队和加载模型的时间
const IDLE_MS = 10 * 60_000;       // 闲置超过此时长后释放模型(毫秒)
const PACK = 'model';              // 唯一的一组模型文件
const STATUS_LABEL = { 'zh-Hans': '本地翻译', 'zh-Hant': '本機翻譯', ja: 'ローカル翻訳', en: 'Local translation', ko: '로컬 번역' };

// 涉及原生库、网络、磁盘空间和时钟的依赖，测试中替换为模拟实现
export interface Deps {
  load: LoadEngine;
  file: ModelFile;
  fetch: typeof fetch;
  space(dir: string): Promise<number>;   // 该文件夹所在磁盘的剩余字节数
  deadline(): AbortSignal;               // 一句翻译的时限：从收到这一句算起，到时中止
}

export function localTranslator(deps: Deps): { name: string; apply(ctx: MainContext): void } {
  return {
    name: 'yanuo.mt-local',
    apply(ctx) {
      const folder = path.join(ctx.dataDir, 'mt-local', 'models');
      const threads = threadsOf(ctx.config['threads']);
      let closed = false;

      const changed = (): void => {
        if (closed) return;
        ctx.state.set(state());
        ctx.status.set(status());
      };
      const library = new Library({
        dir: folder, packs: { [PACK]: [deps.file] }, fetch: deps.fetch, space: deps.space, storage: ctx.storage, log: ctx.log, changed,
      });
      const models = new ModelRunner({
        packs: {
          [PACK]: { name: 'translation model', idleMs: IDLE_MS, ready: () => library.ready(PACK), load: () => deps.load(fileAt(folder, deps.file), threads) },
        },
        log: ctx.log, changed,
      });

      const state = (): LocalState => ({
        ...library.progress(PACK), downloading: library.downloading !== null,
        downloadFault: downloadFault(library.error), engineFault: models.state.fault?.error.message ?? null,
      });

      // 状态栏的一项：下载的进度
      const status = (): StatusItem | null => {
        if (!library.downloading) return null;
        const { total, have } = library.progress(PACK);
        return { led: 'wait', label: STATUS_LABEL, value: `${Math.floor((100 * have) / total)}%` };
      };

      const translate = async (text: string, target: string): Promise<string> => {
        const chars = [...text].length;
        if (textWeight(text) > MAX_WEIGHT) throw new Error(`too long: at most ${MAX_WEIGHT / 2} CJK characters or ${MAX_WEIGHT} letters per sentence`);
        const prompt = promptFor(text, target);
        if (prompt === null) throw new Error(`unknown target language: ${target}`);
        try {
          const answer = (await models.run(PACK, (engine, signal) => engine.answer(prompt, signal), deps.deadline())).trim();
          ctx.log(`translated ${chars} chars to ${target}`);
          return answer;
        } catch (e) {
          if (!closed) ctx.log(`translation failed: ${errorText(e)}`, 'warn');
          throw e;
        }
      };
      const serving = serveTranslator(ctx, { prompt: false, translate });

      // 出错时记录一行日志；组件停用时未完成的任务不视为出错
      const tell = (what: string, run: () => Promise<unknown>): void => {
        run().catch((e: unknown) => {
          if (!closed) ctx.log(`${what}: ${errorText(e)}`, 'error');
        });
      };
      // 服务被使用且模型下载完整时预先加载，使首句无需等待
      const prepare = (): void => {
        if (serving.used && library.ready(PACK)) tell('cannot load the model', () => models.run(PACK, () => Promise.resolve()));
      };
      // 由未使用变为使用时加载，由使用变为未使用时释放；闲置释放后不因其他变化重新加载
      serving.watchUsed(used => {
        if (used) prepare();
        else tell('cannot unload the model', () => models.release());
      });

      // 下载完成且服务被使用时随即加载
      const fetched = (run: () => Promise<boolean>): void => tell('download', async () => {
        if (await run()) prepare();
      });
      ctx.bus.on(MODELS, v => {
        const action = isObject(v) ? v['action'] : undefined;
        if (action === 'cancel') library.cancel();
        if (action === 'download') fetched(() => library.download(PACK));
        if (action === 'remove') tell('cannot delete the model', () => models.vacate(PACK, () => library.remove(PACK)));
      });
      changed();
      fetched(() => library.resume());

      // 下载结束、模型释放后卸载方告完成：重新加载时宿主待此完成后再加载新实例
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

export default localTranslator({ load: llamaEngine, file: MODEL, fetch, space: freeSpace, deadline: () => AbortSignal.timeout(ANSWER_MS) });

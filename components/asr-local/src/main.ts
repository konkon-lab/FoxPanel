// 本地的识别服务(主进程部分)：登记成远程服务 recognizer，由语音输入组件选用。模型在工作线程里加载和识别。
// 模型文件由用户在组件详情里按档位下载，放在数据文件夹；设置中所选档位的文件齐全时起工作线程、将模型加载到内存，
// 组件启用期间持续占用，第一次识别不用等加载。文件不全时仍进行登记，每次识别均按失败返回。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MainContext, StatusItem } from '@konkon-lab/foxpanel-sdk';
import { downloadFault } from '../../_shared/download-fault.ts';
import { freeSpace, Library, type ModelFile } from '../../_shared/model-library.ts';
import { NOT_LISTENING, serveRecognizer } from '../../_shared/recognition.ts';
import { errorText } from '../../_shared/util.ts';
import { workerLink } from '../../_shared/worker-link.ts';
import { MODELS, readModels } from './channels.ts';
import { connect, type EnginePort, type Link } from './client.ts';
import { MODELS_FOLDER, PACKS, threadsOf, tierOf, TIERS, type Tier } from './models.ts';
import type { Setup } from './protocol.ts';
import type { LocalState } from './state.ts';

const STATUS_LABEL = { 'zh-Hans': '本地识别', 'zh-Hant': '本機辨識', ja: 'ローカル認識', en: 'Local recognition', ko: '로컬 인식' };

// 涉及网络、磁盘空间、线程和模块解析的依赖，测试中以模拟实现注入
export interface Deps {
  packs: Readonly<Record<Tier, readonly ModelFile[]>>;
  fetch: typeof fetch;
  space(dir: string): Promise<number>;             // 该文件夹所在磁盘的剩余字节数
  open(setup: Setup): Link;                         // 起工作线程
  runtime(): string;                                // 程序自带的 sherpa-onnx-node 模块的地址
}

export function localRecognizer(deps: Deps): { name: string; apply(ctx: MainContext): void } {
  return {
    name: 'yanuo.asr-local',
    apply(ctx) {
      const dir = path.join(ctx.dataDir, ...MODELS_FOLDER);
      const tier = tierOf(ctx.config['tier']);
      const threads = threadsOf(ctx.config['threads']);
      let closed = false;
      let port: EnginePort | null = null;             // 工作线程的调用端；所选档位的文件不全时为 null
      let removing = 0;                               // 排队中和进行中的删除，期间不起线程
      let removal: Promise<void> = Promise.resolve(); // 最近排入的一次删除

      const changed = (): void => {
        if (closed) return;
        ctx.state.set(state());
        ctx.status.set(status());
      };
      const library = new Library({ dir, packs: deps.packs, fetch: deps.fetch, space: deps.space, storage: ctx.storage, log: ctx.log, changed });

      const state = (): LocalState => ({
        tier, packs: TIERS.map(pack => ({ pack, ...library.progress(pack) })), downloading: library.downloading,
        downloadFault: downloadFault(library.error), engineFault: port?.fault ?? null,
      });

      // 状态栏的一项：下载的进度
      const status = (): StatusItem | null => {
        if (!library.downloading) return null;
        const { total, have } = library.progress(library.downloading);
        return { led: 'wait', label: STATUS_LABEL, value: `${Math.floor((100 * have) / total)}%` };
      };

      // 所选档位的文件齐全而线程未启动时启动线程
      const start = (): void => {
        if (closed || port || removing || !library.ready(tier)) return;
        port = connect(deps.open({ runtime: deps.runtime(), dir, tier, threads }), ctx.log, changed);
      };

      // 下载结束后尝试启动线程：别的档位包含所选档位的全部文件时，下载该档位同样使其齐全
      const fetched = async (run: () => Promise<boolean>): Promise<void> => {
        try {
          await run();
          start();
        } catch (e) {
          ctx.log(`download: ${errorText(e)}`, 'error');
        }
      };

      // 删除一个档位的文件，逐个进行。所选档位的文件由线程占用：进行中的识别按失败返回，线程退出后才删除
      const remove = async (pack: Tier): Promise<void> => {
        try {
          if (pack === tier && port) {
            const old = port;
            port = null;
            old.drop();
            await old.stop();
          }
          await library.remove(pack);
        } catch (e) {
          ctx.log(`cannot delete the models: ${errorText(e)}`, 'error');
        }
        removing--;
        start();
        changed();
      };

      serveRecognizer(ctx, hearing => {
        if (port) return port.listen(hearing);
        ctx.log(`cannot recognize: the models of the ${tier} mode are not downloaded`, 'warn');
        hearing.failed();
        return NOT_LISTENING;
      });
      ctx.bus.on(MODELS, v => {
        const op = readModels(v);
        if (op?.action === 'cancel') library.cancel();
        if (op?.action === 'download') void fetched(() => library.download(op.pack));
        if (op?.action === 'remove') {
          removing++;
          removal = removal.then(() => remove(op.pack));
        }
      });
      start();
      changed();
      void fetched(() => library.resume());

      // 下载结束、删除完成、工作线程退出(释放模型)后卸载才完成：重新加载时宿主待其完成后再启动新线程
      ctx.effect(() => async () => {
        closed = true;
        await Promise.all([library.close(), removal, port?.stop()]);
      });
    },
  };
}

export default localRecognizer({
  packs: PACKS,
  fetch,
  space: freeSpace,
  open: setup => workerLink(fileURLToPath(new URL('./worker.js', import.meta.url)), setup),
  runtime: () => import.meta.resolve('sherpa-onnx-node'),
});

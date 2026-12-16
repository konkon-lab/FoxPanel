// 本地的识别服务(主进程部分)：登记成远程服务 recognizer，由语音输入组件选用。模型在工作线程里加载和识别，
// 组件加载时就起工作线程、将设置中所选档位的模型加载到内存，组件启用期间持续占用，第一次识别不用等加载。
// 模型文件在程序目录的 vendor/asr；所选档位的文件不完整时不启动工作线程，每次识别均按失败返回。

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { NOT_LISTENING, serveRecognizer } from '../../_shared/recognition.ts';
import { workerLink } from '../../_shared/worker-link.ts';
import { connect, type EnginePort, type Link } from './client.ts';
import { missingFiles, MODELS_FOLDER, threadsOf, tierOf, type Tier, type VendorFile } from './models.ts';
import type { Setup } from './protocol.ts';

// 涉及磁盘、线程和模块解析的三项依赖，测试中以模拟实现注入
export interface Deps {
  missing(dir: string, tier: Tier): VendorFile[];  // 这一档缺的模型文件
  open(setup: Setup): Link;                         // 起工作线程
  runtime(): string;                                // 程序自带的 sherpa-onnx-node 模块的地址
}

export function localRecognizer(deps: Deps) {
  return {
    name: 'yanuo.asr-local',
    apply(ctx: MainContext) {
      const dir = path.join(ctx.appDir, ...MODELS_FOLDER);
      const tier = tierOf(ctx.config['tier']);
      const missing = deps.missing(dir, tier);
      let port: EnginePort | null = null;
      if (missing.length) ctx.log(`missing ${missing.length} model file(s) in vendor/asr, run npm run vendor:asr`, 'error');
      else port = connect(deps.open({ runtime: deps.runtime(), dir, tier, threads: threadsOf(ctx.config['threads']) }), ctx.log);

      serveRecognizer(ctx, hearing => {
        if (port) return port.listen(hearing);
        hearing.failed();
        return NOT_LISTENING;
      });
      // 工作线程退出(释放模型)后卸载才完成：重新加载时宿主待其完成后再启动新线程
      ctx.effect(() => () => port?.stop());
    },
  };
}

export default localRecognizer({
  missing: missingFiles,
  open: setup => workerLink(fileURLToPath(new URL('./worker.js', import.meta.url)), setup),
  runtime: () => import.meta.resolve('sherpa-onnx-node'),
});

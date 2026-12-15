// Nets 的实现：模型用 ONNX Runtime 加载，字典读文件；按路径缓存，unload 时全部释放，close 时连同运行库一并释放。
// 使用显卡时，模型无法在显卡上加载则改由处理器运行，原因仅报告一次；加载后运行时出错照常抛出。

import fs from 'node:fs';
import { errorText } from '../../_shared/util.ts';
import { dictOf } from './ocr-ctc.ts';
import type { Nets } from './ocr-engine.ts';
import type { Net, Runtime } from './ort.ts';

// gpu：模型在显卡上运行；noGpu 在显卡不可用、后续模型改由处理器运行时调用一次，并给出原因
export function netsOf(runtime: Runtime, threads: number, gpu: boolean, noGpu: (error: string) => void): Nets {
  const nets = new Map<string, Net>();
  const dicts = new Map<string, readonly string[]>();
  let usable = gpu;   // 显卡是否可用：某模型无法在显卡上加载后，后续加载的模型均使用处理器
  const open = (file: string): Net => {
    if (!usable) return runtime.open(file, threads, false);
    try {
      return runtime.open(file, threads, true);
    } catch (e) {
      // 处理器同样无法加载时属模型问题，抛出该错误，不将显卡判定为不可用
      const net = runtime.open(file, threads, false);
      usable = false;
      noGpu(errorText(e));
      return net;
    }
  };

  const unload = (): void => {
    for (const net of nets.values()) net.close();
    nets.clear();
    dicts.clear();
  };
  return {
    net(file) {
      let net = nets.get(file);
      if (!net) nets.set(file, net = open(file));
      return net;
    },
    dict(file) {
      let dict = dicts.get(file);
      if (!dict) dicts.set(file, dict = dictOf(fs.readFileSync(file, 'utf8')));
      return dict;
    },
    unload,
    // 全部会话释放后再释放运行库
    close() {
      unload();
      runtime.close();
    },
  };
}

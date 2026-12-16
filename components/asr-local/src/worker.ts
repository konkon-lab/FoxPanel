// 工作线程：加载原生库和模型，随后按主进程部分发送的消息执行识别。模型加载和解码均在此进行，不阻塞组件进程。

import { parentPort, workerData } from 'node:worker_threads';
import { errorText } from '../../_shared/util.ts';
import type { FromWorker, Setup, ToWorker } from './protocol.ts';
import { runsOf } from './runs.ts';
import { loadEngine, type Sherpa } from './sherpa.ts';

const port = parentPort;
if (!port) throw new Error('worker.ts must run in a worker thread');
const post = (m: FromWorker): void => port.postMessage(m);
const setup = workerData as Setup;

try {
  const started = performance.now();
  const runtime = await import(setup.runtime) as { default: Sherpa };
  const handle = runsOf(loadEngine(runtime.default, setup.dir, setup.tier, setup.threads), post, () => port.close());
  post({ kind: 'ready', ms: Math.round(performance.now() - started) });
  port.on('message', (m: ToWorker) => handle(m));
} catch (e) {
  post({ kind: 'broken', error: errorText(e) });
}

// 工作线程：加载 ONNX Runtime，之后照主进程部分发来的消息识别文字。模型的加载和运行均在此线程，不阻塞组件进程。
// 收到关闭请求时在本线程释放模型和运行库，随后不再接收消息，线程自行退出。

import { parentPort, type TransferListItem, workerData } from 'node:worker_threads';
import { errorText } from '../../_shared/util.ts';
import koffi from '../../_shared/worker-koffi.ts';
import { netsOf } from './ocr-onnx.ts';
import type { FromWorker, Setup, ToWorker } from './ocr-protocol.ts';
import { runsOf } from './ocr-runs.ts';
import { loadRuntime } from './ort.ts';

const port = parentPort;
if (!port) throw new Error('worker.ts must run in a worker thread');
const post = (m: FromWorker, transfer?: readonly TransferListItem[]): void => port.postMessage(m, transfer);
const setup = workerData as Setup;

try {
  const noGpu = (error: string): void => post({ kind: 'noGpu', error });
  const runtime = loadRuntime(koffi, setup.dll);
  const handle = runsOf(netsOf(runtime, setup.threads, setup.gpu, noGpu), setup.reader, setup.enhance, post, () => port.close());
  post({ kind: 'ready', version: runtime.version });
  port.on('message', (m: ToWorker) => handle(m));
} catch (e) {
  post({ kind: 'broken', error: errorText(e) });
}

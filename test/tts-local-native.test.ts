// 本地的合成服务的原生部分：显卡适配用真的系统库，引擎不在。单独一个文件：koffi 的设置在一个进程里只能改一次。
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import koffi from 'koffi';
import { windowsGpu } from '../components/tts-local/src/gpu.ts';
import { qwen } from '../components/tts-local/src/qwen.ts';

const SRC = path.resolve(import.meta.dirname, '..', 'components', 'tts-local', 'src');

test('调度顺序：引擎创建后读取显存、设置优先级，然后加载模型；引擎文件不在时加载模型失败，栈大小已经改好', async () => {
  const load = qwen(path.join(os.tmpdir(), 'foxpanel-no-such-engine.dll'));
  const logs: string[] = [];
  const gpu = windowsGpu(text => { logs.push(text); });
  const m = gpu.memory();
  if (m) assert.ok(m.used >= 0 && m.used <= m.total, JSON.stringify(m));
  else assert.match(logs.join('\n'), /^cannot read GPU memory/);
  gpu.yield(false);
  assert.equal(koffi.config().async_stack_size, 8 * 1024 * 1024);
  await assert.rejects(load('talker.gguf', 'codec.gguf'), (e: Error) => !/configuration/i.test(e.message));
  // 组件的入口文件变了、在进程里重新加载：两个文件各再求值一遍(栈大小已经改过、命名类型已经在了)不报错，读显存照常
  const [again, gpuAgain] = await Promise.all([
    import(`${pathToFileURL(path.join(SRC, 'qwen.ts')).href}?again`) as Promise<{ qwen: typeof qwen }>,
    import(`${pathToFileURL(path.join(SRC, 'gpu.ts')).href}?again`) as Promise<{ windowsGpu: typeof windowsGpu }>,
  ]);
  assert.equal(koffi.config().async_stack_size, 8 * 1024 * 1024);
  await assert.rejects(again.qwen(path.join(os.tmpdir(), 'foxpanel-no-such-engine.dll'))('talker.gguf', 'codec.gguf'), (e: Error) => !/configuration/i.test(e.message));
  const second = gpuAgain.windowsGpu(text => { logs.push(text); }).memory();
  assert.equal(second === null, m === null);
});

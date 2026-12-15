// 本地的合成服务的原生部分：显卡适配用真的系统库。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { windowsGpu } from '../components/tts-local/src/gpu.ts';

const SRC = path.resolve(import.meta.dirname, '..', 'components', 'tts-local', 'src');

test('显卡：读得到显存的占用，能设置调度优先级；组件在进程里重新加载后读显存照常', async () => {
  const logs: string[] = [];
  const gpu = windowsGpu(text => { logs.push(text); });
  const m = gpu.memory();
  if (m) assert.ok(m.total > 0 && m.used >= 0 && m.used <= m.total, JSON.stringify(m));
  assert.equal(typeof gpu.yield(false), 'boolean');
  const again = await (import(`${pathToFileURL(path.join(SRC, 'gpu.ts')).href}?again`) as Promise<{ windowsGpu: typeof windowsGpu }>);
  const second = again.windowsGpu(text => { logs.push(text); }).memory();
  assert.equal(second === null, m === null);
});

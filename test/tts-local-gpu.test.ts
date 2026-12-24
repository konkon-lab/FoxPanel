// 本地的合成服务读取显存、设置显卡调度优先级(components/tts-local/src/gpu.ts)：选用哪块显卡、没有专用显存、无法读取和无法设置时的结果和警告。
// 系统接口使用模拟实现；实际的系统库在 tts-local-native.test.ts 里调用。
import test from 'node:test';
import assert from 'node:assert/strict';
import { LowSpace } from '../components/_shared/fault.ts';
import { gpuOn, type GpuSystem } from '../components/tts-local/src/gpu.ts';
import { loadModel } from '../components/tts-local/src/speaker.ts';

const GB = 1024 ** 3;
const BIG = { total: 16 * GB, instance: 'luid_0x00000000_0x0000aaaa_' };
const SMALL = { total: GB / 8, instance: 'luid_0x00000000_0x0000bbbb_' };
const SOFTWARE = { total: 0, instance: 'luid_0x00000000_0x0000cccc_' };
const never = (): never => assert.fail('这里不调用');

// 两次加载共用一组系统接口，警告记入 logs
function gpusOn(system: Partial<GpuSystem>) {
  const logs: string[] = [];
  const make = gpuOn({ adapters: never, usage: never, priority: never, ...system });
  return { first: make(text => { logs.push(`一 ${text}`); }), second: make(text => { logs.push(`二 ${text}`); }), logs };
}

test('显存：取专用显存最大的显卡的总量和占用量，性能计数器查询只打开一次', () => {
  let opened = 0;
  let used = 4 * GB;
  const g = gpusOn({
    adapters: () => [SMALL, BIG, SOFTWARE],
    usage: () => {
      opened++;
      return () => new Map([[`${SMALL.instance}phys_0`, 1], [`${BIG.instance}phys_0`, used]]);
    },
  });
  assert.deepEqual(g.first.memory(), { total: 16 * GB, used: 4 * GB });
  used = 5 * GB;
  assert.deepEqual(g.second.memory(), { total: 16 * GB, used: 5 * GB });
  assert.deepEqual([opened, g.logs], [1, []]);
});

test('显存：各显卡均无专用显存时总量为 0，加载模型按显存不足失败，不记警告', async () => {
  for (const adapters of [[], [SOFTWARE]]) {
    const g = gpusOn({ adapters: () => adapters });
    assert.deepEqual(g.first.memory(), { total: 0, used: 0 });
    const plan = { talker: 'talker', codec: 'codec', memory: 2 * GB, warm: never };
    await assert.rejects(loadModel(never, g.first, plan, new AbortController().signal), (e: unknown) => e instanceof LowSpace && e.kind === 'memory' && e.free === 0 && e.need === 2.5 * GB);
    assert.deepEqual(g.logs, []);
  }
});

test('显存：无法枚举显卡、无法打开计数器、计数器里没有该显卡时为 null，警告写明原因和未检查显存，每个进程一次', () => {
  const failing = (text: string) => (): never => { throw new Error(text); };
  const cases: [Partial<GpuSystem>, string][] = [
    [{ adapters: failing('CreateDXGIFactory1 0x80004005') }, 'CreateDXGIFactory1 0x80004005'],
    [{ adapters: () => [BIG], usage: failing('PdhOpenQuery 0x1') }, 'PdhOpenQuery 0x1'],
    [{ adapters: () => [BIG], usage: () => () => new Map([[`${SMALL.instance}phys_0`, 1]]) }, `no usage counter for ${BIG.instance}`],
  ];
  for (const [system, why] of cases) {
    const g = gpusOn(system);
    assert.deepEqual([g.first.memory(), g.first.memory(), g.second.memory()], [null, null, null]);
    assert.deepEqual(g.logs, [`一 cannot read GPU memory, models are loaded without checking it: ${why}`]);
  }
});

test('优先级：设置成功时无警告；失败时每个进程记录一次警告，下一次仍尝试', () => {
  const set: boolean[] = [];
  let broken = false;
  const g = gpusOn({
    priority: () => on => {
      set.push(on);
      if (broken) throw new Error('denied');
    },
  });
  g.first.yield(true);
  assert.deepEqual(g.logs, []);
  broken = true;
  g.first.yield(false);
  g.first.yield(true);
  g.second.yield(false);
  assert.deepEqual([set, g.logs], [[true, false, true, false], ['一 cannot set the GPU scheduling priority: denied']]);
});

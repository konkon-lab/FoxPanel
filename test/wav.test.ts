// 单声道 16 位 PCM 与浮点采样的换算(components/_shared/wav.ts)；WAV 文件头的读写在 deepseek.test.ts、tts-local.test.ts。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromPcm, toPcm } from '../components/_shared/wav.ts';

test('PCM 转浮点采样：16 位小端，末尾不足一个采样的字节忽略；仅读取视图自身覆盖的区段', () => {
  const bytes = Uint8Array.of(9, 9, 0x00, 0x40, 0x00, 0x80, 0xff, 0x7f, 7);
  assert.deepEqual([...fromPcm(bytes.subarray(2))], [0.5, -1, 32767 / 32768]);
  assert.equal(fromPcm(new Uint8Array(0)).length, 0);
});

test('浮点采样转 PCM：低字节在前，-1 到 1 对应最小值到最大值，超出的截断至边界；换回浮点时误差小于两级', () => {
  assert.deepEqual([...toPcm(Float32Array.of(0, 1, -1, 0.5, 2, -2))], [0, 0, 0xff, 0x7f, 0x00, 0x80, 0x00, 0x40, 0xff, 0x7f, 0x00, 0x80]);
  const samples = Float32Array.from({ length: 201 }, (_, i) => (i - 100) / 100);
  fromPcm(toPcm(samples)).forEach((v, i) => assert.ok(Math.abs(v - (samples[i] ?? 0)) < 2 / 32768,`${v} ${samples[i]}`));
});

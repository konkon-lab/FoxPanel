import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeLost, FakeSnapGpu, testImage } from '../components/screen-translate/src/fake.ts';
import { cropBox, type EyeView, type Rect } from '../components/screen-translate/src/frame.ts';
import { Grab, GRAB_RETRY_MS, GRAB_TRIES, READ_MS, type GrabStep } from '../components/screen-translate/src/grab.ts';
import { IDENTITY } from '../components/_shared/openvr/mat.ts';
import { EYE_RIGHT } from '../components/_shared/openvr/structs.ts';

// ---------- 眼睛的姿态和取图 ----------

// 一次取图：假的显卡、手动走的时间；眼睛在原点朝 -Z 看，图像 200 × 200，矩形在正前方 0.5 米
function grabbing(patch: { view?: EyeView | null } = {}) {
  const gpu = new FakeSnapGpu();
  const clock = { now: 0 };
  const sizes: [number, number][] = [];
  const base: EyeView = { head: IDENTITY, pose: IDENTITY, frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 0, height: 0 };
  const rect: Rect = { center: [0, 0, -0.5], right: [1, 0, 0], up: [0, 1, 0], normal: [0, 0, 1], width: 0.4, height: 0.2 };
  const grab = new Grab({
    now: () => clock.now,
    gpu,
    view: (width, height) => {
      sizes.push([width, height]);
      return patch.view === undefined ? { ...base, width, height } : patch.view;
    },
  }, EYE_RIGHT, rect);
  return { gpu, clock, sizes, grab, rect, view: { ...base, width: 200, height: 200 } };
}
const PENDING: GrabStep = { kind: 'pending' };

test('取图：取得图像的帧计算裁剪区域并提交读回，读回完成后返回像素并释放图像', () => {
  const g = grabbing();
  assert.deepEqual(g.grab.step(), PENDING);
  const box = cropBox(g.view, g.rect);
  assert.deepEqual(box, { left: 52, top: 72, right: 148, bottom: 128 });
  assert.deepEqual([g.gpu.args('openEye'), g.sizes, g.gpu.images[0]?.reads, g.gpu.images[0]?.closed], [[[EYE_RIGHT]], [[200, 200]], [box], false]);
  const done = g.grab.step();
  assert.equal(done.kind, 'done');
  if (done.kind !== 'done') return;
  assert.deepEqual([done.box, done.view, done.bitmap.width, done.bitmap.height], [box, g.view, 96, 56]);
  // 像素是图像里那一块：红是 x、绿是 y
  const full = testImage(200, 200);
  assert.deepEqual([...done.bitmap.rgba.subarray(0, 4)], [52, 72, 0, 255]);
  assert.deepEqual([...done.bitmap.rgba.subarray(done.bitmap.rgba.length - 4)], [147, 127, 0, 255]);
  assert.deepEqual([...done.bitmap.rgba.subarray(96 * 4, 96 * 4 + 4)], [...full.rgba.subarray((73 * 200 + 52) * 4, (73 * 200 + 52) * 4 + 4)]);
  assert.equal(g.gpu.images[0]?.closed, true);
  // 结束后再次调用仍返回同一结果，不再访问显卡
  const calls = g.gpu.calls.length;
  assert.equal(g.grab.step(), done);
  assert.equal(g.gpu.calls.length, calls);
});

test('取图：读回未完成时每帧仅查询一次、不阻塞；完成后才返回结果', () => {
  const g = grabbing();
  g.gpu.busy = true;
  for (let i = 0; i < 5; i++) assert.deepEqual(g.grab.step(), PENDING);
  assert.deepEqual([g.gpu.args('openEye').length, g.gpu.args('poll').length, g.gpu.images[0]?.closed], [1, 4, false]);
  g.gpu.busy = false;
  assert.equal(g.grab.step().kind, 'done');
  assert.deepEqual([g.gpu.args('poll').length, g.gpu.images[0]?.closed], [5, true]);
});

test('取图：读回提交后 2 秒仍未完成视为取图失败，释放图像', () => {
  const g = grabbing();
  g.gpu.busy = true;
  g.clock.now = 500;
  assert.deepEqual(g.grab.step(), PENDING);
  assert.equal(READ_MS, 2000);
  for (g.clock.now = 510; g.clock.now < 2500; g.clock.now += 10) assert.deepEqual(g.grab.step(), PENDING);
  assert.equal(g.gpu.images[0]?.closed, false);
  g.clock.now = 2500;
  assert.deepEqual(g.grab.step(), { kind: 'failed', fault: 'image', detail: 'readback not finished after 2000 ms' });
  assert.equal(g.gpu.images[0]?.closed, true);
  const calls = g.gpu.calls.length;
  assert.equal(g.grab.step().kind, 'failed');
  assert.equal(g.gpu.calls.length, calls);
});

test('取图：SteamVR 给不出图像时每 200 毫秒再取一次，第 3 次取到照常继续', () => {
  const g = grabbing();
  g.gpu.unready = 2;
  assert.deepEqual([GRAB_RETRY_MS, GRAB_TRIES], [200, 10]);
  assert.deepEqual(g.grab.step(), PENDING);
  // 没到时间的帧不取
  for (g.clock.now = 10; g.clock.now < 200; g.clock.now += 10) assert.deepEqual(g.grab.step(), PENDING);
  assert.equal(g.gpu.args('openEye').length, 1);
  g.clock.now = 200;
  assert.deepEqual(g.grab.step(), PENDING);
  g.clock.now = 399;
  assert.deepEqual(g.grab.step(), PENDING);
  assert.deepEqual([g.gpu.args('openEye').length, g.gpu.images.length, g.sizes.length], [2, 0, 0]);
  g.clock.now = 400;
  assert.deepEqual(g.grab.step(), PENDING);
  assert.deepEqual([g.gpu.args('openEye').length, g.gpu.images.length, g.sizes.length], [3, 1, 1]);
  assert.equal(g.grab.step().kind, 'done');
});

test('取图：连续 10 次未取得图像视为取图失败', () => {
  const g = grabbing();
  g.gpu.unready = Infinity;
  const results: GrabStep[] = [];
  for (g.clock.now = 0; g.clock.now <= 1790; g.clock.now += 10) results.push(g.grab.step());
  assert.deepEqual([results.every(r => r.kind === 'pending'), g.gpu.args('openEye').length], [true, 9]);
  g.clock.now = 1800;
  assert.deepEqual(g.grab.step(), { kind: 'failed', fault: 'image', detail: 'no eye image after 10 tries' });
  g.clock.now = 5000;
  assert.equal(g.grab.step().kind, 'failed');
  assert.deepEqual([g.gpu.args('openEye').length, g.sizes.length], [10, 0]);
});

test('取图：头显姿态无效或取景矩形超出图像时视为取图失败(view)，释放图像', () => {
  const blind = grabbing({ view: null });
  assert.deepEqual(blind.grab.step(), { kind: 'failed', fault: 'view', detail: 'head pose is not valid' });
  assert.deepEqual([blind.gpu.images[0]?.closed, blind.gpu.images[0]?.reads], [true, []]);
  // 眼睛朝后看
  const away = grabbing({ view: { head: IDENTITY, pose: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0], frustum: { left: -1, right: 1, top: -1, bottom: 1 }, width: 200, height: 200 } });
  assert.deepEqual(away.grab.step(), { kind: 'failed', fault: 'view', detail: 'frame is outside the 200x200 eye image' });
  assert.deepEqual([away.gpu.images[0]?.closed, away.gpu.args('poll').length], [true, 0]);
});

test('取图：获取图像或读回出错时视为取图失败(image)并附带原因，释放图像', () => {
  const g = grabbing();
  g.grab.step();
  g.gpu.fail('poll', '读不回格式 24 的纹理');
  assert.deepEqual(g.grab.step(), { kind: 'failed', fault: 'image', detail: '读不回格式 24 的纹理' });
  assert.equal(g.gpu.images[0]?.closed, true);
  const early = grabbing();
  early.gpu.fail('openEye', 'GetResource 没有给出资源');
  assert.deepEqual(early.grab.step(), { kind: 'failed', fault: 'image', detail: 'GetResource 没有给出资源' });
  assert.equal(early.gpu.args('openEye').length, 1);
});

test('取图：显卡设备丢失时释放图像并抛出错误', () => {
  const g = grabbing();
  g.grab.step();
  g.gpu.isLost = true;
  assert.throws(() => g.grab.step(), FakeLost);
  assert.equal(g.gpu.images[0]?.closed, true);
  assert.equal(g.grab.step().kind, 'failed');
});

test('取图：取消时释放图像和进行中的读回，之后不再访问显卡', () => {
  const g = grabbing();
  g.gpu.busy = true;
  g.grab.step();
  g.grab.step();
  g.grab.cancel();
  assert.equal(g.gpu.images[0]?.closed, true);
  const calls = g.gpu.calls.length;
  g.grab.cancel();
  assert.deepEqual([g.grab.step().kind, g.gpu.calls.length], ['failed', calls]);
  // 还没取到图像时取消
  const waiting = grabbing();
  waiting.gpu.unready = 1;
  waiting.grab.step();
  waiting.grab.cancel();
  waiting.clock.now = 1000;
  assert.deepEqual([waiting.grab.step().kind, waiting.gpu.args('openEye').length], ['failed', 1]);
});

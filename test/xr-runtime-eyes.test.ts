import test from 'node:test';
import assert from 'node:assert/strict';
import { ASK_MS } from '../src/component-host/xr.ts';
import { EVENTS_BYTES, Ring } from '../src/shared/xr-channel.ts';
import type { EyeSection, XrIncoming } from '../src/shared/xr-codec.ts';
import type { Mat34 } from '../src/shared/xr-mat.ts';
import { EYE_COPY_MS, EYE_WAIT_MS, type EyeLimits } from '../src/xr/eyes.ts';
import { fakeEyePixel, FakeGpuLost, FakeMirrorError, type FakeGpu, type FakeGpuObject, type FakeVr } from '../src/xr/fake.ts';
import { forgetSpace } from '../src/xr/spaces.ts';
import { rig, type Rig, type Side } from './xr-runtime-helpers.ts';

const HEAD: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0];
type Box = EyeSection['box'];
const SMALL: Box = { left: 0, top: 0, right: 2, bottom: 2 };
const BLOCK: Box = { left: 4, top: 8, right: 12, bottom: 16 };   // 8 × 8 像素，256 字节

// 连着的运行时和一个许了眼睛图像的组件
function setup(limits: Partial<EyeLimits> = {}): { r: Rig; a: Side; gpu: FakeGpu; vr: FakeVr } {
  forgetSpace();
  const r = rig(() => [], {}, limits);
  r.backend.setup = vr => vr.setPose(0, HEAD);
  const a = r.acquire('a.one', { eyes: true });
  a.drain();
  return { r, a, gpu: r.backend.gpuNow ?? assert.fail('没有显卡设备'), vr: r.backend.vr ?? assert.fail('没有连接') };
}

const ask = (side: Side, request: number, eye: 0 | 1, box: Box): boolean => side.send({ kind: 'eye', request, eye, box, space: 'standing' });

// 事件里的眼睛图像结果：[请求号, 有没有图像]
const replies = (events: XrIncoming[]): [number, boolean][] => events.flatMap((e): [number, boolean][] => (e.kind === 'eye' ? [[e.request, e.eye !== null]] : []));

function sectionOf(e: XrIncoming | undefined): EyeSection {
  assert.ok(e?.kind === 'eye' && e.eye, '没有读回的图像');
  return e.eye;
}

// 交给组件的段里各行的像素(去掉每行多出的字节)
function pixelsOf(r: Rig, side: Side, e: EyeSection): Uint8Array {
  const data = r.ipc.bytesOf(side.pid, e.handle);
  assert.equal(data.length, e.bytes);
  const row = (e.box.right - e.box.left) * 4;
  const rows = e.box.bottom - e.box.top;
  const out = new Uint8Array(row * rows);
  for (let y = 0; y < rows; y++) out.set(data.subarray(y * e.pitch, y * e.pitch + row), y * row);
  return out;
}

// 假的镜像纹理里 box 这一块在内存里的字节
function expected(eye: 0 | 1, frame: number, box: Box): Uint8Array {
  const out: number[] = [];
  for (let y = box.top; y < box.bottom; y++) for (let x = box.left; x < box.right; x++) out.push(...fakeEyePixel(eye, frame, x, y));
  return Uint8Array.from(out);
}

const kinds = (gpu: FakeGpu): FakeGpuObject['kind'][] => gpu.live().map(o => o.kind);

// 运行时自己这边没有留下的：堆上没有映射、没有图像段的句柄、镜像纹理的视图都还了
function clean(r: Rig, vr: FakeVr): void {
  assert.equal(r.backend.heap.mapped, 0, '还有映射着的内存');
  assert.deepEqual(r.ipc.openOf('section'), [], '运行时里还有图像段');
  assert.equal(vr.eyeViews.size, 0, '镜像纹理的视图没还');
}

test('时限：等 GPU、拷像素各自的时限加一帧，短于组件等结果的时限', () => {
  assert.ok(EYE_WAIT_MS + EYE_COPY_MS + 1000 / 30 < ASK_MS);
});

test('读回：不阻塞；GPU 做完后像素拷进一段新的共享内存、句柄交给组件的进程，带行距、通道次序、视锥、眼睛相对头显和头显姿态', () => {
  const { r, a, gpu, vr } = setup();
  const plain = r.acquire('b.two');
  plain.drain();
  gpu.pad = 12;
  gpu.busy = true;
  const box = { left: 2, top: 3, right: 6, bottom: 5 };
  ask(a, 5, 1, box);
  ask(plain, 6, 0, SMALL);
  r.frame();
  assert.deepEqual(plain.drain(), [{ kind: 'eye', request: 6, eye: null }], '没许眼睛图像的按没有回');
  assert.deepEqual(a.drain(), []);
  assert.deepEqual(kinds(gpu).sort(), ['query', 'snapshot', 'staging', 'texture']);
  gpu.busy = false;
  r.frame();
  const e = sectionOf(a.drain()[0]);
  assert.deepEqual({ eye: e.eye, box: e.box, width: e.width, height: e.height, bytes: e.bytes, pitch: e.pitch, order: e.order },
    { eye: 1, box, width: 64, height: 48, bytes: 56, pitch: 28, order: 'rgba' });
  assert.equal(e.head.valid, true);
  assert.ok(Math.abs((e.eyeToHead[3] ?? 0) - 0.032) < 1e-6);
  assert.ok(Math.abs(e.frustum.top + 1.1) < 1e-6);
  assert.deepEqual(pixelsOf(r, a, e), expected(1, 0, box));
  // 查询、镜像纹理、快照、读回用纹理都放掉了；段只在组件的进程里
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
  assert.deepEqual(r.ipc.openOf('section', a.pid), [e.handle]);
  assert.deepEqual(r.ipc.closedIn, []);
  assert.ok(r.logs('info').includes('eye image 64x48, format 28 (rgba); each eye has its own texture; a second request returns the same texture'));
  assert.deepEqual(r.logs('warn'), []);
});

test('读回：GPU 一直没做完的到时按没有回；取不到镜像纹理的按没有回并记一次', () => {
  const { r, a, gpu, vr } = setup();
  gpu.busy = true;
  ask(a, 7, 0, SMALL);
  r.frame();
  r.frame(EYE_WAIT_MS - 20);
  assert.deepEqual(a.drain(), []);
  r.frame(20);
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 7, eye: null }]);
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
  assert.deepEqual(r.logs('warn'), [`a.one: eye image not read back in ${EYE_WAIT_MS} ms`]);
  gpu.busy = false;
  vr.mirrorCode = 106;
  ask(a, 8, 0, SMALL);
  ask(a, 9, 1, SMALL);
  r.frame();
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 8, eye: null }, { kind: 'eye', request: 9, eye: null }]);
  assert.equal(r.logs('warn').filter(l => l === 'eye image is not available: 106').length, 1);
  clean(r, vr);
});

test('读回：BGRA 的镜像纹理原样交出并标明次序，无类型的 RGBA 用同组的格式读回；读不了的格式、多重采样、区域在图像外的按没有回', () => {
  const { r, a, gpu, vr } = setup();
  gpu.format = 87;
  gpu.frame = 3;
  ask(a, 1, 0, BLOCK);
  r.frame();
  const bgra = sectionOf(a.drain()[0]);
  assert.equal(bgra.order, 'bgra');
  assert.deepEqual(pixelsOf(r, a, bgra), expected(0, 3, BLOCK));
  gpu.format = 27;
  ask(a, 2, 1, BLOCK);
  r.frame();
  assert.equal(sectionOf(a.drain()[0]).order, 'rgba');
  assert.deepEqual(gpu.args('createStaging'), [[8, 8, 87], [8, 8, 28]]);
  gpu.format = 10;
  ask(a, 3, 0, SMALL);
  r.frame();
  gpu.format = 28;
  gpu.samples = 4;
  ask(a, 4, 0, SMALL);
  r.frame();
  gpu.samples = 1;
  ask(a, 5, 0, { left: 60, top: 0, right: 65, bottom: 2 });
  r.frame();
  assert.deepEqual(replies(a.drain()), [[3, false], [4, false], [5, false]]);
  assert.deepEqual(r.logs('warn'), [
    'a.one: eye image: format 10 cannot be read back', 'a.one: eye image: the image has 4 samples per pixel', 'a.one: eye image: box 60,0-65,2 is outside the 64x48 image',
  ]);
  clean(r, vr);
});

test('读回：同一帧到的几次合成一批，每只眼的镜像纹理只取一次；镜像纹理的样子每次连接只看一次', () => {
  const { r, a, gpu, vr } = setup();
  for (const [request, eye] of [[1, 0], [2, 1], [3, 0], [4, 1]] as const) ask(a, request, eye, SMALL);
  r.frame();
  assert.deepEqual(replies(a.drain()), [[1, true], [2, true], [3, true], [4, true]]);
  // 两只眼各取一次，记镜像纹理的样子时再取一次
  assert.equal(vr.args('mirror').length, 3);
  assert.equal(gpu.args('createQuery').length, 1);
  assert.equal(gpu.args('submit').length, 1);
  ask(a, 5, 0, SMALL);
  r.frame();
  assert.equal(vr.args('mirror').length, 4);
  assert.equal(r.logs('info').filter(l => l.startsWith('eye image 64x48')).length, 1);
  clean(r, vr);
});

test('两只眼共用一张镜像纹理：不读，这一批和之后的都按没有回，原因记一次；只取得到一只眼时照常读，取得到另一只后再判断', () => {
  const { r, a, gpu, vr } = setup();
  gpu.shared = true;
  ask(a, 1, 0, SMALL);
  ask(a, 2, 1, BLOCK);
  r.frame();
  assert.deepEqual(replies(a.drain()), [[1, false], [2, false]]);
  assert.ok(r.logs('info').includes('eye image 64x48, format 28 (rgba); both eyes share one texture; a second request returns the same texture'));
  assert.deepEqual(gpu.args('copyBox'), [], '没有排复制');
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
  const mirrors = vr.args('mirror').length;
  ask(a, 3, 0, SMALL);
  r.frame();
  assert.deepEqual(replies(a.drain()), [[3, false]]);
  assert.equal(vr.args('mirror').length, mirrors, '之后的不再取镜像纹理');
  assert.deepEqual(r.logs('warn'), ['eye images cannot be read: both eyes share one texture, which is not supported']);

  // 另一只眼取不到：照常读取得到的那只；之后取得到了，发现共用
  const one = setup();
  one.gpu.shared = true;
  const mirror = one.vr.mirror.bind(one.vr);
  let blind = true;
  one.vr.mirror = (eye, device) => {
    if (eye === 1 && blind) throw new FakeMirrorError(106);
    return mirror(eye, device);
  };
  ask(one.a, 1, 0, SMALL);
  one.r.frame();
  assert.deepEqual(replies(one.a.drain()), [[1, true]]);
  assert.ok(one.r.logs('info').includes('eye image 64x48, format 28 (rgba); the other eye is not available; a second request returns the same texture'));
  blind = false;
  ask(one.a, 2, 0, SMALL);
  one.r.frame();
  assert.deepEqual(replies(one.a.drain()), [[2, false]]);
  clean(one.r, one.vr);
});

test('快照：同一帧开始的各块先挨着复制进各自的快照(格式和镜像纹理相同)，再从快照复制进读回用纹理；之后镜像纹理变了不影响读回的内容', () => {
  const { r, a, gpu, vr } = setup();
  gpu.format = 27;
  gpu.frame = 5;
  gpu.busy = true;
  const strip = { left: 4, top: 9, right: 12, bottom: 10 };
  ask(a, 1, 0, BLOCK);
  ask(a, 2, 1, BLOCK);
  ask(a, 3, 0, strip);
  r.frame();
  const kindOf = (o: unknown): string => gpu.objects.find(x => x === o)?.kind ?? '';
  assert.deepEqual(gpu.args('copyBox').map(([dst, src]) => `${kindOf(src)} → ${kindOf(dst)}`), [
    'texture → snapshot', 'texture → snapshot', 'texture → snapshot', 'snapshot → staging', 'snapshot → staging', 'snapshot → staging',
  ]);
  assert.deepEqual(gpu.args('createSnapshot'), [[8, 8, 27], [8, 8, 27], [8, 1, 27]]);
  assert.deepEqual(gpu.args('createStaging'), [[8, 8, 28], [8, 8, 28], [8, 1, 28]]);
  gpu.frame = 6;
  gpu.busy = false;
  r.frame();
  const [main, other, row] = a.drain().map(sectionOf);
  assert.ok(main && other && row);
  assert.deepEqual(pixelsOf(r, a, main), expected(0, 5, BLOCK));
  assert.deepEqual(pixelsOf(r, a, other), expected(1, 5, BLOCK));
  assert.deepEqual(pixelsOf(r, a, row), expected(0, 5, strip));
  assert.deepEqual(kinds(gpu), [], '快照在 GPU 做完后放掉，读回用纹理在交出后放掉');
  clean(r, vr);
});

test('分帧拷：一帧里各次读回合计不超过 chunk 字节，先到的先拷完', () => {
  const { r, a, gpu, vr } = setup({ chunk: 64 });
  ask(a, 1, 0, BLOCK);
  ask(a, 2, 1, SMALL);
  for (let i = 0; i < 3; i++) {
    r.frame();
    assert.deepEqual(a.drain(), [], `第 ${i + 1} 帧还没拷完`);
    assert.equal(r.backend.heap.mapped, 2, '读回用纹理和段都映射着');
  }
  r.frame();
  const first = a.drain();
  assert.deepEqual(replies(first), [[1, true]]);
  assert.deepEqual(pixelsOf(r, a, sectionOf(first[0])), expected(0, 0, BLOCK));
  r.frame();
  const second = a.drain();
  assert.deepEqual(replies(second), [[2, true]]);
  assert.deepEqual(pixelsOf(r, a, sectionOf(second[0])), expected(1, 0, SMALL));
  assert.equal(r.ipc.openOf('section', a.pid).length, 2);
  clean(r, vr);
  assert.deepEqual(kinds(gpu), []);
});

test('在途的量：放不下排在最前的那一次时后面的都等着，交出一次后接着开始；一张图的像素超过上限的马上按没有回，每行多出的字节不计', () => {
  const { r, a, gpu, vr } = setup({ flight: 300, image: 256 });
  const b = r.acquire('b.two', { eyes: true });
  b.drain();
  gpu.pad = 12;
  gpu.busy = true;
  ask(a, 1, 0, BLOCK);
  ask(b, 2, 1, BLOCK);
  ask(b, 3, 1, SMALL);
  ask(a, 4, 0, { left: 0, top: 0, right: 9, bottom: 8 });
  r.frame();
  assert.deepEqual([a.drain(), b.drain()], [[{ kind: 'eye', request: 4, eye: null }], []]);
  assert.deepEqual(r.logs('warn'), ['a.one: eye image: 9x8 pixels are over the limit of 256 bytes']);
  assert.equal(gpu.args('createStaging').length, 1, '只开始了第一次');
  gpu.busy = false;
  r.frame();
  const first = a.drain();
  assert.deepEqual(replies(first), [[1, true]]);
  assert.deepEqual([sectionOf(first[0]).pitch, sectionOf(first[0]).bytes], [44, 352], '像素正好 256 字节，段里连每行多出的共 352 字节');
  assert.deepEqual(b.drain(), []);
  r.frame();
  assert.deepEqual(replies(b.drain()), [[2, true], [3, true]]);
  clean(r, vr);
});

test('在途的量：排着等的也算时限，到时按没有回', () => {
  const { r, a, gpu, vr } = setup({ flight: 300 });
  gpu.busy = true;
  ask(a, 1, 0, BLOCK);
  ask(a, 2, 1, BLOCK);
  r.frame();
  r.frame(EYE_WAIT_MS);
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 1, eye: null }, { kind: 'eye', request: 2, eye: null }]);
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
});

test('归属：结果写不进事件队列时立刻关掉交过去的句柄', () => {
  const { r, a, vr } = setup();
  const filler = new Ring(a.mem, a.at.events, EVENTS_BYTES);
  while (filler.push(new Uint8Array(1024))) { /* 填满 */ }
  ask(a, 1, 0, SMALL);
  r.frame();
  assert.equal(r.ipc.closedIn.length, 1);
  assert.deepEqual(r.ipc.openOf('section', a.pid), []);
  assert.ok(r.logs('warn').includes('a.one: eye image dropped, its event queue is full'));
  clean(r, vr);
});

test('归属：结果写进去之后段归组件，组件被放掉时运行时不关它', () => {
  const { r, a, vr } = setup();
  ask(a, 1, 0, SMALL);
  r.frame();
  const [handle] = r.ipc.openOf('section', a.pid);
  assert.ok(handle);
  r.release('a.one');
  assert.deepEqual(r.ipc.closedIn, []);
  assert.deepEqual(r.ipc.openOf('section', a.pid), [handle]);
  assert.deepEqual(r.posts.at(-1), { t: 'released', component: 'a.one', lease: r.posts.findLast(p => p.t === 'linked')?.lease, pid: a.pid });
  clean(r, vr);
});

test('归属：句柄交不过去时源句柄已经没了，不再关一次，按没有回', () => {
  const { r, a, vr } = setup();
  r.ipc.refuse = true;
  ask(a, 1, 0, SMALL);
  r.frame();
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 1, eye: null }]);
  assert.deepEqual(r.logs('warn'), ['a.one: eye image cannot be handed to its process']);
  assert.deepEqual([r.ipc.openOf('section', a.pid), r.ipc.closedIn], [[], []]);
  assert.ok(r.runtime.live);
  clean(r, vr);
});

test('放弃：拷到一半时组件被放掉，解除映射、放掉读回用纹理、关掉段，不回、不交', () => {
  const { r, a, gpu, vr } = setup({ chunk: 64 });
  ask(a, 1, 0, BLOCK);
  r.frame();
  assert.equal(r.backend.heap.mapped, 2);
  r.release('a.one');
  clean(r, vr);
  assert.deepEqual(kinds(gpu), []);
  assert.deepEqual([r.ipc.openOf('section', a.pid), r.ipc.closedIn], [[], []]);
  assert.equal(gpu.args('unmap').length, 1);
  assert.deepEqual(replies(a.drain()), []);
});

test('放弃：交出之前核对到显卡设备丢了，断开，这次读回按没有回，段不交出去', () => {
  const { r, a, gpu, vr } = setup();
  gpu.check = () => { throw new FakeGpuLost('removed'); };
  ask(a, 1, 0, BLOCK);
  ask(a, 2, 1, SMALL);
  r.frame();
  assert.equal(r.runtime.live, false);
  assert.deepEqual(replies(a.drain()), [[1, false], [2, false]]);
  assert.ok(r.logs('error').some(l => l.startsWith('display adapter lost')));
  clean(r, vr);
  assert.deepEqual([r.ipc.openOf('section', a.pid), r.ipc.closedIn], [[], []]);
  assert.deepEqual(gpu.objects.filter(o => o.kind === 'staging' && !o.released), []);
  const released = gpu.args('release').map(([o]) => o).filter(o => o !== null && o !== undefined);
  assert.equal(new Set(released).size, released.length, '没有放掉两次的');
  assert.equal(gpu.args('unmap').length, 1, '只有映射过的那一张解除映射');
});

test('放弃：等 GPU 时显卡设备丢了，断开，镜像纹理、查询、读回用纹理都放掉', () => {
  const { r, a, gpu, vr } = setup();
  gpu.busy = true;
  ask(a, 1, 0, SMALL);
  r.frame();
  gpu.lost = true;
  r.frame();
  assert.equal(r.runtime.live, false);
  assert.deepEqual(replies(a.drain()), [[1, false]]);
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
});

test('放弃：开始时出错(取不到视锥)，这一批都按没有回，取到的镜像纹理还掉；不断开', () => {
  const { r, a, gpu, vr } = setup();
  vr.fail('frustum', 'no frustum');
  ask(a, 1, 0, SMALL);
  ask(a, 2, 1, SMALL);
  r.frame();
  vr.fail('frustum', null);
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 1, eye: null }, { kind: 'eye', request: 2, eye: null }]);
  assert.deepEqual(r.logs('warn'), ['eye image: no frustum']);
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
  assert.ok(r.runtime.live);
  ask(a, 3, 0, SMALL);
  r.frame();
  assert.deepEqual(replies(a.drain()), [[3, true]]);
});

test('放弃：GPU 做完后一直映射不了的到时按没有回', () => {
  const { r, a, gpu, vr } = setup();
  gpu.map = () => null;
  ask(a, 1, 0, SMALL);
  r.frame();
  r.frame(EYE_COPY_MS - 20);
  assert.deepEqual(a.drain(), []);
  r.frame(20);
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 1, eye: null }]);
  assert.deepEqual(r.logs('warn'), [`a.one: eye image not copied in ${EYE_COPY_MS} ms`]);
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
});

test('放弃：行距放不下一行像素、段建不出来的按没有回', () => {
  const { r, a, gpu, vr } = setup();
  const map = gpu.map.bind(gpu);
  gpu.map = staging => {
    const m = map(staging);
    return m && { ...m, pitch: 4 };
  };
  ask(a, 1, 0, SMALL);
  r.frame();
  gpu.map = map;
  r.ipc.section = () => { throw new Error('no memory'); };
  ask(a, 2, 0, SMALL);
  r.frame();
  assert.deepEqual(a.drain(), [{ kind: 'eye', request: 1, eye: null }, { kind: 'eye', request: 2, eye: null }]);
  assert.deepEqual(r.logs('warn'), ['a.one: eye image: row pitch 4 does not hold 2 pixels', 'a.one: eye image: no memory']);
  assert.deepEqual(kinds(gpu), []);
  assert.equal(r.backend.heap.mapped, 0);
  assert.equal(vr.eyeViews.size, 0);
});

test('出错：映射读回用纹理出错(不是设备丢失)时只有这一次按没有回，不断开，后面的照常读；设备丢失时断开', () => {
  const { r, a, gpu, vr } = setup();
  const map = gpu.map.bind(gpu);
  let calls = 0;
  gpu.map = staging => {
    if (++calls === 1) throw new Error('Map 失败 0x80070057');
    return map(staging);
  };
  ask(a, 1, 0, SMALL);
  ask(a, 2, 1, BLOCK);
  r.frame();
  assert.deepEqual(replies(a.drain()), [[1, false], [2, true]]);
  assert.deepEqual(r.logs('warn'), ['a.one: eye image: Map 失败 0x80070057']);
  assert.ok(r.runtime.live);
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
  gpu.map = () => { throw new FakeGpuLost('removed'); };
  ask(a, 3, 0, SMALL);
  r.frame();
  assert.equal(r.runtime.live, false);
  assert.deepEqual(replies(a.drain()), [[3, false]]);
  assert.deepEqual(gpu.objects.filter(o => o.kind === 'staging' && !o.released), []);
});

test('出错：查 GPU 做完没有出错(不是设备丢失)时这一批按没有回，用到的都放掉，不断开', () => {
  const { r, a, gpu, vr } = setup();
  gpu.fail('done', 'GetData 失败 0x80004005');
  ask(a, 1, 0, SMALL);
  ask(a, 2, 1, SMALL);
  r.frame();
  gpu.fail('done', null);
  assert.deepEqual(replies(a.drain()), [[1, false], [2, false]]);
  assert.deepEqual(r.logs('warn'), ['eye image: GetData 失败 0x80004005']);
  assert.ok(r.runtime.live);
  assert.deepEqual(kinds(gpu), []);
  clean(r, vr);
  ask(a, 3, 0, SMALL);
  r.frame();
  assert.deepEqual(replies(a.drain()), [[3, true]]);
});

test('读回用纹理：每次读回各建一张，交出或放弃时放掉，不留着', () => {
  const { r, a, gpu } = setup();
  for (const request of [1, 2]) {
    ask(a, request, 0, SMALL);
    r.frame();
  }
  assert.deepEqual(replies(a.drain()), [[1, true], [2, true]]);
  assert.deepEqual(gpu.args('createStaging'), [[2, 2, 28], [2, 2, 28]]);
  assert.deepEqual(gpu.objects.filter(o => !o.released), []);
});

test('大图：不小于 1 MB 的读回拷完的下一帧才交出，交出的那一帧不做别的读回；交出时记各段的用时，一帧里拷得久的记一行', () => {
  const { r, a, gpu } = setup({ chunk: 1024 * 1024 });
  gpu.eyeSize = { width: 640, height: 512 };
  const copy = r.ipc.copy.bind(r.ipc);
  r.ipc.copy = (into, at, from, offset, bytes) => {
    copy(into, at, from, offset, bytes);
    r.clock.t += 9;
  };
  ask(a, 1, 1, { left: 0, top: 0, right: 640, bottom: 512 });
  ask(a, 2, 0, SMALL);
  r.frame();
  r.frame();
  assert.deepEqual(a.drain(), [], '拷完的这一帧不交出');
  r.frame();
  assert.deepEqual(replies(a.drain()), [[1, true]], '交出大图的这一帧不做后面的读回');
  r.frame();
  assert.deepEqual(replies(a.drain()), [[2, true]]);
  assert.deepEqual(r.logs('warn'), ['a.one: eye image: copying 1048576 bytes took 9.0 ms in one frame', 'a.one: eye image: copying 16 bytes took 9.0 ms in one frame'], '一次读回最多记一行');
  assert.ok(r.logs('info').includes('a.one: eye 1 image 640x512, 1310720 bytes: queued 0.0 ms, setup 0.0 ms, gpu 0.0 ms, map 0.0 ms, copy 18.0 ms in 2 frames (longest 9.0 ms), publish 0.0 ms'));
});

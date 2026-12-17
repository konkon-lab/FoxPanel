// 识别文字的流程、工作线程中的消息接收端、模型的持有、调用端(components/screen-translate/src/ocr-flow.ts、ocr-runs.ts、ocr-onnx.ts、ocr-client.ts)。
// 模型、运行库和线程都用假的，不加载原生库。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bitmap } from '../components/_shared/bitmap.ts';
import { connect, type Link } from '../components/screen-translate/src/ocr-client.ts';
import type { Nets } from '../components/screen-translate/src/ocr-engine.ts';
import { readText } from '../components/screen-translate/src/ocr-flow.ts';
import { REC_BATCH, REC_HEIGHT } from '../components/screen-translate/src/ocr-image.ts';
import { netsOf } from '../components/screen-translate/src/ocr-onnx.ts';
import type { FromWorker, Reader, ToWorker } from '../components/screen-translate/src/ocr-protocol.ts';
import { runsOf } from '../components/screen-translate/src/ocr-runs.ts';
import type { Net, Runtime, Tensor } from '../components/screen-translate/src/ort.ts';
import type { Enhance } from '../components/screen-translate/src/settings.ts';

const WIDTH = 320;    // 假位图的宽高：正好是检测模型的输入尺寸，不缩放
const HEIGHT = 480;
const DICT = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const CLASSES = DICT.length + 2;
const STEPS = 3;
const READER: Reader = { det: 'det.onnx', rec: 'rec.onnx', dict: 'dict.txt', rtl: false };
const OTHER: Reader = { det: 'det.onnx', rec: 'other.onnx', dict: 'other.txt', rtl: false };
const PLAIN: Enhance = { contrast: false, sharpen: false, denoise: false };   // 识别之前不处理位图
const FAINT = 7;      // 这个编号的行，假的识别模型给的概率不到要的置信度
const SAMPLE_X = 40;  // 假的识别模型看每行输入里这个位置的蓝色值，认出是第几行
const tick = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await tick(); };

const LEFT = 20;      // 各个横条的左边(像素)
const BAR = 20;       // 横条的高(像素)
const PITCH = 50;     // 相邻两个横条上边之间的距离(像素)
// 各个横条的宽(像素)：长短错开，按宽排的先后和自上而下的先后不一样，一批里长短都有
const WIDTHS = [280, 60, 200, 100, 240, 80, 160, 120];

// 一张位图：第 i 行文字是一个横条(宽 WIDTHS[i])，里面每个像素的蓝是 i + 1(乘以 20，缩放后仍可识别)
function sheet(rows: number, width = WIDTH, height = HEIGHT): Bitmap {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rows; i++) {
    for (let y = LEFT + i * PITCH; y < LEFT + BAR + i * PITCH; y++) {
      for (let x = LEFT; x < LEFT + (WIDTHS[i] ?? 0); x++) rgba[(y * width + x) * 4 + 2] = (i + 1) * 20;
    }
  }
  return { width, height, rgba };
}

// 这个四边形是不是围着第 i 个横条(向外扩了一圈、不带旋转)：四边各在横条外面不到 slack 像素
function around(quad: readonly number[], i: number, slack: number): boolean {
  const [x0 = NaN, y0 = NaN, x1 = NaN, y1 = NaN, x2 = NaN, y2 = NaN, x3 = NaN, y3 = NaN] = quad;
  const [left, top, right, bottom] = [LEFT, LEFT + i * PITCH, LEFT + (WIDTHS[i] ?? 0), LEFT + BAR + i * PITCH];
  const out = (edge: number, at: number): boolean => at - edge >= 0 && at - edge < slack;
  return [x0, x3].every(x => out(x, left)) && [x1, x2].every(x => out(right - 1, x)) && [y0, y1].every(y => out(y, top)) && [y2, y3].every(y => out(bottom - 1, y));
}

// 假模型：检测模型把输入里蓝色不是底色的像素当成文字；识别模型把第 n 行认成字典里的第 n 项(连着 STEPS 步都是它，解码后是一个字)
function fakeNets(over: { detDims?: readonly number[]; closeError?: string } = {}) {
  const calls: string[] = [];
  let missing = '';
  let broken = '';
  const nets: Nets = {
    net(file) {
      if (file === missing) throw new Error(`cannot open ${file}`);
      const run = (input: Tensor): Tensor => {
        calls.push(`run ${file}`);
        if (file === broken) throw new Error(`device removed in ${file}`);
        const [count = 0, , height = 0, width = 0] = input.dims;
        if (file.startsWith('det')) {
          const data = new Float32Array(height * width);
          // 第 0 个通道是蓝：底色(0)归一化后是 −0.485 / 0.229
          for (let i = 0; i < data.length; i++) data[i] = (input.data[i] ?? 0) > -2 ? 0.9 : 0;
          return { data, dims: over.detDims ?? [1, 1, height, width] };
        }
        assert.equal(height, REC_HEIGHT);
        const data = new Float32Array(count * STEPS * CLASSES);
        for (let n = 0; n < count; n++) {
          const blue = ((input.data[n * 3 * height * width + (height / 2) * width + SAMPLE_X] ?? 0) * 0.5 + 0.5) * 255;
          const row = Math.round(blue / 20);
          for (let t = 0; t < STEPS; t++) data[(n * STEPS + t) * CLASSES + row] = row === FAINT ? 0.3 : 0.9;
        }
        return { data, dims: [count, STEPS, CLASSES] };
      };
      return { run, close: () => { calls.push(`close ${file}`); } };
    },
    dict(file) {
      calls.push(`dict ${file}`);
      return DICT;
    },
    unload() { calls.push('unload'); },
    close() {
      calls.push('close');
      if (over.closeError !== undefined) throw new Error(over.closeError);
    },
  };
  return { nets, calls, runs: (file: string): number => calls.filter(c => c === `run ${file}`).length, lose(file: string) { missing = file; }, fail(file: string) { broken = file; } };
}

const yes = (): Promise<boolean> => Promise.resolve(true);

test('流程：检测出的各行按先后给出文字、四边形、置信度；舍弃置信度不足的行；模型按批运行', async () => {
  const f = fakeNets();
  const out = await readText(f.nets, sheet(8), READER, PLAIN, yes) ?? assert.fail('cancelled');
  assert.deepEqual(out.lines.map(l => l.text), ['a', 'b', 'c', 'd', 'e', 'f', 'h']);
  assert.ok(out.lines.every(l => Math.abs(l.score - 0.9) < 1e-6));
  // 各行按宽度排序后分批识别，输出时仍按检测顺序：每行文字对应其所在横条的四边形(原图像素，向外扩展一圈)
  const rows = [0, 1, 2, 3, 4, 5, 7];
  for (const [n, l] of out.lines.entries()) assert.ok(around(l.quad, rows[n] ?? -1, 20), `${l.text}: ${l.quad.join(',')}`);
  assert.ok(out.lines.every(l => !l.rtl));
  assert.deepEqual([f.runs('det.onnx'), f.runs('rec.onnx')], [1, Math.ceil(8 / REC_BATCH)]);
  assert.ok(Number.isInteger(out.detMs) && Number.isInteger(out.recMs));
});

test('流程：位图宽高与检测模型输入尺寸不同时，四边形换算回位图像素坐标；从右往左书写的模型组输出的行带有 rtl', async () => {
  const f = fakeNets();
  // 330 × 500 的位图，检测模型的输入是 320 × 512
  const out = await readText(f.nets, sheet(8, 330, 500), { ...READER, rtl: true }, PLAIN, yes) ?? assert.fail('cancelled');
  assert.deepEqual(out.lines.map(l => l.text), ['a', 'b', 'c', 'd', 'e', 'f', 'h']);
  const rows = [0, 1, 2, 3, 4, 5, 7];
  for (const [n, l] of out.lines.entries()) assert.ok(around(l.quad, rows[n] ?? -1, 22), `${l.text}: ${l.quad.join(',')}`);
  assert.ok(out.lines.every(l => l.rtl));
});

test('流程：无文字的图像和空位图返回空数组，不运行识别模型', async () => {
  const f = fakeNets();
  assert.deepEqual((await readText(f.nets, sheet(0), READER, PLAIN, yes))?.lines, []);
  assert.deepEqual([f.runs('det.onnx'), f.runs('rec.onnx')], [1, 0]);
  assert.deepEqual(await readText(f.nets, { width: 0, height: 0, rgba: new Uint8Array(0) }, READER, PLAIN, yes), { lines: [], detMs: 0, recMs: 0 });
  assert.equal(f.runs('det.onnx'), 1);
});

test('流程：检测后和每批识别后各确认一次是否继续；不再继续时返回 null，不执行后续步骤', async () => {
  const afterDet = fakeNets();
  assert.equal(await readText(afterDet.nets, sheet(8), READER, PLAIN, () => Promise.resolve(false)), null);
  assert.deepEqual([afterDet.runs('det.onnx'), afterDet.runs('rec.onnx')], [1, 0]);
  const afterBatch = fakeNets();
  let asked = 0;
  assert.equal(await readText(afterBatch.nets, sheet(8), READER, PLAIN, () => Promise.resolve(++asked < 2)), null);
  assert.deepEqual([asked, afterBatch.runs('rec.onnx')], [2, 1]);
  const whole = fakeNets();
  asked = 0;
  await readText(whole.nets, sheet(8), READER, PLAIN, () => Promise.resolve(++asked > 0));
  assert.equal(asked, 1 + Math.ceil(8 / REC_BATCH));
});

test('流程：已启用的处理在检测之前执行，检测和识别均使用处理后的位图；每段处理之后再确认一次是否继续', async () => {
  // 横条之外加一个孤立的噪点：检测模型的输入里看得到它，降噪之后没有
  const noisy = sheet(2);
  const speck = (HEIGHT - 20) * WIDTH + 200;
  noisy.rgba[speck * 4 + 2] = 200;
  const before = noisy.rgba.slice();
  const seen: { speck: number; bar: number }[] = [];
  const spy = (f: ReturnType<typeof fakeNets>): Nets => ({
    ...f.nets,
    net: file => {
      const net = f.nets.net(file);
      return file.startsWith('det')
        ? { ...net, run: input => { seen.push({ speck: input.data[speck] ?? NaN, bar: input.data[(LEFT + 5) * WIDTH + LEFT + 5] ?? NaN }); return net.run(input); } }
        : net;
    },
  });
  const plain = fakeNets();
  await readText(spy(plain), noisy, READER, PLAIN, yes);
  const clean = fakeNets();
  let asked = 0;
  const out = await readText(spy(clean), noisy, READER, { ...PLAIN, denoise: true }, () => Promise.resolve(++asked > 0)) ?? assert.fail('cancelled');
  const [raw, cleaned] = seen;
  assert.ok(raw && cleaned && raw.speck > 0 && cleaned.speck < -2);
  assert.equal(cleaned.bar, raw.bar);
  // 480 行的图降噪分两段，加上检测之后、一批识别之后
  assert.deepEqual([out.lines.map(l => l.text), asked], [['a', 'b'], 4]);
  assert.deepEqual(noisy.rgba, before);
  // 识别模型按蓝色值认字。加一块没有蓝色的亮处(亮度 177)，提高对比度时各通道约放大到 1.44 倍：第二个横条的蓝从 40 到 58，认成第三项
  const dim = sheet(2);
  for (let y = 300; y < 340; y++) for (let x = 50; x < 150; x++) dim.rgba.set([200, 200], (y * WIDTH + x) * 4);
  const texts = async (enhance: Enhance): Promise<string[]> =>
    (await readText(fakeNets().nets, dim, READER, enhance, yes) ?? assert.fail('cancelled')).lines.map(l => l.text);
  assert.deepEqual([await texts(PLAIN), await texts({ ...PLAIN, contrast: true })], [['a', 'b'], ['a', 'c']]);
  // 处理后即取消：不执行检测
  const dropped = fakeNets();
  assert.equal(await readText(dropped.nets, sheet(2), READER, { ...PLAIN, sharpen: true }, () => Promise.resolve(false)), null);
  assert.equal(dropped.runs('det.onnx'), 0);
  // 480 行的图降噪分两段、锐化分两段，提高对比度一段：每段之后均确认，确认取消后不再执行后续各段
  let asks = 0;
  const all = { contrast: true, sharpen: true, denoise: true };
  assert.equal(await readText(dropped.nets, sheet(2), READER, all, () => Promise.resolve(++asks < 2)), null);
  assert.deepEqual([asks, dropped.runs('det.onnx')], [2, 0]);
  assert.equal(await readText(dropped.nets, sheet(2), READER, all, () => Promise.resolve(++asks < 2 + 5)), null);
  assert.deepEqual([asks, dropped.runs('det.onnx')], [2 + 5, 0]);
});

test('流程：检测模型的输出不是 [1, 1, 高, 宽] 时抛出', async () => {
  const f = fakeNets({ detDims: [1, HEIGHT, WIDTH] });
  await assert.rejects(readText(f.nets, sheet(1), READER, PLAIN, yes), /the detection model returned \[1, 480, 320\], \[1, 1, 480, 320\] is needed/);
});

// 工作线程中的消息接收端，记录其返回的消息
function runs(f = fakeNets()) {
  const posted: FromWorker[] = [];
  const transfers: (readonly unknown[])[] = [];
  const handle = runsOf(f.nets, (m, transfer = []) => { posted.push(m); transfers.push(transfer); }, () => { f.calls.push('exit'); });
  return { ...f, posted, transfers, handle, kinds: (): string[] => posted.map(m => ('job' in m ? `${m.kind} ${m.job}` : m.kind)) };
}
const read = (job: number, rows: number, reader = READER, enhance = PLAIN): Extract<ToWorker, { kind: 'read' }> => ({ kind: 'read', job, bitmap: sheet(rows), reader, enhance });

test('线程：识别返回 lines，包含各行、交回的位图(像素随消息转移)和两个阶段的耗时(毫秒)；多次识别按顺序依次执行', async () => {
  const r = runs();
  const task = read(1, 2, READER, { ...PLAIN, contrast: true });
  const pixels = task.bitmap.rgba.slice();
  r.handle(task);
  r.handle(read(2, 1));
  r.handle(read(3, 0));
  await settle();
  assert.deepEqual(r.kinds(), ['lines 1', 'lines 2', 'lines 3']);
  const [first] = r.posted;
  assert.ok(first?.kind === 'lines');
  assert.equal(first.bitmap, task.bitmap);
  assert.deepEqual(first.bitmap.rgba, pixels);
  assert.deepEqual(r.transfers[0], [task.bitmap.rgba.buffer]);
  assert.deepEqual(first.lines.map(l => l.text), ['a', 'b']);
  assert.deepEqual([typeof first.detMs, typeof first.recMs], ['number', 'number']);
  assert.deepEqual(r.calls.filter(c => c.startsWith('run')), ['run det.onnx', 'run rec.onnx', 'run det.onnx', 'run rec.onnx', 'run det.onnx']);
});

test('线程：位图处理后取消的识别不执行检测、不返回 lines；消息中指定的处理交给识别流程', async () => {
  const r = runs();
  r.handle(read(1, 2, READER, { ...PLAIN, denoise: true }));   // 位图在这一句里处理完，之后让出线程
  assert.equal(r.runs('det.onnx'), 0);
  r.handle({ kind: 'cancel', job: 1 });
  r.handle(read(2, 2, READER, { ...PLAIN, denoise: true }));
  await settle();
  assert.deepEqual([r.kinds(), r.runs('det.onnx')], [['lines 2'], 1]);
});

test('线程：检测后取消的识别不返回 lines、不执行识别；排队中的识别被取消后不执行；编号未知的取消请求忽略', async () => {
  const r = runs();
  r.handle(read(1, 2));                    // 检测在本次调用中执行完毕，之后才让出线程
  assert.equal(r.runs('det.onnx'), 1);
  r.handle(read(2, 2));
  r.handle(read(3, 1));
  r.handle({ kind: 'cancel', job: 1 });
  r.handle({ kind: 'cancel', job: 2 });
  r.handle({ kind: 'cancel', job: 99 });
  await settle();
  assert.deepEqual(r.kinds(), ['lines 3']);
  assert.deepEqual([r.runs('det.onnx'), r.runs('rec.onnx')], [2, 1]);
  // 完成后才到达的取消不产生影响：同一编号再次请求时正常执行
  r.handle({ kind: 'cancel', job: 3 });
  r.handle(read(3, 1));
  await settle();
  assert.deepEqual(r.kinds(), ['lines 3', 'lines 3']);
});

test('线程：识别了几批之后取消的也不回 lines', async () => {
  const r = runs();
  r.handle(read(1, 8));
  await tick();                            // 检测后的让出完成，第一批识别执行完毕
  assert.equal(r.runs('rec.onnx'), 1);
  r.handle({ kind: 'cancel', job: 1 });
  await settle();
  assert.deepEqual([r.kinds(), r.runs('rec.onnx')], [[], 1]);
});

test('线程：unload 排在进行中的识别之后，释放模型后返回 unloaded；切换模型组时先释放前一组', async () => {
  const r = runs();
  r.handle(read(1, 1));
  r.handle({ kind: 'unload' });
  r.handle(read(2, 1));
  await settle();
  assert.deepEqual(r.kinds(), ['lines 1', 'unloaded', 'lines 2']);
  assert.deepEqual(r.calls.filter(c => c === 'unload' || c === 'run det.onnx'), ['run det.onnx', 'unload', 'run det.onnx']);
  r.calls.length = 0;
  r.handle(read(3, 1));                    // 和上一次同一组：不放
  r.handle(read(4, 1, OTHER));             // 切换模型组：先释放前一组
  await settle();
  assert.deepEqual(r.calls.filter(c => c === 'unload' || c.startsWith('run det')), ['run det.onnx', 'unload', 'run det.onnx']);
  assert.ok(r.calls.includes('run other.onnx') && r.calls.includes('dict other.txt'));
});

test('线程：模型加载失败或识别出错时返回 failed、释放已加载的模型，后续识别正常执行', async () => {
  const r = runs();
  r.lose('det.onnx');
  r.handle(read(1, 1));
  r.lose('');
  r.handle(read(2, 1));
  await settle();
  assert.deepEqual(r.posted[0], { kind: 'failed', job: 1, error: 'cannot open det.onnx' });
  assert.deepEqual(r.kinds(), ['failed 1', 'lines 2']);
  assert.deepEqual(r.calls.filter(c => c === 'unload' || c.startsWith('run det')), ['unload', 'run det.onnx']);
});

test('线程：已加载的模型运行出错时，返回 failed 后释放模型，下次识别重新加载；已取消的识别出错时不返回结果，模型同样释放', async () => {
  const r = runs();
  const key = (): string[] => r.calls.filter(c => c === 'unload' || c.startsWith('run'));
  r.handle(read(1, 1));
  await settle();
  r.fail('rec.onnx');
  r.handle(read(2, 1));
  await settle();
  r.fail('');
  r.handle(read(3, 1));
  await settle();
  assert.deepEqual(r.kinds(), ['lines 1', 'failed 2', 'lines 3']);
  assert.deepEqual(r.posted[1], { kind: 'failed', job: 2, error: 'device removed in rec.onnx' });
  assert.deepEqual(key(), ['run det.onnx', 'run rec.onnx', 'run det.onnx', 'run rec.onnx', 'unload', 'run det.onnx', 'run rec.onnx']);

  const c = runs();
  c.handle(read(1, 8));
  // 第一批识别运行时收到取消，该批识别出错
  c.fail('rec.onnx');
  const run = c.nets.net;
  c.nets.net = file => {
    const net = run(file);
    return file === 'rec.onnx' ? { ...net, run: input => { c.handle({ kind: 'cancel', job: 1 }); return net.run(input); } } : net;
  };
  await settle();
  assert.deepEqual([c.kinds(), c.calls.at(-1)], [[], 'unload']);
});

test('线程和模型的持有：显卡上的会话运行出错时各释放一次，下次识别在显卡上重新加载', async () => {
  const f = fakeNets();
  const g = gpuRuntime({}, file => f.nets.net(file));
  g.failing.add('rec.onnx');
  const posted: string[] = [];
  const handle = runsOf({ ...g.nets, dict: () => DICT }, m => { posted.push(m.kind); }, () => {});
  handle(read(1, 1));
  await settle();
  g.failing.clear();
  handle(read(2, 1));
  await settle();
  assert.deepEqual([posted, g.reasons], [['failed', 'lines'], []]);
  assert.deepEqual(g.calls.filter(c => !c.startsWith('run')), [
    'open det.onnx gpu', 'open rec.onnx gpu', 'close det.onnx gpu', 'close rec.onnx gpu', 'open det.onnx gpu', 'open rec.onnx gpu',
  ]);
});

test('线程：close 排在进行中的识别之后，进行中和排队中的识别均不返回结果；释放模型和运行库后线程退出，此后收到的消息忽略', async () => {
  const r = runs();
  r.handle(read(1, 8));                    // 检测在本次调用中执行完毕
  r.handle(read(2, 1));
  r.handle({ kind: 'unload' });
  r.handle({ kind: 'close' });
  r.handle(read(3, 1));
  r.handle({ kind: 'unload' });
  assert.ok(!r.calls.includes('close'));
  await settle();
  assert.deepEqual(r.posted, [{ kind: 'unloaded' }, { kind: 'closed', error: null }]);
  assert.deepEqual([r.runs('det.onnx'), r.runs('rec.onnx')], [1, 0]);
  assert.deepEqual(r.calls.slice(-3), ['unload', 'close', 'exit']);
  r.handle(read(4, 1));
  r.handle({ kind: 'close' });
  await settle();
  assert.deepEqual([r.kinds(), r.calls.filter(c => c === 'close' || c === 'exit')], [['unloaded', 'closed'], ['close', 'exit']]);
});

test('线程：释放模型和运行库时出错，closed 中包含原因，线程仍然退出', async () => {
  const r = runs(fakeNets({ closeError: 'ReleaseEnv failed' }));
  r.handle({ kind: 'close' });
  await settle();
  assert.deepEqual(r.calls, ['close', 'exit']);
  assert.deepEqual(r.posted, [{ kind: 'closed', error: 'ReleaseEnv failed' }]);
});

test('模型的持有：同一路径仅加载一次；unload 释放各个会话，close 释放会话后再释放运行库', () => {
  const calls: string[] = [];
  const runtime: Runtime = {
    version: 'fake',
    open(file, threads, gpu) {
      assert.equal(gpu, false);
      calls.push(`open ${file} ${threads}`);
      return { run: input => input, close: () => { calls.push(`close ${file}`); } };
    },
    close() { calls.push('close runtime'); },
  };
  const nets = netsOf(runtime, 3, false, () => assert.fail('使用处理器时不应报告显卡不可用'));
  assert.equal(nets.net('det.onnx'), nets.net('det.onnx'));
  nets.net('rec.onnx');
  assert.deepEqual(calls, ['open det.onnx 3', 'open rec.onnx 3']);
  nets.unload();
  nets.unload();
  assert.deepEqual(calls.slice(2), ['close det.onnx', 'close rec.onnx']);
  calls.length = 0;
  nets.net('det.onnx');
  nets.close();
  assert.deepEqual(calls, ['open det.onnx 3', 'close det.onnx', 'close runtime']);
});

// 模拟运行库，记录各次调用。broken 中的文件无法在显卡上加载；bad 中的文件在显卡和处理器上均无法加载；failing 中的文件无法在显卡上运行。
// model 提供各文件的模型，未提供时输出等于输入
function gpuRuntime(over: { broken?: string[]; bad?: string[]; failing?: string[] } = {}, model: (file: string) => Pick<Net, 'run'> = () => ({ run: input => input })) {
  const failing = new Set(over.failing);
  const calls: string[] = [];
  const reasons: string[] = [];
  const runtime: Runtime = {
    version: 'fake',
    open(file, _threads, gpu) {
      const where = gpu ? 'gpu' : 'cpu';
      calls.push(`open ${file} ${where}`);
      if (over.bad?.includes(file)) throw new Error(`${file} is not a model (${where})`);
      if (gpu && over.broken?.includes(file)) throw new Error(`no device for ${file}`);
      return {
        run(input) {
          calls.push(`run ${file} ${where}`);
          if (gpu && failing.has(file)) throw new Error(`device removed in ${file}`);
          return model(file).run(input);
        },
        close: () => { calls.push(`close ${file} ${where}`); },
      };
    },
    close() { calls.push('close runtime'); },
  };
  return { calls, reasons, failing, nets: netsOf(runtime, 4, true, e => { reasons.push(e); }) };
}
const TENSOR: Tensor = { data: new Float32Array(1), dims: [1] };

test('用显卡：各模型均在显卡上加载和运行，不报告原因', () => {
  const g = gpuRuntime();
  assert.equal(g.nets.net('det.onnx').run(TENSOR), TENSOR);
  g.nets.net('rec.onnx').run(TENSOR);
  g.nets.unload();
  assert.deepEqual(g.calls, ['open det.onnx gpu', 'run det.onnx gpu', 'open rec.onnx gpu', 'run rec.onnx gpu', 'close det.onnx gpu', 'close rec.onnx gpu']);
  assert.deepEqual(g.reasons, []);
});

test('用显卡：模型无法在显卡上加载时改用处理器运行，原因仅报告一次；此后加载的模型使用处理器，释放后重新加载亦然', () => {
  const g = gpuRuntime({ broken: ['det.onnx', 'rec.onnx'] });
  g.nets.net('det.onnx').run(TENSOR);
  g.nets.net('rec.onnx');
  g.nets.unload();
  g.nets.net('det.onnx');
  assert.deepEqual(g.calls, [
    'open det.onnx gpu', 'open det.onnx cpu', 'run det.onnx cpu', 'open rec.onnx cpu', 'close det.onnx cpu', 'close rec.onnx cpu', 'open det.onnx cpu',
  ]);
  assert.deepEqual(g.reasons, ['no device for det.onnx']);
});

test('用显卡：运行出错时正常抛出，不改用处理器、不报告原因；释放后重新在显卡上加载', () => {
  const g = gpuRuntime({ failing: ['det.onnx'] });
  assert.throws(() => g.nets.net('det.onnx').run(TENSOR), /device removed in det\.onnx/);
  g.nets.unload();
  g.nets.net('det.onnx');
  assert.deepEqual(g.calls, ['open det.onnx gpu', 'run det.onnx gpu', 'close det.onnx gpu', 'open det.onnx gpu']);
  assert.deepEqual(g.reasons, []);
});

test('用显卡：处理器也无法加载的模型按处理器的错误抛出，不视为显卡不可用，其他模型仍使用显卡', () => {
  const g = gpuRuntime({ bad: ['det.onnx'] });
  assert.throws(() => g.nets.net('det.onnx'), /det\.onnx is not a model \(cpu\)/);
  g.nets.net('rec.onnx');
  assert.deepEqual([g.calls.at(-1), g.reasons], ['open rec.onnx gpu', []]);
});

// 假的连接：发给线程的消息、终止线程都按先后记下来，线程回的消息由测试给
function fakeLink() {
  const posted: ToWorker[] = [];
  const transfers: (readonly unknown[])[] = [];
  let message: (m: FromWorker) => void = () => {};
  const events: string[] = [];
  let down: (error: string | null) => void = () => {};
  const link: Link = {
    post: (m, transfer = []) => {
      posted.push(m);
      transfers.push(transfer);
      events.push(`post ${m.kind}`);
    },
    onMessage: fn => { message = fn; },
    onDown: fn => { down = fn; },
    close: () => {
      events.push('terminate');
      return Promise.resolve();
    },
  };
  return { link, posted, transfers, events, say: (m: FromWorker) => message(m), down: (error: string | null) => down(error), closed: () => events.filter(e => e === 'terminate').length };
}
function client(closeMs?: number) {
  const l = fakeLink();
  const logs: string[] = [];
  let changes = 0;
  const port = connect(l.link, (text, level = 'info') => { logs.push(`${level}: ${text}`); }, () => { changes++; }, closeMs);
  return { ...l, port, logs, changes: () => changes };
}
const never = new AbortController().signal;
const LINE = { quad: [0, 0, 9, 0, 9, 5, 0, 5], text: 'hi', score: 0.9, rtl: false } as const;
// promise 的最终状态；识别的结果只写各行
const outcome = (p: Promise<unknown>): Promise<string> => p.then(
  v => `ok ${JSON.stringify(v !== null && typeof v === 'object' && 'lines' in v ? v.lines : v)}`,
  (e: unknown) => `failed ${e instanceof Error ? e.message : String(e)}`,
);

test('调用端：每次识别分配一个编号，将位图(像素随消息转移)和所用模型组发给线程；lines 连同交回的位图返回给对应的识别，failed 使对应的识别失败', async () => {
  const c = client();
  const bitmap = sheet(1);
  const other = sheet(1);
  const first = c.port.read(bitmap, READER, PLAIN, never);
  const second = outcome(c.port.read(other, OTHER, PLAIN, never));
  assert.deepEqual(c.posted, [{ kind: 'read', job: 1, bitmap, reader: READER, enhance: PLAIN }, { kind: 'read', job: 2, bitmap: other, reader: OTHER, enhance: PLAIN }]);
  assert.deepEqual(c.transfers, [[bitmap.rgba.buffer], [other.rgba.buffer]]);
  c.say({ kind: 'ready', version: '1.24.4' });
  c.say({ kind: 'failed', job: 2, error: 'cannot open other.onnx' });
  const back = sheet(1);
  c.say({ kind: 'lines', job: 1, lines: [{ ...LINE }], bitmap: back, detMs: 12, recMs: 34 });
  c.say({ kind: 'lines', job: 1, lines: [], bitmap: sheet(0), detMs: 0, recMs: 0 });
  const seen = await first;
  assert.deepEqual(seen.lines, [LINE]);
  assert.equal(seen.bitmap, back);
  assert.equal(await second, 'failed cannot open other.onnx');
  assert.deepEqual(c.logs, ['info: onnxruntime 1.24.4 loaded', 'info: read 1 lines: detection 12 ms, recognition 34 ms']);
  assert.deepEqual([c.port.fault, c.changes()], [null, 0]);
});

test('调用端：中止时发送 cancel，该次识别以中止原因失败，此后到达的结果忽略；调用前已中止的不发送', async () => {
  const c = client();
  const stop = new AbortController();
  const running = outcome(c.port.read(sheet(1), READER, PLAIN, stop.signal));
  stop.abort(new Error('a newer shot'));
  assert.equal(await running, 'failed a newer shot');
  assert.deepEqual(c.posted.map(m => m.kind), ['read', 'cancel']);
  assert.deepEqual(c.posted[1], { kind: 'cancel', job: 1 });
  c.say({ kind: 'lines', job: 1, lines: [], bitmap: sheet(0), detMs: 0, recMs: 0 });
  assert.equal(await outcome(c.port.read(sheet(1), READER, PLAIN, stop.signal)), 'failed a newer shot');
  assert.equal(c.posted.length, 2);
  // 出了结果之后才中止的不发 cancel
  const later = new AbortController();
  const done = outcome(c.port.read(sheet(1), READER, PLAIN, later.signal));
  c.say({ kind: 'lines', job: 2, lines: [], bitmap: sheet(0), detMs: 0, recMs: 0 });
  await done;
  later.abort();
  assert.deepEqual(c.posted.map(m => m.kind), ['read', 'cancel', 'read']);
});

test('调用端：运行库加载不了时，在途的和之后的识别都失败，原因记在 fault 里、只记一次错', async () => {
  const c = client();
  const running = outcome(c.port.read(sheet(1), READER, PLAIN, never));
  const unloading = c.port.unload();
  c.say({ kind: 'broken', error: 'onnxruntime.dll is missing' });
  assert.equal(await running, 'failed cannot load onnxruntime: onnxruntime.dll is missing');
  await unloading;
  c.down(null);
  assert.equal(await outcome(c.port.read(sheet(1), READER, PLAIN, never)), 'failed cannot load onnxruntime: onnxruntime.dll is missing');
  await c.port.unload();
  assert.deepEqual([c.port.fault, c.port.crashed, c.changes()], ['cannot load onnxruntime: onnxruntime.dll is missing', false, 1]);
  assert.deepEqual(c.logs, ['error: cannot load onnxruntime: onnxruntime.dll is missing']);
  assert.deepEqual(c.posted.map(m => m.kind), ['read', 'unload']);
});

test('调用端：线程报告显卡不可用时记录一条警告，识别正常进行', async () => {
  const c = client();
  const running = outcome(c.port.read(sheet(1), READER, PLAIN, never));
  c.say({ kind: 'noGpu', error: 'no device' });
  c.say({ kind: 'lines', job: 1, lines: [], bitmap: sheet(0), detMs: 1, recMs: 2 });
  assert.equal(await running, 'ok []');
  assert.deepEqual([c.port.fault, c.changes(), c.logs], [null, 0, [
    'warn: cannot use the graphics card, recognition runs on the processor: no device', 'info: read 0 lines: detection 1 ms, recognition 2 ms',
  ]]);
});

test('调用端：线程出错或退出后，在途的和之后的识别都失败', async () => {
  const c = client();
  const running = outcome(c.port.read(sheet(1), READER, PLAIN, never));
  c.down('out of memory');
  assert.equal(await running, 'failed recognition thread stopped: out of memory');
  assert.equal(await outcome(c.port.read(sheet(1), READER, PLAIN, never)), 'failed recognition thread stopped: out of memory');
  assert.deepEqual([c.port.fault, c.changes(), c.logs], ['recognition thread stopped: out of memory', 1, ['error: recognition thread stopped: out of memory']]);
  // 出错后线程随即退出：仍视为出错(新建线程后可继续使用)
  c.down(null);
  assert.equal(c.port.crashed, true);
  const quit = client();
  assert.equal(quit.port.crashed, false);
  quit.down(null);
  assert.equal(await outcome(quit.port.read(sheet(1), READER, PLAIN, never)), 'failed recognition thread stopped: it exited');
  assert.deepEqual([quit.port.fault, quit.port.crashed], ['recognition thread stopped: it exited', true]);
  // 主动停止的线程退出不视为出错
  const stopped = client();
  const ending = stopped.port.stop();
  stopped.down(null);
  await ending;
  assert.equal(stopped.port.crashed, false);
});

test('调用端：unload 等待线程返回 unloaded，多次调用分别等待', async () => {
  const c = client();
  let done = 0;
  const first = c.port.unload().then(() => { done++; });
  const second = c.port.unload().then(() => { done++; });
  await settle();
  assert.equal(done, 0);
  c.say({ kind: 'unloaded' });
  await first;
  assert.equal(done, 1);
  c.say({ kind: 'unloaded' });
  await second;
  assert.deepEqual(c.posted, [{ kind: 'unload' }, { kind: 'unload' }]);
});

test('调用端：stop 发送 close，在途识别失败，线程自行退出后才返回，不强制终止；此后的识别立即失败', async () => {
  const c = client();
  const running = outcome(c.port.read(sheet(1), READER, PLAIN, never));
  const unloading = c.port.unload();
  let stopped = false;
  const stopping = c.port.stop().then(() => { stopped = true; });
  void c.port.stop();
  assert.equal(await running, 'failed recognition thread stopped');
  await unloading;
  await settle();
  assert.equal(stopped, false);
  assert.deepEqual(c.events, ['post read', 'post unload', 'post close']);
  c.down(null);
  await stopping;
  assert.equal(await outcome(c.port.read(sheet(1), READER, PLAIN, never)), 'failed recognition thread stopped');
  await c.port.unload();
  await c.port.stop();
  assert.deepEqual(c.events, ['post read', 'post unload', 'post close']);
  assert.deepEqual([c.closed(), c.port.fault, c.changes(), c.logs], [0, null, 0, []]);
});

test('调用端：线程已不可用时 stop 不发送 close，立即终止线程', async () => {
  const c = client();
  c.say({ kind: 'broken', error: 'onnxruntime.dll is missing' });
  await c.port.stop();
  await c.port.stop();
  assert.deepEqual(c.events, ['terminate']);
  const gone = client();
  gone.down('out of memory');
  await gone.port.stop();
  assert.deepEqual(gone.events, ['terminate']);
});

test('调用端：发了 close 之后线程到时限还没退出，记一句警告并终止它', async () => {
  const c = client(20);
  await c.port.stop();
  assert.deepEqual(c.events, ['post close', 'terminate']);
  assert.deepEqual(c.logs, ['warn: the recognition thread did not exit in 20 ms, terminating it']);
  assert.equal(c.port.fault, null);
});

test('调用端：线程释放模型和运行库时出错，或关闭过程中线程出错，各记录一条警告，不再终止线程', async () => {
  const c = client();
  const stopping = c.port.stop();
  c.say({ kind: 'closed', error: 'ReleaseEnv failed' });
  c.down(null);
  await stopping;
  assert.deepEqual(c.events, ['post close']);
  assert.deepEqual([c.logs, c.port.fault, c.changes()], [['warn: the recognition thread could not release its models: ReleaseEnv failed'], null, 0]);
  const crashed = client();
  const ending = crashed.port.stop();
  crashed.say({ kind: 'closed', error: null });
  crashed.down('out of memory');
  crashed.down(null);
  await ending;
  assert.deepEqual([crashed.events, crashed.logs], [['post close'], ['warn: the recognition thread failed while closing: out of memory']]);
});

test('调用端与线程联合测试：识别、取消、释放模型、停止', async () => {
  const f = fakeNets();
  let toClient: (m: FromWorker) => void = () => {};
  let down: (error: string | null) => void = () => {};
  const handle = runsOf(f.nets, m => toClient(m), () => { setImmediate(() => down(null)); });
  // 消息延迟一个事件循环送达，与真实线程相同，不在发送的同一调用中处理
  const link: Link = {
    post: m => { setImmediate(() => handle(m)); },
    onMessage: fn => { toClient = m => { setImmediate(() => fn(m)); }; },
    onDown: fn => { down = fn; },
    close: () => assert.fail('terminated'),
  };
  const port = connect(link, () => {}, () => {});
  const stop = new AbortController();
  const dropped = outcome(port.read(sheet(8), READER, PLAIN, stop.signal));
  const kept = port.read(sheet(2), READER, PLAIN, never);
  await tick();
  stop.abort(new Error('dropped'));
  assert.equal(await dropped, 'failed dropped');
  assert.deepEqual((await kept).lines.map(l => l.text), ['a', 'b']);
  await port.unload();
  assert.equal(f.calls.at(-1), 'unload');
  assert.ok(f.runs('rec.onnx') < Math.ceil(8 / REC_BATCH) + 1);
  const last = outcome(port.read(sheet(2), READER, PLAIN, never));
  await port.stop();
  assert.equal(await last, 'failed recognition thread stopped');
  assert.equal(f.calls.at(-1), 'close');
});

// 一次识别的流程：照设置处理位图，整张图输入检测模型得到各行的四边形，把每行取出来、按宽高比排好分批输入识别模型，解码成文字。
// 处理位图和运行模型时占用线程，因此在处理位图的每段之后、检测之后、每批识别之后各检查一次本次识别是否继续。
// 一行的上边取四边形里较平的那一对边中靠上的一条：倾斜的竖排行自上而下读取，倾斜超过 45° 的横排行将被视为竖排。
// 不判断行是否倒置(旋转 180° 的文字无法识别)。

import type { Bitmap } from '../../_shared/bitmap.ts';
import { decode, REC_MIN_SCORE } from './ocr-ctc.ts';
import { boxesOf } from './ocr-db.ts';
import type { Nets } from './ocr-engine.ts';
import { enhancing } from './ocr-enhance.ts';
import { detSize, detTensor, REC_BATCH, recTensor, recWidth, resize, warp } from './ocr-image.ts';
import type { Line, Quad, Reader } from './ocr-protocol.ts';
import type { Enhance } from './settings.ts';

export interface Read {
  lines: Line[];   // 按检测出的先后；置信度不到 REC_MIN_SCORE 的、没有字的不在里面
  detMs: number;   // 检测用的毫秒数(含处理位图和缩放)
  recMs: number;   // 识别用的毫秒数(含取出各行)
}

// original 是截下的位图，检测和识别用的都是照 enhance 处理过的那张(同宽高，四边形的坐标通用)。alive 返回本次识别是否继续(返回前让线程处理其他消息)；不再继续时返回 null。模型的输出不是预期的形状时抛出
export async function readText(nets: Nets, original: Bitmap, reader: Reader, enhance: Enhance, alive: () => Promise<boolean>, now: () => number = () => performance.now()): Promise<Read | null> {
  const started = now();
  if (!original.width || !original.height) return { lines: [], detMs: 0, recMs: 0 };
  const steps = enhancing(original, enhance);
  let step = steps.next();
  while (!step.done) {
    if (!await alive()) return null;
    step = steps.next();
  }
  const bitmap = step.value;
  const size = detSize(bitmap.width, bitmap.height);
  const map = nets.net(reader.det).run(detTensor(resize(bitmap, size.width, size.height)));
  // 检测模型的输出是 [1, 1, 高, 宽] 的概率图，和输入同宽高
  const [count, channels, height, width] = map.dims;
  if (map.dims.length !== 4 || count !== 1 || channels !== 1 || height !== size.height || width !== size.width) {
    throw new Error(`the detection model returned [${map.dims.join(', ')}], [1, 1, ${size.height}, ${size.width}] is needed`);
  }
  const boxes = boxesOf(map.data, size.width, size.height, bitmap);
  const detected = now();
  if (!await alive()) return null;

  const dict = nets.dict(reader.dict);
  const rec = nets.net(reader.rec);
  const found: { at: number; quad: Quad; image: Bitmap }[] = [];
  for (const [at, box] of boxes.entries()) {
    const image = warp(bitmap, box.quad);
    if (image) found.push({ at, quad: box.quad, image });
  }
  // 宽高比相近的排在一批里，补的空白少
  const queue = [...found].sort((a, b) => recWidth(a.image) - recWidth(b.image));
  const lines: (Line | undefined)[] = [];
  for (let from = 0; from < queue.length; from += REC_BATCH) {
    const batch = queue.slice(from, from + REC_BATCH);
    const out = rec.run(recTensor(batch.map(item => item.image)));
    // 识别模型的输出是 [行数, 步数, 类别数]，每一步是各类别的概率
    const [rows, steps, classes] = out.dims;
    if (out.dims.length !== 3 || rows !== batch.length || steps === undefined || classes === undefined) {
      throw new Error(`the recognition model returned [${out.dims.join(', ')}] for ${batch.length} lines`);
    }
    for (const [n, item] of batch.entries()) {
      const { text, score } = decode(out.data.subarray(n * steps * classes, (n + 1) * steps * classes), steps, classes, dict, reader.rtl);
      if (score >= REC_MIN_SCORE && text.trim()) lines[item.at] = { quad: item.quad, text: text.trim(), score, rtl: reader.rtl };
    }
    if (!await alive()) return null;
  }
  return { lines: lines.flatMap(line => line ?? []), detMs: Math.round(detected - started), recMs: Math.round(now() - detected) };
}

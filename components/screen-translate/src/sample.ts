// 测距样本：将无法测距的一次截图保存到磁盘，用于离线重算。一份样本是一个以时间命名的文件夹，
// 内有两只眼的图像(main.png、other.png)和重算所需的其余数据(shot.json)。仅保留最近的几份。

import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PNG } from 'pngjs';
import type { Bitmap } from '../../_shared/bitmap.ts';
import type { Rect } from './frame.ts';
import type { EyeShot } from './grab.ts';
import type { Line } from './ocr-protocol.ts';
import { RGBA_BYTES } from './palette.ts';

export const SAMPLES_FOLDER = ['screen-translate', 'failures'] as const;   // 各份样本所在的文件夹(数据文件夹里)
export const SAMPLES_KEPT = 5;                                             // 最多保留的份数
const RGB = 2;                                                             // PNG 的颜色类型：红、绿、蓝，无透明通道
const RGB_BYTES = 3;
const FAST = 1;                                                            // 压缩级别，耗时最短的一级
const NAME = /^\d{8}-\d{9}$/;                                              // 样本文件夹的名字：年月日-时分秒毫秒

// 一次无法测距的截图：main 为识别文字所用的图像，pair 为另一只眼的图像，lines 为识别出的各行，rect 为取景矩形，reason 为无法测距的原因
export interface Sample {
  main: EyeShot;
  pair: EyeShot;
  lines: readonly Line[];
  rect: Rect;
  reason: string;
}

// 样本文件夹的名字(本地时间)；按名字排序即按时间排序
export function sampleName(time: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  const day = `${time.getFullYear()}${two(time.getMonth() + 1)}${two(time.getDate())}`;
  return `${day}-${two(time.getHours())}${two(time.getMinutes())}${two(time.getSeconds())}${String(time.getMilliseconds()).padStart(3, '0')}`;
}

// 将位图写成 PNG。镜像纹理的透明通道没有意义，不写入；压缩在线程池中进行
async function writePng(file: string, { width, height, rgba }: Bitmap): Promise<void> {
  const rgb = Buffer.allocUnsafe(width * height * RGB_BYTES);
  for (let from = 0, to = 0; to < rgb.length; from += RGBA_BYTES, to += RGB_BYTES) {
    rgb[to] = rgba[from] ?? 0;
    rgb[to + 1] = rgba[from + 1] ?? 0;
    rgb[to + 2] = rgba[from + 2] ?? 0;
  }
  const png = new PNG({ colorType: RGB, inputColorType: RGB, inputHasAlpha: false, filterType: 0, deflateLevel: FAST, deflateStrategy: 0 });
  Object.assign(png, { width, height, data: rgb });
  await pipeline(png.pack(), createWriteStream(file));
}

// 保存一份样本到 dir 下名为 name 的文件夹，并删除超出份数的旧样本；返回该文件夹的路径
export async function saveSample(dir: string, name: string, { main, pair, lines, rect, reason }: Sample): Promise<string> {
  const folder = path.join(dir, name);
  await mkdir(folder, { recursive: true });
  await writePng(path.join(folder, 'main.png'), main.bitmap);
  await writePng(path.join(folder, 'other.png'), pair.bitmap);
  // 识别出的文字与重算无关，仅保存各行的位置
  const shot = {
    reason,
    rect,
    quads: lines.map(l => l.quad),
    main: { box: main.box, view: main.view },
    other: { box: pair.box, view: pair.view },
  };
  await writeFile(path.join(folder, 'shot.json'), `${JSON.stringify(shot, null, 2)}\n`);
  const saved = (await readdir(dir)).filter(n => NAME.test(n)).sort();
  for (const old of saved.slice(0, -SAMPLES_KEPT)) await rm(path.join(dir, old), { recursive: true, force: true });
  return folder;
}

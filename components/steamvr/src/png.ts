// PNG 解码：一张 PNG 解成 RGBA 像素(用 pngjs)。不是 PNG 文件、文件不完整时抛出带原因的 Error。

import { PNG } from 'pngjs';

// 一张位图：rgba 是像素(每像素 4 字节，不预乘透明度，自上而下逐行)
export interface Bitmap {
  width: number;
  height: number;
  rgba: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];   // PNG 文件开头的 8 个字节

// 解一张 PNG：调色板、灰度、RGB 的图像都展开成 RGBA，16 位的缩成 8 位。开头不是 PNG 的那 8 个字节时不交给 pngjs，直接抛出
export function decodePng(data: Uint8Array): Bitmap {
  if (data.length < SIGNATURE.length || SIGNATURE.some((byte, i) => data[i] !== byte)) throw new Error('not a PNG file');
  const { width, height, data: pixels } = PNG.sync.read(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  return { width, height, rgba: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.length) };
}

export const RGBA_BYTES = 4;   // 每像素的字节数：红、绿、蓝、不透明度各一字节

// 一张位图：rgba 是像素(每像素 RGBA_BYTES 字节，不预乘透明度，自上而下逐行)
export interface Bitmap {
  width: number;
  height: number;
  rgba: Uint8Array;
}

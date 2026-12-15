// 一张位图：rgba 是像素(每像素 4 字节，不预乘透明度，自上而下逐行)
export interface Bitmap {
  width: number;
  height: number;
  rgba: Uint8Array;
}

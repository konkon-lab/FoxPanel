// 识别文字用到的数据。

// 一行文字的四个角，输入图的像素：[左上 x, 左上 y, 右上 x, 右上 y, 右下 x, 右下 y, 左下 x, 左下 y]。
// 从它在图里的左上角起顺时针排，竖排的一行也一样；上边是较平的那一对边(和水平方向的夹角不超过 45°)里靠上的一条
export type Quad = readonly [number, number, number, number, number, number, number, number];

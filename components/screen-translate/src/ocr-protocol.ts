// 识别文字用到的数据：一行的四边形、识别出的一行和一组模型。

// 一行文字的四个角，输入图的像素：[左上 x, 左上 y, 右上 x, 右上 y, 右下 x, 右下 y, 左下 x, 左下 y]。
// 从它在图里的左上角起顺时针排，竖排的一行也一样；上边是较平的那一对边(和水平方向的夹角不超过 45°)里靠上的一条
export type Quad = readonly [number, number, number, number, number, number, number, number];

// 识别出的一行
export interface Line {
  quad: Quad;
  text: string;
  score: number;   // 各字的置信度的平均，0–1
  rtl: boolean;    // 这一行的文字从右往左写
}

// 一组模型：三个文件的绝对路径，和它认的文字的写法
export interface Reader {
  det: string;    // 检测模型
  rec: string;    // 识别模型
  dict: string;   // 识别模型的字典
  rtl: boolean;   // 它认的文字从右往左写
}

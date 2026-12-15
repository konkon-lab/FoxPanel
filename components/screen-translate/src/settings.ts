// 截图翻译的设置。

// 识别前对截取位图执行的处理项
export interface Enhance {
  contrast: boolean;   // 提高对比度
  sharpen: boolean;    // 锐化
  denoise: boolean;    // 降噪
}

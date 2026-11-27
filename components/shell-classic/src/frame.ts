// 经典外壳的尺寸(像素)和整块面板的宽度。

export const PAD = 16;     // 四边的留白
export const GAP = 10;     // 各块之间的间隔
export const SIDE = 340;   // 右侧面板的宽

// 外壳的样式里用的变量
export const FRAME_STYLE = { '--shell-pad': `${PAD}px`, '--shell-gap': `${GAP}px`, '--shell-side': `${SIDE}px` };

// 键区宽 layout 像素时整块面板的宽
export const panelWidth = (layout: number): number => PAD + layout + GAP + SIDE + PAD;

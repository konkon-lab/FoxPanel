// 虚拟麦克风的编号：组件以编号指定一支麦克风，编号从 0 开始。

export const MAX_MICS = 4;   // 核心接受的最大支数；实际有几支由后端决定

// 全部麦克风的编号：0 … MAX_MICS - 1
export const MIC_INDEXES: readonly number[] = Array.from({ length: MAX_MICS }, (_, i) => i);

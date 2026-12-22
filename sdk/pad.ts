// 手柄输入的约定：显示方在手柄输入期间把两只手柄的按键和右摇杆经 feed.input({ kind: 'signal', data }) 交给手柄输入面板，
// data 是一个 PadInput；面板页面用 ctx.panel.onSignal 接收并自己收窄。宿主只转发，不看内容。

// 手柄输入使用的键：扳机、握把、正面上方的键、正面下方的键、按下摇杆
export type PadKey = 'trigger' | 'grip' | 'high' | 'low' | 'stick';

// 手柄输入的一个事件：一只手按下或松开一个键；右摇杆推向一个方向(8 个方向，0 为正上方，按顺时针编号至 7)，null = 回中
export type PadInput =
  | { kind: 'key'; hand: 'left' | 'right'; key: PadKey; down: boolean }
  | { kind: 'tilt'; slot: number | null };

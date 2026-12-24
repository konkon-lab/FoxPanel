// 键区自身的状态：Shift(单次 / 锁定)、Caps、打开着的语言面板的位置。

import { reactive } from 'vue';

// 语言面板的左边和底边：到页面左边、底边的距离(像素)
export interface PanelAnchor {
  left: number;
  bottom: number;
}

export const ui = reactive({
  shift: false,        // 单次 Shift，输入一个字符后自动释放
  shiftLock: false,    // 连按两次 Shift 锁定
  caps: false,
  langAnchor: null as PanelAnchor | null,   // 语言面板的位置；null = 没有打开
});

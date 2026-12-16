// 键区自身的状态：Shift(单次 / 锁定)、Caps、语言面板是否打开。

import { reactive } from 'vue';

export const ui = reactive({
  shift: false,        // 单次 Shift，输入一个字符后自动释放
  shiftLock: false,    // 连按两次 Shift 锁定
  caps: false,
  langOpen: false,     // 语言选择面板打开
});

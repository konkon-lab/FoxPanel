// 主窗口中的账本：主进程推送的完整账本，以及「今天」所对应的日期(均为响应式)
import { shallowReactive, shallowRef } from 'vue';
import type { UsageBook } from '@konkon-lab/foxpanel-sdk';

export const ledger = shallowReactive<{ book: UsageBook }>({ book: {} });

// 今天：本地日期变了才更新(window.ts 定时比对)
export const today = shallowRef(new Date());

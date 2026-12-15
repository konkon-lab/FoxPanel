// 主进程部分和主窗口部分共用的类型，本文件不依赖 Node。

import type { Text } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';

export type Size = '1.7b' | '0.6b';      // 说话用的模型的大小
export const SIZES: readonly Size[] = ['1.7b', '0.6b'];

export type Pack = 'speak' | 'design';   // 一组一起下载、一起加载的模型：说话用的、设计音色用的
export const PACKS: readonly Pack[] = ['speak', 'design'];

export interface Voice {
  id: string;              // 文件夹名
  name: Text;
  description: Text;       // 设计它时写的描述
  preset: boolean;         // 组件内置，不可重命名或删除
}

// 一段文字，或各界面语言各一段
export const isText = (v: unknown): v is Text => typeof v === 'string' || (isObject(v) && Object.values(v).every(x => typeof x === 'string'));

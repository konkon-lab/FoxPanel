// 主窗口部分与主进程部分的连接，和界面使用的状态：语言信息、搜狗词库导入的进度。

import { reactive, watch } from 'vue';
import { ownMain } from '../../_shared/window/remote-state.ts';
import { parseLangsInfo, type LangsInfo } from './channels.ts';

const main = ownMain(parseLangsInfo);
export const { connect, send } = main;

// 语言信息：选择模式时界面立即更新(LangSection.vue)，主进程部分每发布一份即以该份为准
export const info = reactive<LangsInfo>({ langs: [], modes: {}, sogouWords: 0 });
watch(main.local, next => { if (next) Object.assign(info, next); }, { flush: 'sync' });

export const sogou = reactive({ importing: false, message: '' });

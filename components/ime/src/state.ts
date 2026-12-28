// 主窗口部分与主进程部分的连接，和界面使用的状态：语言信息、是否正在导入搜狗词库、个人词库。

import { computed, reactive, watch } from 'vue';
import { ownMain } from '../../_shared/window/remote-state.ts';
import { NO_WORDS, parseLangsInfo, WORDS, type LangsInfo, type WordsOp } from './channels.ts';

const main = ownMain(parseLangsInfo);
export const { connect, send } = main;

// 语言信息：选择模式时界面立即更新(LangSection.vue)，主进程部分每发布一份即以该份为准
export const info = reactive<LangsInfo>({ langs: [], modes: {}, sogou: { words: 0, importing: false, error: null }, words: NO_WORDS });
watch(main.local, next => { if (next) Object.assign(info, next); }, { flush: 'sync' });

// 正在导入搜狗词库；主进程部分重载、进程退出时导入随之中断，为假
export const importing = computed(() => main.current.value?.sogou.importing === true);

// 个人词库正在执行操作；主进程部分重载、进程退出时操作随之中断，为假
export const wordsBusy = computed(() => main.current.value?.words.busy === true);

// 发一个个人词库的操作
export const wordsOp = (op: WordsOp): void => send(WORDS, op);

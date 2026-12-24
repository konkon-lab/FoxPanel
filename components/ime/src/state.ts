// 主窗口部分与主进程部分的连接，和界面使用的状态：语言信息、是否正在导入搜狗词库。

import { computed, reactive, watch } from 'vue';
import { ownMain } from '../../_shared/window/remote-state.ts';
import { parseLangsInfo, type LangsInfo } from './channels.ts';

const main = ownMain(parseLangsInfo);
export const { connect, send } = main;

// 语言信息：选择模式时界面立即更新(LangSection.vue)，主进程部分每发布一份即以该份为准
export const info = reactive<LangsInfo>({ langs: [], modes: {}, sogou: { words: 0, importing: false, error: null } });
watch(main.local, next => { if (next) Object.assign(info, next); }, { flush: 'sync' });

// 正在导入搜狗词库；主进程部分重载、进程退出时导入随之中断，为假
export const importing = computed(() => main.current.value?.sogou.importing === true);

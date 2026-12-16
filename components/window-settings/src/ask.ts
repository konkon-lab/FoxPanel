// 关闭询问是否打开；宿主请求询问时打开(监听仅注册一次，组件重新加载时不重复注册)
import { ref } from 'vue';
import { fox } from '@konkon-lab/foxpanel-window';

export const asking = ref(false);

// 新版本弹窗中点击「稍后」的版本：本次运行中不再为其弹出(组件重新加载后仍保留)
export const dismissed = ref<string | null>(null);

const SKIP_KEY = 'foxpanel.update.skipped';   // 页面存储中记录已跳过版本的键

// 页面存储中记录的已跳过版本；无法读取或无记录时为 null
function stored(): string | null {
  try {
    return localStorage.getItem(SKIP_KEY);
  } catch {
    return null;
  }
}

// 新版本弹窗中点击「跳过此版本」的版本：此后不再为其弹出，记录在页面存储中
export const skipped = ref<string | null>(stored());

// 跳过 version 这个版本
export function skip(version: string): void {
  skipped.value = version;
  try {
    localStorage.setItem(SKIP_KEY, version);
  } catch { /* 无法保存时本次运行中仍不弹出 */ }
}

fox.onCloseAsk(() => { asking.value = true; });

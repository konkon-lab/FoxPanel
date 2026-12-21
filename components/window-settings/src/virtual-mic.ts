// 设置页「虚拟麦克风」一节的数据：主进程提供的虚拟麦克风情况(加载时读取一次，其后随推送更新；推送仅订阅一次)，
// 以及恢复录音音量、安装驱动、打开 VB-CABLE 的网站
import { shallowRef } from 'vue';
import { fox } from '@konkon-lab/foxpanel-window';
import type { MicView } from './mic-view.ts';

// VB-CABLE 的网站：介绍和捐赠均在此处
export const CABLE_SITE = 'https://vb-cable.com';

// 最新的情况；尚未读到时为 null
export const micView = shallowRef<MicView | null>(null);

let pushed = false;   // 已收到过推送：此后的变化均会推送，读取返回的情况可能更旧，不采用

fox.onVirtualMic(view => {
  pushed = true;
  micView.value = view;
});

// 读取一次当时的情况；无法读取时等待推送
async function load(): Promise<void> {
  try {
    const view = await fox.virtualMic();
    if (!pushed) micView.value = view;
  } catch { /* 等待推送 */ }
}
void load();

// 将编号为 mic 的一支的录音音量恢复为 0 dB 并取消静音
export function resetGain(mic: number): void {
  void fox.virtualMicAct({ action: 'gain', mic });
}

// 以管理员身份运行驱动的安装程序(系统显示确认窗口)；进展和结果经推送送达
export function install(): void {
  void fox.virtualMicAct({ action: 'install' });
}

// 在浏览器中打开 VB-CABLE 的网站
export function openSite(): void {
  void fox.openExternal(CABLE_SITE);
}

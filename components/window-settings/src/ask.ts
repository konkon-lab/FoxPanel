// 关闭询问是否打开；宿主请求询问时打开(监听仅注册一次，组件重新加载时不重复注册)。勾选「记住」的选择的保存
import { ref } from 'vue';
import { fox } from '@konkon-lab/foxpanel-window';
import type { CloseAction } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';

const ID = 'yanuo.window-settings';   // 本组件的 id，日志的来源

export const asking = ref(false);

fox.onCloseAsk(() => { asking.value = true; });

// 将选择 action 保存为应用设置的「关闭窗口时」；保存失败时记一行警告
export async function keepChoice(action: CloseAction): Promise<void> {
  try {
    await fox.setApp({ closeAction: action });
  } catch (e) {
    fox.logWrite(ID, `close action save failed: ${errorText(e)}`, 'warn');
  }
}

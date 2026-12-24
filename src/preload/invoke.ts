// 两个 preload 等待结果的 IPC 调用：主进程一侧出错时，页面得到的错误文字与主进程抛出的相同。

import { errorText } from '../shared/util.ts';

export type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>;

// 错误转成文字时加在前面的名称和错误码，如 TypeError [ERR_INVALID_ARG_TYPE]:
const NAME = /^\w*Error(?: \[\w+\])?: /;

// 调用通道 channel 失败的文字：移除 Electron 加的前缀和错误的名称；没有前缀的原样给出
function reasonOf(channel: string, e: unknown): string {
  const text = errorText(e);
  const prefix = `Error invoking remote method '${channel}': `;
  return text.startsWith(prefix) ? text.slice(prefix.length).replace(NAME, '') : text;
}

// 包一层 ipcRenderer.invoke：失败时以上述文字拒绝
export const plainInvoke = (invoke: Invoke): Invoke => async (channel, ...args) => {
  try {
    return await invoke(channel, ...args);
  } catch (e) {
    throw new Error(reasonOf(channel, e));
  }
};

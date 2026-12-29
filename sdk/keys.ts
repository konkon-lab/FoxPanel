// 按键渲染的约定：面板页面里的服务 keys，由预装的按键渲染组件提供，要 inject；清单写 requires: { "keys": {} }。

import type { PageContext } from '../src/shared/public/page.ts';

export interface KeysService {
  // 把布局 JSON 画进布局组件 part 的插槽，返回卸载函数；layout = 布局组件的 JSON，由按键渲染校验
  mount(part: PageContext, layout: unknown): () => void;
  // 语言键按下时做的事：开着的语言有两种时换成另一种；多于两种时开或关语言面板(从 key 上方弹出，左边对齐它，列出各种语言)；
  // 只有一种时不做。自己画键的布局组件的语言键也调它，和按布局 JSON 画的键盘一个行为；key = 按下的那个键的元素
  langKey(key: HTMLElement): void;
  // 在空格键的元素 key 里挂上按住说话的浮窗(浮在它正上方，由按住按键开始的一次语音输入期间显示)，返回卸载函数。
  // 自己画键的布局组件的空格键调它；key 的定位须为 relative
  voiceFloat(key: HTMLElement): () => void;
}

declare module '../src/shared/public/page.ts' {
  interface PageServices {
    keys: KeysService;   // 要 inject
  }
}

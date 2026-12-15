// 页面的外观(深色、界面语言)和按它取文案的 i18n 服务：面板页面宿主和画布页面宿主共用。
// 此处不访问 window：宿主页自行向宿主获取外观并接收外观通知，写进 look。

import { reactive, watchEffect } from 'vue';
import type { I18nService } from '@konkon-lab/foxpanel-sdk';
import { textOf } from '../shared/manifest.ts';
import type { PageLook } from '../shared/types.ts';

// 该页的外观：宿主发送新外观时更新
export const look = reactive<PageLook>({ dark: false, locale: 'zh-Hans' });

// 宿主的全局服务 i18n：按这一页的界面语言取文案
export const i18nService: I18nService = {
  get locale() { return look.locale; },
  text: t => textOf(t, look.locale),
};

// 随外观更新的元素所需的成员
export interface LookTarget {
  lang: string;
  classList: { toggle(name: string, on: boolean): unknown };
}

// 文档(page)和这些元素跟着外观：界面语言写进 lang(按语言选字体)，元素在深色时带 dark 类
export function followLook(page: { lang: string }, els: readonly LookTarget[]): void {
  watchEffect(() => {
    page.lang = look.locale;
    for (const el of els) {
      el.lang = look.locale;
      el.classList.toggle('dark', look.dark);
    }
  });
}

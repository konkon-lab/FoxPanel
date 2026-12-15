// 页面的外观(深色、界面语言)和按它取文案的 i18n 服务。
// 此处不访问 window：宿主页自行向宿主获取外观并接收外观通知，写进 look。

import { reactive } from 'vue';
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

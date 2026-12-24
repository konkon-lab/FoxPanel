// 主窗口给页面组件的模块 @konkon-lab/foxpanel-window：宿主的数据(store)、主进程接口(fox)、文案(t、locale)、跳转(nav、openPage、beforeNavigate)、已注册的页面(windows)、建登记表(createTable)，
// 组件常用的函数：多语言文字取值(textOf)、配置项是否显示(isVisible)、由清单定组件的形式(shapeOf)、定义文案表(defineMessages)、比较版本号(compareVersions)，
// 以及按 Schema 画一项设置的控件(SettingControl，只发 update)和改一项设置并保存(setConfig)。
// 宿主启动时挂到 globalThis 上，共享库里的 window.js 再按名字转成模块导出。

import { componentName, fox, store } from './store.ts';
import { locale, text as t } from './i18n/index.ts';
import { beforeNavigate, nav, openPage } from './nav.ts';
import { createTable } from './table.ts';
import { windows } from './windows.ts';
import { setConfig } from './controls/fields.ts';
import SettingControl from './controls/SettingControl.vue';
import { WINDOW_API_GLOBAL, type WindowApiName } from '../shared/window-api.ts';
import { shapeOf, textOf } from '../shared/manifest.ts';
import { isVisible } from '../shared/schema.ts';
import { defineMessages } from '../shared/messages.ts';
import { compareVersions } from '../shared/version.ts';

export { beforeNavigate, compareVersions, componentName, createTable, defineMessages, fox, isVisible, locale, nav, openPage, setConfig, SettingControl, shapeOf, store, t, textOf, windows };

const api: Record<WindowApiName, unknown> = {
  store, fox, t, locale, nav, openPage, beforeNavigate, componentName, windows, createTable, textOf, isVisible, shapeOf, defineMessages, compareVersions, SettingControl, setConfig,
};

export function installWindowApi(): void {
  (globalThis as Record<string, unknown>)[WINDOW_API_GLOBAL] = api;
}

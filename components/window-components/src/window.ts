// 主窗口页面「组件管理」：注册侧栏入口和页面，提供 components 服务(组件树、显示名、打开详情、组件详情各节的登记表、安装流程、最近的错误)；
// 开发者模式在有设置组件时登记到设置页「常规」，否则显示在本组件的详情里。

import { Puzzle } from '@lucide/vue';
import type { WindowComponentsService, WindowContext } from '@konkon-lab/foxpanel-sdk';
import { defineAll, textFrom } from '../../_shared/window/i18n.ts';
import { messages } from './i18n.ts';
import { nameOf, tree } from './comp-tree.ts';
import { devModeRow } from './dev-mode.ts';
import { confirmInstall, installMenu, market, onInstallMenu, pending } from './install.ts';
import own from './locales.ts';
import { lastError } from './ops.ts';
import { sections } from './sections.ts';
import { openComponent, openGroup, PAGE } from './selection.ts';
import { settingsService } from './settings.ts';
import ComponentsPage from './ComponentsPage.vue';
import DevModeSection from './DevModeSection.vue';

const service: WindowComponentsService = {
  get tree() { return tree.value; },
  nameOf,
  openComponent,
  openGroup,
  sections,
  get error() { return lastError.value; },
  set error(v: string) { lastError.value = v; },
  get installMenu() { return installMenu.value; },
  install: onInstallMenu,
  get pending() { return pending.value; },
  confirm: confirmInstall,
};

export default {
  name: 'yanuo.window-components',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    ctx.provide('components', service);
    ctx.window.page({ id: PAGE, title: textFrom(own, 'comp.title'), icon: Puzzle, component: ComponentsPage, order: 1 });
    ctx.window.add(sections, { component: DevModeSection, order: 0 });
    ctx.inject(['settings'], inner => {
      const sub = inner as WindowContext;
      const general = sub.settings.sections.general;
      sub.effect(() => sub.window.settings({ ...general, order: general.order + 3, rows: [devModeRow] }));
      settingsService.value = sub.settings;
      sub.effect(() => () => { settingsService.value = null; });
    });
    ctx.inject(['market'], inner => {
      const sub = inner as WindowContext;
      market.value = sub.market;
      sub.effect(() => () => { market.value = null; });
    });
  },
};

// 设置组件：注册侧栏入口「设置」(排在最后)和设置页，提供 settings 服务(三节、配置项是否在设置页编辑)；宿主保存的界面语言和应用设置(app-rows.ts)
// 分别登记到「常规」「外观」「更新与关于」；「显卡」一节选择页面渲染所用的显卡，「虚拟麦克风」一节显示虚拟麦克风的情况、安装和录音音量；
// 「更新与关于」另含版本和检查更新、数据文件夹；关闭询问对话框和新版本弹窗置于整个窗口之上(插槽 app)。

import { Settings } from '@lucide/vue';
import { windows } from '@konkon-lab/foxpanel-window';
import type { SettingDef, WindowContext, WindowSettingsService } from '@konkon-lab/foxpanel-sdk';
import { holdComponents } from '../../_shared/window/components-service.ts';
import { defineAll, textFrom } from '../../_shared/window/i18n.ts';
import { aboutRows, generalRows, lookRows } from './app-rows.ts';
import { isDrawable } from './drawable.ts';
import { ABOUT, GENERAL, LOOK } from './sections.ts';
import { messages } from './i18n.ts';
import { keepSkipped } from './skipped.ts';
import own from './locales.ts';
import SettingsPage from './SettingsPage.vue';
import DataDir from './DataDir.vue';
import GraphicsRow from './GraphicsRow.vue';
import UpdateRow from './UpdateRow.vue';
import VirtualMicRows from './VirtualMicRows.vue';
import CloseDialog from './CloseDialog.vue';
import UpdateDialog from './UpdateDialog.vue';

export default {
  name: 'yanuo.window-settings',
  apply(ctx: WindowContext) {
    defineAll(ctx, ...messages);
    const service: WindowSettingsService = {
      sections: { general: GENERAL, look: LOOK, about: ABOUT },
      edits: (owner: string, def: SettingDef) => isDrawable(def) && windows.settings.some(s => s.owner === owner && (s.keys === null || s.keys.includes(def.key))),
    };
    ctx.provide('settings', service);
    ctx.inject(['components'], inner => holdComponents(inner as WindowContext));
    ctx.window.page({ id: 'settings', title: textFrom(own, 'settings.title'), icon: Settings, component: SettingsPage, order: 100 });
    ctx.window.settings({ ...GENERAL, rows: generalRows });
    ctx.window.settings({ id: 'graphics', title: textFrom(own, 'graphics.title'), order: 5, component: GraphicsRow });
    ctx.window.settings({ id: 'virtual-mic', title: textFrom(own, 'vm.title'), order: 6, component: VirtualMicRows });
    ctx.window.settings({ ...LOOK, rows: lookRows });
    ctx.window.settings({ ...ABOUT, rows: aboutRows, component: UpdateRow });
    ctx.window.settings({ ...ABOUT, order: ABOUT.order + 1, component: DataDir });
    keepSkipped(ctx);
    ctx.window.slot({ type: 'app', component: CloseDialog });
    ctx.window.slot({ type: 'app', component: UpdateDialog });
  },
};

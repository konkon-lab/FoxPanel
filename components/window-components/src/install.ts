// 安装组件：市场已启用时转到市场页；选择 zip → 解压并校验 → 待确认；开发者模式下从文件夹加载。各页的「安装组件」按钮共用。

import { computed, ref, shallowRef } from 'vue';
import { fox, store } from '@konkon-lab/foxpanel-window';
import type { PendingInstall, WindowMarketService } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';
import { lastError, run } from './ops.ts';
import { failureText } from '../../_shared/window/unusable.ts';

// 市场提供的 market 服务，市场没有启用时为 null
export const market = shallowRef<WindowMarketService | null>(null);

// 选好、等确认的安装
export const pending = ref<PendingInstall | null>(null);

// 选一个 zip：检查通过的等确认，取消选择时什么都不做
async function pick(): Promise<void> {
  lastError.value = '';
  const r = await fox.compPick();
  if (r.ok) pending.value = { manifest: r.manifest, code: r.code, replaces: r.replaces };
  else if (!('cancelled' in r)) lastError.value = failureText(r);
}

// 确认(执行安装)或取消待确认的安装
export async function confirmInstall(ok: boolean): Promise<void> {
  pending.value = null;
  await run(fox.compInstall(ok));
}

// 「安装组件」下拉菜单的项
export const installMenu = computed(() => [
  ...(market.value ? [{ key: 'market', label: t('cp.installMarket') }] : []),
  { key: 'zip', label: t('cp.installZip') },
  ...(store.settings.components.devMode ? [{ key: 'dev', label: t('comp.devAdd') }] : []),
]);

export function onInstallMenu(key: string): void {
  if (key === 'market') market.value?.open();
  else if (key === 'zip') void pick();
  else if (key === 'dev') void run(fox.compDevAdd());
}

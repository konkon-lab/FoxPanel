// 新版本弹窗中点击「稍后」和「跳过此版本」的版本；组件重新加载后沿用，跳过的版本另外保存在本组件的数据里。

import { ref, watch } from 'vue';
import type { WindowContext } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';

const KEY = 'skippedVersion';   // 组件数据里的键

// 点击「稍后」的版本：本次运行中不再为其弹出
export const dismissed = ref<string | null>(null);

// 点击「跳过此版本」的版本：此后不再为其弹出，没有时为 null；尚未从组件数据读出时为 undefined，此时弹窗不显示
export const skipped = ref<string | null>();

// 读出保存的版本，此后每次改变时保存，ctx 卸载时停止；读取失败时按没有处理，读取、保存失败各记一行警告
export function keepSkipped(ctx: WindowContext): void {
  ctx.effect(() => watch(skipped, (version, before) => {
    if (before === undefined) return;
    ctx.storage.set(KEY, version).catch((e: unknown) => ctx.log(`skipped version save failed: ${errorText(e)}`, 'warn'));
  }));
  if (skipped.value === undefined) void load(ctx);
}

async function load(ctx: WindowContext): Promise<void> {
  let saved: unknown = null;
  try {
    saved = await ctx.storage.get(KEY);
  } catch (e) {
    ctx.log(`skipped version load failed: ${errorText(e)}`, 'warn');
  }
  if (skipped.value === undefined) skipped.value = typeof saved === 'string' ? saved : null;
}

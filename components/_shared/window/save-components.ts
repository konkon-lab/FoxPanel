// 设置行(WindowSettingRow 的 set、设置页的配置项)用：把对组件设置的一个改动交给宿主保存，保存失败时抛出原因。

import { fox } from '@konkon-lab/foxpanel-window';
import type { ComponentPatch } from '@konkon-lab/foxpanel-sdk';

export async function saveComponents(patch: ComponentPatch): Promise<void> {
  const r = await fox.compSet(patch);
  if (!r.ok) throw new Error(r.error);
}

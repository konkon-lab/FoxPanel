// 组件页各处操作共用的出错提示：最近一次操作的错误(显示于右栏上方)，以及将操作结果写入该错误的包装函数。

import { ref } from 'vue';
import { fox } from '@konkon-lab/foxpanel-window';
import type { ComponentPatch, ComponentResult, ComponentRow, PackInfo } from '@konkon-lab/foxpanel-sdk';
import { packLead } from '../../_shared/window/packs.ts';

// 最近一次操作的错误，空 = 没有
export const lastError = ref('');

// 等待操作完成：开始时清除上一次的错误，出错时写入 lastError；返回是否成功
export async function run(op: Promise<ComponentResult>): Promise<boolean> {
  lastError.value = '';
  const r = await op;
  if (!r.ok) lastError.value = r.error;
  return r.ok;
}

// 改组件设置
export const patch = (p: ComponentPatch): Promise<boolean> => run(fox.compSet(p));

// 列表中组件的开关：同类仅启用一个的组件只能选用，其余组件可启用或停用
export function setOn(r: Pick<ComponentRow, 'id' | 'single'>, on: boolean): void {
  if (r.single !== undefined) {
    if (on) void patch({ kind: 'use', id: r.id });
    return;
  }
  void patch({ kind: 'on', id: r.id, on });
}

// 列表中组件开关显示的值：同类仅启用一个的组件以是否为当前选用者为准
export const isOn = (r: Pick<ComponentRow, 'single' | 'active' | 'on'>): boolean => (r.single !== undefined ? r.active : r.on);

// 卸载整个组合包(对领头的组件发卸载)；返回是否成功
export function removePack(p: PackInfo): Promise<boolean> {
  const lead = packLead(p);
  return lead === undefined ? Promise.resolve(false) : run(fox.compRemove(lead));
}

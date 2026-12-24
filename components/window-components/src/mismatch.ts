// 组件详情里服务版本不符的提示(ComponentRow.mismatches 每项一条)：文字和「改用」按钮。

import type { ComponentRow, ServiceMismatch } from '@konkon-lab/foxpanel-sdk';
import { chosenNameOfId, listedNameOfId } from '../../_shared/window/packs.ts';
import type { ChoosePatch } from './chosen.ts';
import { nameOf } from './comp-tree.ts';
import { t } from './i18n.ts';

// 一条提示：use 为改用另一个提供者的按钮和它发的改动，没有符合的提供者时为 null
export interface MismatchNotice {
  service: string;
  text: string;
  use: { title: string; choose: ChoosePatch } | null;
}

// 没有加载的原因，和应更新哪个组件；name 是组件的名字，provider 是服务的提供者的名字
function reasonText({ service, reason, range }: ServiceMismatch, name: string, provider: string): string {
  switch (reason.kind) {
    case 'unversioned': return t('cp.mismatch.unversioned', { service, provider, range });
    case 'old': return t('cp.mismatch.old', { service, provider, version: reason.version, needs: reason.needs });
    case 'new': return t('cp.mismatch.new', { service, provider, version: reason.version, range, name });
  }
}

// 组件 row 的各条提示：原因之后，服务是可选的时写明停用提供者也能运行，装着另一个符合的提供者时写明它提供的版本
export function mismatchNotices(row: ComponentRow): MismatchNotice[] {
  const name = nameOf(row);
  return row.mismatches.map(m => {
    const provider = chosenNameOfId(m.provider);
    let text = reasonText(m, name, provider);
    // 停用的是提供者自身：组合包按整包更新，包内的组件单独停用
    if (m.optional) text = t('cp.mismatch.optional', { text, provider: listedNameOfId(m.provider), name });
    if (m.other === null) return { service: m.service, text, use: null };
    const other = chosenNameOfId(m.other.id);
    return {
      service: m.service, text: t('cp.mismatch.other', { text, other, version: m.other.version }),
      use: { title: t('cp.mismatch.use', { other }), choose: { kind: 'choose', key: m.service, id: m.other.id } },
    };
  });
}

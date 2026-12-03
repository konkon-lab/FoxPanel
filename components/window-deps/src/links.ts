// 依赖图里组件之间的线：提供服务的组件 → 必需它的组件(清单 requires)，选用的组件 → 选用它的组件(清单的 provider 设置项)。

import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';

// 一条线的两头(组件 id)：from 提供服务，to 用它
export interface ServiceLink {
  from: string;
  to: string;
}

// rows(图里画着的组件)之间的线，按各行的顺序：另一头不在 rows 里的不连；同一对组件之间不管必需几个服务、选用几次都只连一条
export function serviceLinks(rows: readonly ComponentRow[]): ServiceLink[] {
  const shown = new Set(rows.map(r => r.id));
  return rows.flatMap(r => {
    const from = new Set([...r.requires ?? [], ...r.picks ?? []].flatMap(s => (s.id && shown.has(s.id) ? [s.id] : [])));
    return [...from].map(id => ({ from: id, to: r.id }));
  });
}

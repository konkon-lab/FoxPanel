// 组件的 ctx.diagnostics：订阅宿主的诊断摘要、确认已处理的记录。

import type { DiagnosticsService } from '@konkon-lab/foxpanel-sdk';
import type { Diagnostic } from '../shared/host-protocol.ts';
import type { Link } from './link.ts';
import type { Owned } from './owned.ts';

type DiagnosticListener = Parameters<DiagnosticsService['on']>[0];

export interface DiagnosticsPart {
  serviceFor(id: string, owner: Owned, run: string): DiagnosticsService;   // 一个组件的 ctx.diagnostics；run 是本次应用运行的标识
  receive(id: string, token: number, event: Diagnostic): void;            // 宿主发来的一条诊断摘要(组件 id、订阅号)
}

export function diagnosticsPart({ post, guard }: Link): DiagnosticsPart {
  let nextToken = 0;
  const listeners = new Map<string, { token: number; fn: DiagnosticListener }>();   // 组件 id → 它的订阅
  return {
    // 订阅号隔开同一个组件的不同加载，旧回调不能确认新订阅的记录。
    serviceFor: (id, owner, run) => ({
      run,
      on(fn) {
        if (listeners.has(id)) throw new Error('已订阅诊断记录');
        const token = ++nextToken;
        listeners.set(id, { token, fn });
        post({ t: 'diagnostics', action: 'watch', component: id, token });
        return owner.add(() => {
          if (listeners.get(id)?.token !== token) return;
          listeners.delete(id);
          post({ t: 'diagnostics', action: 'stop', component: id, token });
        });
      },
      reset() {
        listeners.delete(id);
        post({ t: 'diagnostics', action: 'reset', component: id, token: 0 });
      },
    }),
    receive(id, token, event) {
      const listener = listeners.get(id);
      if (listener?.token !== token) return;
      const key = event.id;
      guard(id, 'diagnostic', () => listener.fn(event, () => {
        if (listeners.get(id) === listener) post({ t: 'diagnostics', action: 'ack', component: id, token, event: key });
      }));
    },
  };
}

// 适用的程序版本：包根清单(单个组件的 component.json，组合包的 pack.json)的 sdk 是版本范围，按它判断包能否用于当前程序。

import type { UnusableReason } from '../../shared/public/components.ts';
import { compareVersions, fitOf, isRange, lowestOf } from '../../shared/version.ts';

// 清单带 sdk 的第一个程序版本。更早的程序不认识这种清单，含当前程序的范围里不能再含它们
export const SDK_SINCE = '0.5.0-beta.1';

const refuse = (reason: UnusableReason): { ok: false; reason: UnusableReason } => ({ ok: false, reason });
const invalid = (error: string): ReturnType<typeof refuse> => refuse({ kind: 'invalid', errors: [error] });

// 清单里的 sdk 是否含程序版本 app：含时给出该范围，否则给出不能使用的原因。
// 范围合格而不含 app 时只报程序太旧或太新，因此只适用于更早程序的包报程序太新
export function checkSdk(sdk: unknown, app: string): { ok: true; sdk: string } | { ok: false; reason: UnusableReason } {
  if (sdk === undefined || (typeof sdk === 'string' && !sdk.trim())) return refuse({ kind: 'missing' });
  if (typeof sdk !== 'string' || !isRange(sdk)) return invalid(`sdk 的 ${JSON.stringify(sdk)} 不是版本范围`);
  const lowest = lowestOf(sdk);
  if (lowest === null) return invalid(`sdk 的范围 ${sdk} 不含任何版本`);
  const fit = fitOf(app, sdk);
  if (fit !== 'fits') return refuse(fit === 'old' ? { kind: 'appOld', needs: lowest } : { kind: 'appNew', range: sdk });
  if (compareVersions(lowest, SDK_SINCE) < 0) return invalid(`sdk 的范围 ${sdk} 含 ${SDK_SINCE} 之前的程序版本，那些版本不认识这份清单`);
  return { ok: true, sdk };
}

// 不能使用的原因在日志里的写法
export function reasonLog(reason: UnusableReason): string {
  switch (reason.kind) {
    case 'missing': return 'sdk is not declared';
    case 'appOld': return `needs app ${reason.needs} or later`;
    case 'appNew': return `only supports app ${reason.range}`;
    case 'invalid': return reason.errors.join('; ');
  }
}

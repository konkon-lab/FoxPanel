// 适用的程序版本：包根清单(单个组件的 component.json，组合包的 pack.json)的 sdk 是版本范围，按它判断包能否用于当前程序。

import type { UnusableReason } from '../../shared/public/components.ts';
import { compareVersions, fitOf, isRange, lowestOf } from '../../shared/version.ts';

// 清单带 sdk 的第一个程序版本。更早的程序不认识这种清单，范围里不能含它们
export const SDK_SINCE = '0.5.0-beta.1';

const invalid = (error: string): UnusableReason => ({ kind: 'invalid', errors: [error] });

// 清单里的 sdk 是否含程序版本 app：含时为 null，否则为不能使用的原因
export function sdkIssue(sdk: unknown, app: string): UnusableReason | null {
  if (sdk === undefined || (typeof sdk === 'string' && !sdk.trim())) return { kind: 'missing' };
  if (typeof sdk !== 'string' || !isRange(sdk)) return invalid(`sdk 的 ${JSON.stringify(sdk)} 不是版本范围`);
  const lowest = lowestOf(sdk);
  if (lowest === null) return invalid(`sdk 的范围 ${sdk} 不含任何版本`);
  if (compareVersions(lowest, SDK_SINCE) < 0) return invalid(`sdk 的范围 ${sdk} 含 ${SDK_SINCE} 之前的程序版本，那些版本不认识这份清单`);
  const fit = fitOf(app, sdk);
  if (fit === 'fits') return null;
  return fit === 'old' ? { kind: 'appOld', needs: lowest } : { kind: 'appNew', range: sdk };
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

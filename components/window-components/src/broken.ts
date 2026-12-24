// 「不能使用」页里一个包的文字：版本、不能使用的原因和处理办法，卸载前的确认文字。

import { store } from '@konkon-lab/foxpanel-window';
import type { UnusableInstalled } from '@konkon-lab/foxpanel-sdk';
import { reasonText } from '../../_shared/window/unusable.ts';
import { t } from './i18n.ts';

// 原因和处理办法：程序太旧时更新程序；开发文件夹修改清单；其余等待新版本，从 npm 装的在市场中更新，zip 装的另行安装
function reasonAndRemedy({ reason, dev, npm }: UnusableInstalled): string {
  const text = reasonText(reason);
  if (reason.kind === 'appOld') return t('cp.broken.updateApp', { reason: text });
  if (dev) return reason.kind === 'invalid' ? text : t('cp.broken.editManifest', { reason: text });
  return t(npm === undefined ? 'cp.broken.updateZip' : 'cp.broken.updateNpm', { reason: text });
}

// 名称之后的一段：版本(无法读取时没有)、原因和处理办法；部分语言在原因前加间隔号
export const brokenText = (u: UnusableInstalled): string =>
  [...(u.version === null ? [] : [u.version]), t('cp.broken.line', { text: reasonAndRemedy(u) })].join(' ');

// 同 id 的另一份还装着，不论能否使用；卸载 u 时该组件的设置、密钥和数据保留(与主进程的 forget 一致)
const heldElsewhere = (u: UnusableInstalled, id: string): boolean =>
  store.comps.rows.some(r => r.id === id) || store.comps.unusable.some(o => o.folder !== u.folder && o.ids.includes(id));

// 卸载 u 前的确认文字：设置、密钥和数据随之删除的组件数；均不删除时写明保留
export function uninstallText(u: UnusableInstalled): string {
  const n = u.ids.filter(id => !heldElsewhere(u, id)).length;
  if (n === 0) return t('cp.broken.uninstallKept');
  return u.ids.length > 1 ? t('cp.broken.uninstallPack', { n }) : t('cp.broken.uninstall');
}

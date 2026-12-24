// 不能使用的组件包的说明：包的名称和版本、原因；版本下拉里各版本的文字；安装失败时显示的文字；装着的包能否更新到一个版本。

import { compareVersions, locale, store, textOf } from '@konkon-lab/foxpanel-window';
import type { InstallResult, MarketVersion, UnusablePackage, UnusableReason } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';

export const BROKEN_KEY = 'd:broken';   // 组件页列出不能使用的包的「不能使用」一段的 key

// 包的名称和版本；版本无法读取时只有名称
export const unusableTitle = ({ name, version }: Pick<UnusablePackage, 'name' | 'version'>): string =>
  [textOf(name, locale.value), ...(version === null ? [] : [version])].join(' ');

// 不能使用的原因，一句
export function reasonText(reason: UnusableReason): string {
  switch (reason.kind) {
    case 'missing': return t('comp.unusable.missing');
    case 'appOld': return t('comp.unusable.appOld', { needs: reason.needs, app: store.version });
    case 'appNew': return t('comp.unusable.appNew', { range: reason.range, app: store.version });
    case 'invalid': return t('comp.unusable.invalid', { errors: reason.errors.join('；') });
  }
}

// 版本下拉里一项的文字：版本号，不能用于当前程序的附原因
export const versionLabel = ({ version, reason }: MarketVersion): string => (reason === null ? version : `${version} · ${reasonText(reason)}`);

// 操作失败时显示的文字：包不能使用时是包名和原因，其他失败是主进程给的错误
export const failureText = (r: Exclude<InstallResult, { ok: true }>): string =>
  ('error' in r ? r.error : `${unusableTitle(r.unusable)} · ${reasonText(r.unusable.reason)}`);

// 版本为 installed 的包能否更新到适用于当前程序的版本 to：to 比已装的新；已装的不能使用(broken)时，to 与已装的不同即可，
// 已装的版本无法读取时 installed 为 null
export const canUpdate = (installed: string | null, broken: boolean, to: string): boolean =>
  (installed === null || broken ? to !== installed : compareVersions(to, installed) > 0);

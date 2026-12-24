// 不能使用的组件包的说明：包的名称和版本、原因；安装失败时显示的文字。

import { locale, store, textOf } from '@konkon-lab/foxpanel-window';
import type { InstallResult, UnusablePackage, UnusableReason } from '@konkon-lab/foxpanel-sdk';
import { t } from './i18n.ts';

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

// 操作失败时显示的文字：包不能使用时是包名和原因，其他失败是主进程给的错误
export const failureText = (r: Exclude<InstallResult, { ok: true }>): string =>
  ('error' in r ? r.error : `${unusableTitle(r.unusable)} · ${reasonText(r.unusable.reason)}`);

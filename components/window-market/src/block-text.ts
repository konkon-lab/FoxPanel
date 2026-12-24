// 安装确认框里不能安装的原因，一句。

import { locale } from '@konkon-lab/foxpanel-window';
import type { MarketBlock, MarketItem, MarketPackage } from '@konkon-lab/foxpanel-sdk';
import { reasonText } from '../../_shared/window/unusable.ts';
import { t } from './i18n.ts';

const timeText = (iso: string): string => new Date(iso).toLocaleString(locale.value, { dateStyle: 'short', timeStyle: 'short' });

// 列表里的包 item 不能安装 pkg 这个版本的原因
export function blockText(item: MarketItem, pkg: MarketPackage & { blocked: MarketBlock }): string {
  const { blocked, content } = pkg;
  switch (blocked.kind) {
    case 'unusable':
      // 适用于当前程序而没有合格的内容
      if (content === null && blocked.reason.kind === 'invalid') return t(item.content.kind === 'pack' ? 'mk.packBroken' : 'mk.notComponent');
      return reasonText(blocked.reason);
    case 'fresh': return blocked.until === null ? t('mk.noTime') : t('mk.notYet', { time: timeText(blocked.until) });
  }
}

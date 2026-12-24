// 市场页的位置(nav.at)：搜索框的文字，切到别的页面再回来时保留。market 服务带着包名打开市场页时，搜索框填入该包名。

import { computed } from 'vue';
import { nav, openPage } from '@konkon-lab/foxpanel-window';
import type { WindowMarketService } from '@konkon-lab/foxpanel-sdk';

// 市场页的页面 id
export const PAGE = 'market';

// 搜索框的文字
export const query = computed<string>({
  get: () => (nav.page === PAGE ? nav.at ?? '' : ''),
  set: text => { openPage(PAGE, text || null); },
});

export const service: WindowMarketService = { open: name => { openPage(PAGE, name ?? null); } };

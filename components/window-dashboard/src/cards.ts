// 仪表盘上由别的组件放的卡片：登记表经 dashboard 服务交出，仪表盘按它画。

import { createTable } from '@konkon-lab/foxpanel-window';
import type { WindowTable } from '@konkon-lab/foxpanel-sdk';

export const cards: WindowTable = createTable();

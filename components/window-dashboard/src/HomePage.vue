<!-- 仪表盘：标题和每日一言；两列卡片：组件清单声明的快捷设置卡和组件经 dashboard 服务放进来的卡片(area 选列，同列按 order)；
     左列底部预留空位；两列等高 -->
<script setup lang="ts">
import { computed, onMounted, type Component } from 'vue';
import { locale, store, textOf } from '@konkon-lab/foxpanel-window';
import type { ComponentRow } from '@konkon-lab/foxpanel-sdk';
import { keyed } from '../../_shared/window/keyed.ts';
import { cards } from './cards.ts';
import { t } from './i18n.ts';
import ConfigCard from './ConfigCard.vue';
import { loadQuote, quote } from './quote.ts';
import { settingCards, type SettingCard } from './setting-cards.ts';

type Card = { key: string; order: number; slot: Component } | { key: string; order: number; row: ComponentRow; card: SettingCard };

// 一列的卡片：清单声明的卡片(组件停用时亦显示)和登记表中的卡片，按 order 排序
const cardsOf = (area: string): Card[] => [
  ...settingCards(store.comps.rows).filter(c => c.card.area === area).map(({ row, card }) => ({ key: row.id, order: card.order, row, card })),
  ...keyed(cards.entries).filter(e => (e.area || 'left') === area).map(e => ({ key: e.key, order: e.order, slot: e.component })),
].sort((a, b) => a.order - b.order);
// 两列；spare 表示底部预留空位
const columns = computed(() => [
  { area: 'left', cards: cardsOf('left'), spare: true },
  { area: 'right', cards: cardsOf('right'), spare: false },
]);

onMounted(() => { void loadQuote(); });
</script>

<template>
  <main class="dash">
    <div class="wrap">
      <header class="head">
        <h1>{{ t('home.title') }}</h1>
        <p v-if="quote.text" class="quote" :title="quote.text">
          <span class="text">「{{ quote.text }}」</span>
          <span v-if="quote.from" class="from">—— {{ quote.from }}</span>
        </p>
      </header>
      <div class="columns">
        <div v-for="col in columns" :key="col.area" class="col">
          <template v-for="c in col.cards" :key="c.key">
            <component :is="c.slot" v-if="'slot' in c" />
            <config-card
              v-else :id="c.row.id" :title="textOf(c.card.title, locale)" :keys="c.card.keys" :toggle="c.card.toggle && textOf(c.card.toggle, locale)"
              :link="c.card.link ? t('home.gotoConfig') : undefined" :grow="c.card.grow"
            />
          </template>
          <section v-if="col.spare" class="dash-card spare" aria-hidden="true" />
        </div>
      </div>
    </div>
  </main>
</template>

<style scoped>
/* 填满内容区：宽度随窗口变化，两列等高并向下填满 */
.dash {
  min-height: 100%;
  padding: 16px 32px 20px;
  background: var(--page-bg);
  display: flex;
}
.wrap {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
}
h1 {
  margin: 0;
  font-size: 22px;
  font-weight: 600;
  line-height: 1.2;
}
.quote {
  min-width: 0;
  max-width: 560px;
  margin: 0;
  display: flex;
  align-items: baseline;
  gap: 10px;
  color: var(--text-secondary);
}
.text {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.from {
  flex: none;
  font-size: 12px;
}
.columns {
  flex: 1;
  display: grid;
  grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
  gap: 16px;
  align-items: stretch;
}
.col {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
/* 卡片：白底、细边、6px 圆角。登记表里各组件的卡片在根元素上写 class dash-card，共用这一份 */
:global(.dash-card) {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-card);
  padding: 18px 20px;
  min-width: 0;
}
:global(.dash-card h2) {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
/* 左列最下面的空位：不画出来，只占高度(284px，和右列的翻译、语音卡对齐) */
.spare {
  flex: none;
  min-height: 284px;
  visibility: hidden;
}
</style>

// 侧栏收起：状态由宿主保存(下次启动时沿用)
import { computed } from 'vue';
import { fox, store } from '@konkon-lab/foxpanel-window';

export const collapsed = computed({
  get: () => store.settings.app.navCollapsed,
  set: (v: boolean) => {
    store.settings.app.navCollapsed = v;
    void fox.setApp({ navCollapsed: v });
  },
});

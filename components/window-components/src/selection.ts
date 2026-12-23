// 组件页的选中项。宿主保存的页内位置是一段文字，在这里解释：带冒号的是组件树里分组、组合包这一层的 key，其余是组件 id(id 里没有冒号)。

import { computed, reactive } from 'vue';
import { nav, openPage } from '@konkon-lab/foxpanel-window';

// 组件页的页面 id
export const PAGE = 'components';

const at = computed(() => (nav.page === PAGE ? nav.at : null));
const isKey = computed(() => at.value?.includes(':') ?? false);

// 选中的组件 id、选中的分组或组合包的 key，两者最多一个；组件页没有显示时均为 null
export const selection = reactive({
  component: computed(() => (isKey.value ? null : at.value)),
  group: computed(() => (isKey.value ? at.value : null)),
});

// 打开组件页并选中一个组件、一个分组或组合包
export const openComponent = (id: string): void => openPage(PAGE, id);
export const openGroup = (key: string): void => openPage(PAGE, key);

// 改变选中项，不离开当前页面：组件页没有显示时不执行(用在新建、移除、卸载完成之后，此时用户可能已切到别的页面)
export function select(next: string | null): void {
  if (nav.page === PAGE) openPage(PAGE, next);
}

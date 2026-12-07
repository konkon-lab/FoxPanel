// 当前页面和组件页的选中项(给页面组件的跳转 API)。'home'、'components' 是预装的仪表盘、组件管理注册的页面 id。

import { reactive, shallowRef } from 'vue';

// component = 组件页选中的组件 id，group = 选中的分组 key(两者最多一个)
interface Destination {
  page: string;
  component: string | null;
  group: string | null;
}

type NavigationGuard = (next: Readonly<Destination>, proceed: () => void) => void;

const current = shallowRef<Destination>({ page: 'home', component: null, group: null });
let guard: NavigationGuard | undefined;

// 当前详情可暂缓跳转，卸载时撤掉自己的检查。
export function beforeNavigate(check: NavigationGuard): () => void {
  guard = check;
  return () => { if (guard === check) guard = undefined; };
}

// 页面与选中项一起更新，过期的确认不再执行。
function navigate(next: Destination): void {
  const from = current.value;
  if (from.page === next.page && from.component === next.component && from.group === next.group) return;
  const check = guard;
  if (!check) {
    current.value = next;
    return;
  }
  check(next, () => {
    if (guard === check && current.value === from) current.value = next;
  });
}

export const nav = reactive<Destination>({
  get page() { return current.value.page; },
  set page(id) { openPage(id); },
  get component() { return current.value.component; },
  set component(id) {
    const from = current.value;
    navigate({ ...from, component: id, group: id === null ? from.group : null });
  },
  get group() { return current.value.group; },
  set group(key) {
    const from = current.value;
    navigate({ ...from, group: key, component: key === null ? from.component : null });
  },
});

export function openPage(id: string): void {
  navigate({ ...current.value, page: id });
}

// 打开组件页并选中一个组件
export function openComponent(id: string | null): void {
  navigate({ page: 'components', component: id, group: null });
}

// 打开组件页并选中一个分组
export function openGroup(key: string): void {
  navigate({ page: 'components', component: null, group: key });
}

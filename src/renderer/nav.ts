// 当前页面和页面里的位置(给页面组件的跳转 API)。位置是一段由该页解释的文字，宿主只保存和比较；
// 页面以登记表为准，起始页是其中第一个。

import { computed, reactive, shallowReactive, shallowRef } from 'vue';
import { windows } from './windows.ts';

interface Destination {
  page: string;        // 页面 id；一个页面都没有登记时为空串
  at: string | null;   // 页面里的位置；没有选中内容时为 null
}

type NavigationGuard = (next: Readonly<Destination>, proceed: () => void) => void;

const wanted = shallowRef('');                                      // 最近一次跳转到的页面 id
const places = shallowReactive(new Map<string, string | null>());   // 各页面最近一次的位置，切到别的页面再回来时保留
let guard: NavigationGuard | undefined;

const placeOf = (page: string): string | null => places.get(page) ?? null;

// 显示着的页面和位置：最近一次跳转到的页面没有登记时取登记表的第一个
const here = computed<Destination>(() => {
  const page = (windows.pages.find(p => p.id === wanted.value) ?? windows.pages[0])?.id ?? '';
  return { page, at: placeOf(page) };
});
// 按值比较：登记表整批替换后 here 是新的对象，页面和位置不变
const isHere = (d: Destination): boolean => here.value.page === d.page && here.value.at === d.at;

// 当前详情可暂缓跳转，卸载时移除自身的检查。
export function beforeNavigate(check: NavigationGuard): () => void {
  guard = check;
  return () => { if (guard === check) guard = undefined; };
}

// 页面与位置一起更新，过期的确认不再执行。
function navigate(next: Destination): void {
  const write = (): void => {
    wanted.value = next.page;
    places.set(next.page, next.at);
  };
  const check = guard;
  if (!check || isHere(next)) return write();
  const from = here.value;
  check(next, () => {
    if (guard === check && isHere(from)) write();
  });
}

export const nav = reactive({
  get page(): string { return here.value.page; },
  set page(id: string) { openPage(id); },
  get at(): string | null { return here.value.at; },
});

// 切到一个页面；at 是页面里的位置，不写时沿用该页最近一次的位置。页面没有登记时抛出
export function openPage(id: string, at: string | null = placeOf(id)): void {
  if (!windows.pages.some(p => p.id === id)) throw new Error(`page ${id} is not registered`);
  navigate({ page: id, at });
}

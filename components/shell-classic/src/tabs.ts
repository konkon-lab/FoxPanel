// 侧栏页的页签：选中哪一页。

// 当前显示的页面：已选页面仍存在时为该页，否则为第一页；无页面时为空串
export function activePage(ids: readonly string[], picked: string): string {
  return ids.includes(picked) ? picked : ids[0] ?? '';
}

// 侧栏页的页签：选中哪一页，读取图标。

// 当前显示的页面：已选页面仍存在时为该页，否则为第一页；无页面时为空串
export function activePage(ids: readonly string[], picked: string): string {
  return ids.includes(picked) ? picked : ids[0] ?? '';
}

// 图标文件的 svg 文本；文件不存在、无法读取时抛出
export async function readIcon(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return res.text();
}

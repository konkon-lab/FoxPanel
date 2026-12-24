// 组件页中与界面无关的函数：深拷贝与比较设置值、将 secret 的输入记入草稿、将列表项移至另一项相邻位置、解析标签输入框的文本。

// 深拷贝一个能存成 JSON 的值(store 里的是响应式代理，不能用 structuredClone)
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// 两个设置的值存成 JSON 是否一样
export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// 将一项 secret 的输入记入草稿 secrets(空字符串 = 清除)；值不是字符串时撤销输入
export function writeSecret(secrets: Record<string, string>, key: string, value: unknown): void {
  if (typeof value === 'string') secrets[key] = value;
  else delete secrets[key];
}

// 把 id 拖到 target 上时落在它后面还是前面：id 排在 target 前面(往下拖)时落在后面
export function dropsAfter(list: readonly string[], id: string, target: string): boolean {
  const from = list.indexOf(id);
  return from >= 0 && from < list.indexOf(target);
}

// 将 id 移至 target 相邻位置(前后由 dropsAfter 决定)，返回新列表
export function moveNear(list: readonly string[], id: string, target: string): string[] {
  const after = dropsAfter(list, id, target);
  const out = list.filter(x => x !== id);
  const at = out.indexOf(target);
  out.splice(after ? at + 1 : at, 0, id);
  return out;
}

// 将标签输入框的文本解析为标签；为空、无法解析为数字或超出 min / max 范围时返回 null
export function readTag(raw: string, item: 'number' | 'string', min = -Infinity, max = Infinity): number | string | null {
  const text = raw.trim();
  if (!text) return null;
  if (item === 'string') return text;
  const n = Number(text);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

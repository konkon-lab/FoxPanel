// 语言键按下的处理：已启用的语言有两种时切换到另一种，多于两种时打开或关闭语言面板，仅有一种(或没有)时不处理。

export type LangKeyAction =
  | { kind: 'switch'; lang: string }      // 换成这种语言
  | { kind: 'panel'; open: boolean };     // 语言面板开还是关

// packs = 开着的语言(按语言面板的顺序)，current = 当前语言的 id，open = 语言面板当前是否打开
export function langKeyAction(packs: readonly { id: string }[], current: string, open: boolean): LangKeyAction | null {
  if (packs.length > 2) return { kind: 'panel', open: !open };
  const other = packs.find(p => p.id !== current);
  return packs.length === 2 && other ? { kind: 'switch', lang: other.id } : null;
}

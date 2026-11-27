// 语言键按下做什么：开着的语言有两种时换成另一种，多于两种时开或关语言面板，只有一种(或没有)时不做。

export type LangKeyAction =
  | { kind: 'switch'; lang: string }      // 换成这种语言
  | { kind: 'panel'; open: boolean };     // 语言面板开还是关

// packs = 开着的语言(按语言面板的顺序)，current = 当前语言的 id，open = 语言面板这一刻开着没有
export function langKeyAction(packs: readonly { id: string }[], current: string, open: boolean): LangKeyAction | null {
  if (packs.length > 2) return { kind: 'panel', open: !open };
  const other = packs.find(p => p.id !== current);
  return packs.length === 2 && other ? { kind: 'switch', lang: other.id } : null;
}

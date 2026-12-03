// 语言标签(BCP 47)对到语言的英文名：翻译请求里的目标语言用英文名写。

// 语言标签的英文名，如 ja → Japanese、zh-Hant → Traditional Chinese；简体中文(zh-Hans)是 Chinese。
// 标签的大小写不论；写法不合法、认不出是哪种语言时为 null
export function englishName(tag: string): string | null {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    if (canonical === undefined) return null;
    if (canonical === 'zh-Hans') return 'Chinese';
    return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(canonical) ?? null;
  } catch {
    return null;
  }
}

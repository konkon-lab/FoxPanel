// 语言标签(BCP 47)的规范写法和语言名：翻译请求里的目标语言用语言名写。以及一段文字翻译的工作量。

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;

// 翻译一段文字的工作量：汉字、假名、谚文和全角标点每字计 2，其余每字计 1(同样字数的译文，前者更长、更慢)
export function textWeight(text: string): number {
  let weight = 0;
  for (const c of text) weight += WIDE.test(c) ? 2 : 1;
  return weight;
}

// 标签的规范写法(大小写不论)；写法不合法时为 null
export function canonicalTag(tag: string): string | null {
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

// 语言标签在 locale 这种语言里的名字，如 ja 在 zh-Hans 里是日语；写法不合法或无法识别语言时为 null
export function languageName(tag: string, locale: string): string | null {
  const canonical = canonicalTag(tag);
  if (canonical === null) return null;
  try {
    return new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' }).of(canonical) ?? null;
  } catch {
    return null;
  }
}

// 语言标签的英文名，如 ja → Japanese、zh-Hant → Traditional Chinese；简体中文(zh-Hans)是 Chinese
export function englishName(tag: string): string | null {
  return canonicalTag(tag) === 'zh-Hans' ? 'Chinese' : languageName(tag, 'en');
}

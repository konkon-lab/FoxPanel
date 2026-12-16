// Windows 输入法的名单和通用键位。系统中已启用的输入法均可提供给键盘：名单内的(经实机验证)采用对应条目的键位和读取方式，
// 名单外的用通用键位，不保证可用。只有数据和纯函数，不加载原生库。往名单加一种输入法 = 实机验证后加一行，
// 清单中 unlisted 的说明列出了已验证的输入法，修改名单时需同步修改。

import { createHash } from 'node:crypto';

// 输入法在 TSF 里的档案
export interface SystemProfile {
  language: number;   // 语言标识(LANGID)
  service: string;    // 文本服务的 CLSID
  profile: string;    // 档案的 GUID
}

// 系统里的一种输入法
export interface SystemInput {
  profile: SystemProfile;
  name: string;     // 系统登记的名称(随 Windows 显示语言变化)
  locale: string;   // 它所属语言的区域名，如 zh-CN
}

// 候选怎么读、怎么选
export interface Paging {
  pagesPerBatch: number;         // 一批候选读输入法的几页
  selectKeys: readonly number[]; // 选当前页第 n 个候选按的键(虚拟键码)，下标是页内序号
  pageKeys: readonly [previous: number, next: number];   // 候选翻到上一页、下一页按的键(虚拟键码)
}

// 列给键盘的一种输入法
export interface InputMethod extends Paging {
  id: string;         // 语言 id：发布给输入法组件的
  name: string;       // 语言面板上的名字
  short: string;      // 语言键上的字
  lang: string;       // 文字语言(BCP 47)
  profile: SystemProfile;
  verified: boolean;  // 在名单里
}

// 名单中的一项：档案匹配的输入法使用该项的 id，已填写的字段覆盖通用值
interface Verified extends Partial<Paging> {
  service: string;
  profile: string;
  id: string;
  short?: string;
}

// 通用键位：数字 1–9、0 选词，Page Up / Page Down 翻页，一批只读输入法的一页
export const GENERIC: Paging = {
  pagesPerBatch: 1,
  selectKeys: [0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x30],
  pageKeys: [0x21, 0x22],
};

export const VERIFIED: readonly Verified[] = [
  { id: 'sogou', service: 'e7ea138e-69f8-11d7-a6ea-00065b844310', profile: 'e7ea138f-69f8-11d7-a6ea-00065b844311', short: '搜', pagesPerBatch: 4 },   // 搜狗拼音
  { id: 'mspinyin', service: '81d4e9c9-1d3b-41bc-9e6c-4b40bf79e35e', profile: 'fa550b04-5ad7-411f-a5ac-ca038ec515d7' },                                // 微软拼音
];

// 区域名 → 文字语言：中文按简繁分，和语言组件的写法一致；其余沿用区域名
export function langOf(locale: string): string {
  if (/^zh-(CN|SG)$/i.test(locale)) return 'zh-Hans';
  if (/^zh-(TW|HK|MO)$/i.test(locale)) return 'zh-Hant';
  return locale;
}

// 名单外的输入法的语言 id：档案三项的摘要，同一种输入法每次都一样
const looseId = (p: SystemProfile): string => createHash('sha256').update(`${p.language}|${p.service}|${p.profile}`.toLowerCase()).digest('hex').slice(0, 32);

// 提供给键盘的输入法列表：无论是否在名单中，均按系统顺序排列；unlisted 为假时只留名单里的。
// 名字用系统登记的，重名的在名称后附加区域名；语言键上的字取名字的第一个字(名单里写了的用写的)
export function resolveMethods(system: readonly SystemInput[], unlisted: boolean): InputMethod[] {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const rows = system.flatMap(input => {
    const row = VERIFIED.find(v => same(v.service, input.profile.service) && same(v.profile, input.profile.profile));
    return row || unlisted ? [{ input, row }] : [];
  });
  const count = (name: string): number => rows.filter(r => r.input.name === name).length;
  const methods: InputMethod[] = [];
  for (const { input, row } of rows) {
    const id = row?.id ?? looseId(input.profile);
    if (!input.name || methods.some(m => m.id === id)) continue;
    methods.push({
      id,
      name: count(input.name) > 1 ? `${input.name} (${input.locale})` : input.name,
      short: row?.short ?? [...input.name][0] ?? '',
      lang: langOf(input.locale),
      profile: input.profile,
      verified: row !== undefined,
      pagesPerBatch: row?.pagesPerBatch ?? GENERIC.pagesPerBatch,
      selectKeys: row?.selectKeys ?? GENERIC.selectKeys,
      pageKeys: row?.pageKeys ?? GENERIC.pageKeys,
    });
  }
  return methods;
}

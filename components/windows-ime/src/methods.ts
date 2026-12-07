// 验证过的 Windows 输入法：一行一种，只有数据，不加载原生库。加一种输入法 = 实机验证后在表里加一行。
// 系统里启用着的才提供给键盘(见 main.ts)。

// 输入法在 TSF 里的档案
export interface SystemProfile {
  language: number;   // 语言标识(LANGID)
  service: string;    // 文本服务的 CLSID
  profile: string;    // 档案的 GUID
}

export interface InputMethod {
  id: string;                    // 语言 id：发布给输入法组件的
  name: string;                  // 语言面板上的名字
  short: string;                 // 语言键上的字
  lang: string;                  // 文字语言(BCP 47)
  profile: SystemProfile;
  pagesPerBatch: number;         // 一批候选读输入法的几页
  selectKeys: readonly number[]; // 选当前页第 n 个候选按的键(虚拟键码)，下标是页内序号
  pageKeys: readonly [previous: number, next: number];   // 候选翻到上一页、下一页按的键(虚拟键码)
}

export const METHODS: readonly InputMethod[] = [
  {
    id: 'sogou', name: '搜狗拼音', short: '搜', lang: 'zh-Hans',
    profile: { language: 0x0804, service: 'e7ea138e-69f8-11d7-a6ea-00065b844310', profile: 'e7ea138f-69f8-11d7-a6ea-00065b844311' },
    pagesPerBatch: 4,
    selectKeys: [0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x30],   // 1–9、0
    pageKeys: [0x21, 0x22],   // Page Up、Page Down
  },
];

// 组件写进 rime 用户目录的文件：内置方案的补丁和日文的词典表(schema_list 按已装的语言生成，见 langs.ts)。

// 候选列表不列出含 emoji 的词，而空格、标点上屏的是 rime 的第一个候选，因此方案不能给出这样的词：
// 四叶草关闭 emoji 联想和符号；日文的词典表不含 jaroomaji.mozcemoji(整份均为 emoji)，另排除 JMdict 里唯一含 emoji 的词，「_」键的标点不含 ➖ 和 〰。
// 候选由候选栏翻页，方案不带翻页键：四叶草不带按键绑定，jaroomaji 仅保留两条回车绑定(Enter 上屏假名)。
// jaroomaji 默认用日文模式；easy_en 仅保留 uniquifier 过滤器(它的 Lua 过滤器需要另装脚本)
export const RIME_FILES: Readonly<Record<string, string>> = {
  'clover.custom.yaml': 'patch:\n  "switches/@1/reset": 0\n  "switches/@2/reset": 0\n  key_binder: {}\n',
  'jaroomaji.custom.yaml': 'patch:\n  "switches/@0/reset": 0\n  translator/dictionary_exclude:\n    - マッチョ♀ウーマン\n'
    + '  punctuator/full_shape/_: [ ＿, －, ～, —— ]\n  punctuator/half_shape/_: [ _, －, ～, —— ]\n'
    + '  key_binder:\n    bindings:\n      - { when: has_menu, accept: Return, send: Shift+Return }\n      - { when: has_menu, accept: Shift+Return, send: Return }\n',
  'jaroomaji.dict.yaml': '---\nname: jaroomaji\nversion: "1.0"\nsort: by_weight\nuse_preset_vocabulary: false\nimport_tables:\n'
    + '  - jaroomaji.user\n  - jaroomaji.kana_kigou\n  - jaroomaji.mozc\n  - jaroomaji.jmdict\n  - jaroomaji.kanjidic2\n...\n',
  'easy_en.custom.yaml': 'patch:\n  engine/filters:\n    - uniquifier\n',
};

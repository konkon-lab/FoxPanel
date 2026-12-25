// 文字里是否含有 emoji。VRChat 聊天框无法显示 emoji：候选列表不列出含 emoji 的词，用户词库里也不保留。

// 图形、国旗的字母、键帽(如 1️⃣)的末尾一个码位
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

export const hasEmoji = (text: string): boolean => EMOJI.test(text);

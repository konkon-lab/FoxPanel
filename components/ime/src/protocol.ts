// 主进程和输入法工作线程之间的消息。直接打字母和韩文不经过 rime。

import type { CandidateItem, CandidateSlice } from '@konkon-lab/foxpanel-sdk';
import type { DroppedWords, RimePaths } from './rime.ts';

// 打字用的请求，在当前会话中执行
export type SessionRequest =
  | { kind: 'schema'; id: string; switches: Record<string, boolean> }   // 选 rime 方案并设开关
  | { kind: 'key'; name: string }                        // name 为 keysym 名
  | { kind: 'char'; char: string }                       // 符号键；rime 不处理时由键盘自己插入
  | { kind: 'select'; index: number }
  | { kind: 'spell'; index: number }                     // 选用第 index 个可选读法；序号不在当前的读法里时不改变输入
  | { kind: 'raw' }                                     // 取出原始输入并结束输入
  | { kind: 'clear' };

// init、deploy、importDict、exportDict、dropEmoji 之后是新会话，尚未选择方案
export type ImeRequest = SessionRequest
  | { kind: 'slice'; from: number; limit: number }       // 取序号从 from 起的 limit 个候选，不改变输入状态
  | { kind: 'init'; paths: RimePaths }                   // 初始化 rime 并部署
  | { kind: 'deploy' }                                   // 重新部署(装上 / 卸载语言包后)
  | { kind: 'importDict'; dict: string; file: string }   // 把词库文件导入一个方案的用户词库
  | { kind: 'exportDict'; dict: string; file: string }   // 把一个方案的用户词库导出到文件
  | { kind: 'dropEmoji' };                               // 从全部用户词库里删除含 emoji 的词

// 打字用的请求之后的输入状态；commit = 这次上屏的文字
export interface ImeResult {
  commit: string | null;
  composition: string;
  compositionCaret: number;   // 输入串里的光标位置
  candidates: CandidateItem[];   // 候选的开头一段，index = 在全部候选里的序号
  next: number | null;        // 第一个未取的候选的序号；null = 候选已给全
  spellings: string[];        // 输入串里第一个读法未固定的音节可选的读法；方案不给出时为空
  spelling: number | null;    // 输入串正在使用的是其中第几个；均不是时为 null
  compositionFixed: number;   // 输入串开头到读法已固定的音节为止的长度；没有已固定的音节时为 0
}

// 各种请求的回复
export interface ImeReplies {
  schema: ImeResult;
  key: ImeResult;
  char: ImeResult & { handled: boolean };   // handled = rime 处理了这个键
  select: ImeResult;
  spell: ImeResult;
  raw: ImeResult;
  clear: ImeResult;
  slice: CandidateSlice;                    // next = 第一个未取的候选的序号
  init: undefined;
  deploy: undefined;
  importDict: number;                       // 导入的条数，失败为 -1
  exportDict: number;                       // 导出的条数，失败为 -1
  dropEmoji: DroppedWords;
}

export type ImeReply<R extends ImeRequest = ImeRequest> = ImeReplies[R['kind']];

// 调用端发给线程的消息；close = 结束 rime 并退出线程，之后不再发送消息
export type ToWorker = { kind: 'request'; id: number; req: ImeRequest } | { kind: 'close' };

// 线程回给调用端的消息：请求的回复，或失败的原因
export type ImeMessage = { id: number; reply: ImeReply } | { id: number; error: string };

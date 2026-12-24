// 输入法工作线程：独占 librime，一次处理一个请求，回传上屏文字、输入串和候选；收到关闭请求时结束 rime 并退出。

import { parentPort } from 'node:worker_threads';
import { errorText } from '../../_shared/util.ts';
import { hasEmoji } from './emoji.ts';
import { Rime } from './rime.ts';
import type { ImeMessage, ImeReply, ImeRequest, ImeResult, ToWorker } from './protocol.ts';

const port = parentPort;
if (!port) throw new Error('worker.ts 只能在工作线程里运行');

// 单次获取候选的上限：单个声母、单个字母有数千个候选，全部获取会导致每次按键明显卡顿
const MAX_CANDIDATES = 200;

let rime: Rime | null = null;

function state(r: Rime, commit = r.commit()): ImeResult {
  const { text, caret } = r.composition();
  return { commit, composition: text, compositionCaret: caret, candidates: text ? r.candidates(MAX_CANDIDATES) : [] };
}

function handle(req: ImeRequest): ImeReply {
  if (req.kind === 'init') {
    rime = new Rime(req.paths);
    return undefined;
  }
  const r = rime;
  if (!r) throw new Error('输入法未初始化');
  switch (req.kind) {
    case 'deploy':
      r.redeploy();
      return undefined;
    case 'importDict':
      return r.importUserDict(req.dict, req.file);
    case 'dropEmoji':
      return r.dropUserWords(hasEmoji);
    case 'schema':
      r.useSchema(req.id, req.switches);
      return state(r, null);
    case 'key':
      r.key(req.name);
      return state(r);
    case 'char': {
      const handled = r.char(req.char);
      return { ...state(r), handled };
    }
    case 'select':
      r.select(req.index);
      return state(r);
    case 'raw': {
      const raw = r.input();
      r.clear();
      return state(r, raw || null);
    }
    case 'clear':
      r.clear();
      return state(r, null);
  }
}

// 结束 rime 并断开和主线程的连接，线程随后自行退出
const close = (): void => {
  try {
    rime?.close();
  } finally {
    rime = null;
    port.close();
  }
};

port.on('message', (msg: ToWorker) => {
  if (msg.kind === 'close') return close();
  let reply: ImeMessage;
  try {
    reply = { id: msg.id, reply: handle(msg.req) };
  } catch (e) {
    reply = { id: msg.id, error: errorText(e) };
  }
  port.postMessage(reply);
});

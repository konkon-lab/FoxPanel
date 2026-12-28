// 输入法工作线程：独占 librime，一次处理一个请求，回传上屏文字、输入串、候选和可选读法；收到关闭请求时结束 rime 并退出。

import { parentPort } from 'node:worker_threads';
import { errorText } from '../../_shared/util.ts';
import koffi from '../../_shared/worker-koffi.ts';
import { codePages, lostPath } from './code-page.ts';
import { hasEmoji } from './emoji.ts';
import { Rime } from './rime.ts';
import type { ImeMessage, ImeReply, ImeRequest, ImeResult, ToWorker } from './protocol.ts';
import { NO_SPELLINGS, parseSpellings, SPELLINGS_PROPERTY, type Spellings } from './spellings.ts';

const port = parentPort;
if (!port) throw new Error('worker.ts 只能在工作线程里运行');

// 输入状态中候选的个数：单个声母、单个字母有数千个候选，全部获取会导致每次按键明显卡顿；其余的由 slice 请求续取
const FIRST_CANDIDATES = 200;

let rime: Rime | null = null;

// 输入状态和这次上屏的文字 commit。r.commit() 取走 rime 待上屏的文字，由调用处决定是否取
function state(r: Rime, commit: string | null): ImeResult {
  const { text, caret, start } = r.composition();
  const { items, next } = text ? r.candidates(0, FIRST_CANDIDATES) : { items: [], next: null };
  const { options, current, fixed } = text ? spellings(r) : NO_SPELLINGS;
  return {
    commit, composition: text, compositionCaret: caret, candidates: items, next,
    spellings: options.map(o => o.text), spelling: current, compositionFixed: fixed ? start + fixed : 0,
  };
}

// 方案为当前输入给出的可选读法；方案在生成候选时写入，须在取候选之后读取
function spellings(r: Rime): Spellings {
  return parseSpellings(r.property(SPELLINGS_PROPERTY), r.input());
}

function handle(req: ImeRequest): ImeReply {
  if (req.kind === 'init') {
    const { shared, user, prebuilt, staging } = req.paths;
    const lost = lostPath(codePages(koffi), [shared, user, prebuilt, staging]);
    if (lost) throw new Error(`code page ${String(lost.codePage)} cannot represent the path ${lost.path}`);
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
    case 'exportDict':
      return r.exportUserDict(req.dict, req.file);
    case 'dropEmoji':
      return r.dropUserWords(hasEmoji);
    case 'schema':
      r.useSchema(req.id, req.switches);
      return state(r, null);
    case 'key':
      r.key(req.name);
      return state(r, r.commit());
    case 'char': {
      const handled = r.char(req.char);
      return { ...state(r, r.commit()), handled };
    }
    case 'select':
      r.select(req.index);
      return state(r, r.commit());
    case 'spell': {
      const option = spellings(r).options[req.index];
      if (option) r.setInput(option.input);
      return state(r, r.commit());
    }
    case 'raw': {
      const raw = r.input();
      r.clear();
      return state(r, raw || null);
    }
    case 'clear':
      r.clear();
      return state(r, null);
    case 'slice':
      return r.candidates(req.from, req.limit);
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

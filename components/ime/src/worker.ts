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
let schema: string | null = null;   // 当前选的方案；null = 没选过(会话停在 rime 的默认方案)
let switches: Record<string, boolean> = {};

function state(r: Rime, commit = r.commit()): ImeResult {
  const { text, caret } = r.composition();
  return { commit, composition: text, compositionCaret: caret, candidates: text ? r.candidates(MAX_CANDIDATES) : [] };
}

function setSwitches(r: Rime): void {
  for (const [name, on] of Object.entries(switches)) r.setOption(name, on);
}

// 新会话(初始化、重新部署、导入词库、从用户词库删除词之后)：选回当前方案和开关
function useSchema(r: Rime): void {
  if (schema !== null) r.selectSchema(schema);
  setSwitches(r);
}

function handle(req: ImeRequest): ImeReply {
  if (req.kind === 'init') {
    rime = new Rime(req.paths);
    schema = req.schema;
    switches = req.switches;
    useSchema(rime);
    return state(rime);
  }
  const r = rime;
  if (!r) throw new Error('输入法未初始化');
  switch (req.kind) {
    case 'schema':
      // 同一个方案只设开关(如简繁)，不打断输入
      if (req.id !== schema) {
        r.clear();
        schema = req.id;
        r.selectSchema(schema);
      }
      switches = req.switches;
      setSwitches(r);
      return state(r, null);
    case 'deploy':
      r.redeploy();
      useSchema(r);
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
    case 'importDict': {
      const count = r.importUserDict(req.dict, req.file);
      useSchema(r);
      return { count };
    }
    case 'dropEmoji':
      try {
        return r.dropUserWords(hasEmoji);
      } finally {
        useSchema(r);
      }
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
    reply = { id: msg.id, ok: handle(msg.req) };
  } catch (e) {
    reply = { id: msg.id, error: errorText(e) };
  }
  port.postMessage(reply);
});

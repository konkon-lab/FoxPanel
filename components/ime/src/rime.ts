// librime 1.17 的 C 接口绑定(koffi)：初始化并部署词库、一个会话；模拟按键，取上屏文字 / 输入串 / 原始输入 / 候选 / 会话属性，选候选，替换原始输入；
// 经 levers 模块导入用户词库、从中删除词。只在输入法工作线程里用(部署会阻塞数秒)。

import fs from 'node:fs';
import path from 'node:path';
import type { CandidateItem, CandidateSlice } from '@konkon-lab/foxpanel-sdk';
import koffi from '../../_shared/worker-koffi.ts';
import { RIME_API_METHODS, RIME_LEVERS_API_METHODS, RIME_MODULE_FIELDS } from './rime-api.ts';

const Bool = 'int';
const RimeTraits = koffi.struct('RimeTraits', {
  data_size: 'int', shared_data_dir: 'void *', user_data_dir: 'void *', distribution_name: 'void *', distribution_code_name: 'void *',
  distribution_version: 'void *', app_name: 'void *', modules: 'void *', min_log_level: 'int', log_dir: 'void *',
  prebuilt_data_dir: 'void *', staging_dir: 'void *',
});
const RimeComposition = koffi.struct('RimeComposition', { length: 'int', cursor_pos: 'int', sel_start: 'int', sel_end: 'int', preedit: 'char *' });
const RimeCandidate = koffi.struct('RimeCandidate', { text: 'char *', comment: 'char *', reserved: 'void *' });
const RimeMenu = koffi.struct('RimeMenu', {
  page_size: 'int', page_no: 'int', is_last_page: Bool, highlighted_candidate_index: 'int', num_candidates: 'int',
  candidates: 'void *', select_keys: 'char *',
});
const RimeContext = koffi.struct('RimeContext', { data_size: 'int', composition: RimeComposition, menu: RimeMenu, commit_text_preview: 'char *', select_labels: 'void *' });
const RimeCommit = koffi.struct('RimeCommit', { data_size: 'int', text: 'char *' });
const RimeIterator = koffi.struct('RimeCandidateListIterator', { ptr: 'void *', index: 'int', candidate: RimeCandidate });

// 用到的 RimeApi 函数的原型；函数名是 rime_api.h 里的，在函数表里的序号取自生成的 RIME_API_METHODS
const PROTOS = {
  setup: 'void __cdecl rimeSetup(RimeTraits *t)',
  initialize: 'void __cdecl rimeInitialize(RimeTraits *t)',
  finalize: 'void __cdecl rimeFinalize()',
  start_maintenance: 'int __cdecl rimeStartMaintenance(int full)',
  join_maintenance_thread: 'void __cdecl rimeJoinMaintenance()',
  create_session: 'uintptr_t __cdecl rimeCreateSession()',
  cleanup_all_sessions: 'void __cdecl rimeCleanupAll()',
  process_key: 'int __cdecl rimeProcessKey(uintptr_t s, int keycode, int mask)',
  clear_composition: 'void __cdecl rimeClear(uintptr_t s)',
  get_commit: 'int __cdecl rimeGetCommit(uintptr_t s, void *c)',
  free_commit: 'int __cdecl rimeFreeCommit(void *c)',
  get_context: 'int __cdecl rimeGetContext(uintptr_t s, void *c)',
  free_context: 'int __cdecl rimeFreeContext(void *c)',
  set_option: 'void __cdecl rimeSetOption(uintptr_t s, const char *name, int on)',
  get_property: 'int __cdecl rimeGetProperty(uintptr_t s, const char *name, void *value, size_t size)',
  set_input: 'int __cdecl rimeSetInput(uintptr_t s, const char *input)',
  select_schema: 'int __cdecl rimeSelectSchema(uintptr_t s, const char *id)',
  simulate_key_sequence: 'int __cdecl rimeSimulate(uintptr_t s, const char *seq)',
  find_module: 'void * __cdecl rimeFindModule(const char *name)',
  get_input: 'const char * __cdecl rimeGetInput(uintptr_t s)',
  get_caret_pos: 'size_t __cdecl rimeGetCaretPos(uintptr_t s)',
  select_candidate: 'int __cdecl rimeSelect(uintptr_t s, size_t i)',
  candidate_list_next: 'int __cdecl rimeListNext(void *it)',
  candidate_list_end: 'void __cdecl rimeListEnd(void *it)',
  candidate_list_from_index: 'int __cdecl rimeListFrom(uintptr_t s, void *it, int index)',
} as const satisfies Partial<Record<(typeof RIME_API_METHODS)[number], string>>;

const PTR_SIZE = 8;   // 指针的字节数(仅 64 位)；工作线程不能导入 _shared/ffi.ts
// 函数表里第 index 个函数的偏移：表头的 data_size 按指针对齐，占一个指针的位置
const tableOffset = (index: number): number => PTR_SIZE + PTR_SIZE * index;
const MODULE_GET_API = PTR_SIZE * RIME_MODULE_FIELDS.indexOf('get_api');   // RimeModule 里 get_api 的偏移
const USER_DB = '.userdb';   // 用户目录里一个用户词库是一个文件夹：<词库名>.userdb
const PROPERTY_BYTES = 4096; // 读取会话属性的缓冲区字节数(含结尾的 0)；更长的属性 rime 截断

export interface RimePaths {
  dll: string;
  shared: string;
  user: string;
  prebuilt: string;
  staging: string;
}

// 一个会话；schema = 本次会话选定的方案，null = 尚未选择(方案由 rime 决定，开关为方案的初始值)
interface Session {
  readonly id: bigint | number;
  schema: string | null;
}

// RimeComposition 里用到的字段
interface Shown {
  preedit: string | null;
  cursor_pos: number;
  sel_start: number;
}

// 从用户词库里删除词的结果：count 是删除的条数，failed 是无法读写的词库
export interface DroppedWords {
  count: number;
  failed: string[];
}

// 导出的用户词库里 drop 为真的词，写成删除它们的导入文本(次数为负即删除)。导出的每行为 词\t编码\t次数，# 开头的是说明
function deletions(exported: string, drop: (word: string) => boolean): string[] {
  return exported.split(/\r?\n/).filter(l => !l.startsWith('#')).flatMap(l => {
    const [word, code] = l.split('\t');
    return word && code && drop(word) ? [`${word}\t${code}\t-1\n`] : [];
  });
}

// 结构体 data_size = sizeof - sizeof(int)
const dataSize = (t: ReturnType<typeof koffi.struct>): number => koffi.sizeof(t) - 4;

export class Rime {
  readonly lib: ReturnType<typeof koffi.load>;   // 句柄被回收时 koffi 会卸载 DLL，函数表随之失效，需一直持有
  private readonly api: unknown;
  private readonly paths: RimePaths;
  private readonly keep: unknown[] = [];          // 传给 librime 的路径字符串会被一直引用
  private readonly protos = new Map<string, ReturnType<typeof koffi.proto>>();
  private session: Session;

  // 不注册通知回调：部署线程回调 JS 时 JS 线程正在等部署结束，会死锁
  constructor(paths: RimePaths) {
    if (!fs.existsSync(paths.dll)) throw new Error('missing vendor/rime, run npm run vendor:rime');
    this.paths = paths;
    this.lib = koffi.load(paths.dll);
    this.api = this.lib.func('void * __cdecl rime_get_api()')() as unknown;
    const str = (s: string): Buffer => {
      const b = Buffer.from(`${s}\0`, 'utf8');
      this.keep.push(b);
      return b;
    };
    // min_log_level 2 = 只记错误；log_dir 为空串 = 写到标准错误，不写文件(rime 写日志文件时按进程代码页解读路径，路径带中文时可能崩溃)
    const traits = {
      data_size: dataSize(RimeTraits), shared_data_dir: str(paths.shared), user_data_dir: str(paths.user),
      distribution_name: str('FoxPanel'), distribution_code_name: str('foxpanel'), distribution_version: str('1'), app_name: str('rime.foxpanel'),
      modules: null, min_log_level: 2, log_dir: str(''), prebuilt_data_dir: str(paths.prebuilt), staging_dir: str(paths.staging),
    };
    this.call('setup', traits);
    this.call('initialize', traits);
    this.maintain();
    this.session = this.createSession();
  }

  private maintain(): void {
    if (this.call('start_maintenance', 1)) this.call('join_maintenance_thread');
  }

  // 重新部署：关闭会话，检查全部方案；之后是新会话
  redeploy(): void {
    this.withoutSessions(() => { this.maintain(); });
  }

  // 关闭全部会话和用户词库，结束 rime；之后不可再调用
  close(): void {
    this.call('finalize');
  }

  private proto(decl: string): ReturnType<typeof koffi.proto> {
    let p = this.protos.get(decl);
    if (!p) {
      p = koffi.proto(decl);
      this.protos.set(decl, p);
    }
    return p;
  }

  // 调 RimeApi 里的一个函数
  private call(name: keyof typeof PROTOS, ...args: unknown[]): unknown {
    const fn = koffi.decode(this.api, tableOffset(RIME_API_METHODS.indexOf(name)), 'void *') as unknown;
    return koffi.call(fn, this.proto(PROTOS[name]), ...args) as unknown;
  }

  private createSession(): Session {
    return { id: this.call('create_session') as bigint | number, schema: null };
  }

  // 选方案并设开关；会话已选定该方案时仅设开关(如简繁)，不打断输入
  useSchema(id: string, switches: Readonly<Record<string, boolean>>): void {
    if (id !== this.session.schema) {
      this.clear();
      this.call('select_schema', this.session.id, id);
      this.session.schema = id;
    }
    for (const [name, on] of Object.entries(switches)) this.call('set_option', this.session.id, name, on ? 1 : 0);
  }

  // 一个键，name 为 keysym 名(a、space、BackSpace、Return…)
  key(name: string): void {
    this.call('simulate_key_sequence', this.session.id, `{${name}}`);
  }

  // 一个可打印的 ASCII 字符(keysym 和字符码相同)；返回 rime 是否处理了这个键。
  // 使输入结束的键(直接上屏的标点、rime 不处理的符号)只上屏光标之前的部分，之后的部分被 rime 丢弃：该部分重新打入，成为新的输入串。
  // 光标在未确认部分的开头(没有确认过候选时即输入串开头)时，rime 不处理的符号使整个输入串上屏，没有被丢弃的部分
  char(c: string): boolean {
    const caret = this.call('get_caret_pos', this.session.id) as number;
    const tail = this.input().slice(caret);
    const whole = this.atUnconfirmedStart();
    const handled = this.press(c);
    if (tail && (handled || !whole) && !this.input()) for (const letter of tail) this.press(letter);
    return handled;
  }

  // 光标是否在未确认部分的开头：rime 此时转换的是整个未确认部分，而不是光标之前的部分
  private atUnconfirmedStart(): boolean {
    const shown = this.shown();
    return shown !== null && shown.cursor_pos === shown.sel_start;
  }

  private press(c: string): boolean {
    return !!this.call('process_key', this.session.id, c.charCodeAt(0), 0);
  }

  clear(): void {
    this.call('clear_composition', this.session.id);
  }

  // 取出上屏文字；没有时返回 null
  commit(): string | null {
    const mem = koffi.alloc(RimeCommit, 1) as unknown;
    koffi.encode(mem, RimeCommit, { data_size: dataSize(RimeCommit), text: null });
    try {
      if (!this.call('get_commit', this.session.id, mem)) return null;
      const c = koffi.decode(mem, RimeCommit) as { text: string | null };
      this.call('free_commit', mem);
      return c.text ?? '';
    } finally {
      koffi.free(mem);
    }
  }

  // rime 给出的输入串：preedit 是显示用的文字，cursor_pos(光标)、sel_start(未确认部分里当前一段的开头)是其中的 UTF-8 字节位置；
  // 取不到时为 null
  private shown(): Shown | null {
    const mem = koffi.alloc(RimeContext, 1) as unknown;
    koffi.encode(mem, RimeContext, { data_size: dataSize(RimeContext) });
    try {
      if (!this.call('get_context', this.session.id, mem)) return null;
      const ctx = koffi.decode(mem, RimeContext) as { composition: Shown };
      this.call('free_context', mem);
      return ctx.composition;
    } finally {
      koffi.free(mem);
    }
  }

  // 显示用的输入串(拼音之间带空格)、其中的光标位置和未确认部分里当前一段的开头(均为 UTF-16 位置)；不在输入中为空
  composition(): { text: string; caret: number; start: number } {
    const shown = this.shown();
    const text = shown?.preedit ?? '';
    const bytes = Buffer.from(text, 'utf8');
    const position = (byte: number): number => bytes.subarray(0, Math.max(0, byte)).toString('utf8').length;
    return { text, caret: position(shown?.cursor_pos ?? 0), start: position(shown?.sel_start ?? 0) };
  }

  // 原始输入(按下的字母)
  input(): string {
    return (this.call('get_input', this.session.id) as string | null) ?? '';
  }

  // 把原始输入替换为 text，光标在末尾；rime 按新的输入重新给出输入串和候选
  setInput(text: string): void {
    this.call('set_input', this.session.id, text);
  }

  // 会话的一个属性(方案里的组件写入的文字)；没有时为空串
  property(name: string): string {
    const value = Buffer.alloc(PROPERTY_BYTES);
    if (!this.call('get_property', this.session.id, name, value, value.length)) return '';
    const end = value.indexOf(0);
    return value.toString('utf8', 0, end < 0 ? value.length : end);
  }

  // 序号从 from 起的 limit 个候选(不分页，index 是在全部候选里的序号)；rime 按需生成，仅获取部分候选可显著提高速度。
  // next = 第一个未取的候选的序号，没有时为 null。from_index 到 end 共用同一块迭代器内存
  candidates(from: number, limit: number): CandidateSlice {
    const mem = koffi.alloc(RimeIterator, 1) as unknown;
    const items: CandidateItem[] = [];
    let next: number | null = null;
    try {
      if (!this.call('candidate_list_from_index', this.session.id, mem, from)) return { items, next };
      while (next === null && this.call('candidate_list_next', mem)) {
        const it = koffi.decode(mem, RimeIterator) as { index: number; candidate: { text: string | null } };
        if (items.length < limit) items.push({ index: it.index, text: it.candidate.text ?? '' });
        else next = it.index;
      }
      this.call('candidate_list_end', mem);
      return { items, next };
    } finally {
      koffi.free(mem);
    }
  }

  select(index: number): boolean {
    return this.call('select_candidate', this.session.id, index) !== 0;
  }

  // 导入用户词库(词\t编码\t次数)，返回条数，失败为 -1；之后是新会话
  importUserDict(dict: string, file: string): number {
    return this.withoutSessions(() => this.userDict('import_user_dict', dict, file));
  }

  // 把一个用户词库导出到 file(每行 词\t编码\t次数)，返回条数，失败为 -1；之后是新会话
  exportUserDict(dict: string, file: string): number {
    return this.withoutSessions(() => this.userDict('export_user_dict', dict, file));
  }

  // 从全部用户词库里删除 drop 为真的词，返回删除的条数和无法读写的词库；之后是新会话
  dropUserWords(drop: (word: string) => boolean): DroppedWords {
    const dicts = fs.readdirSync(this.paths.user).filter(f => f.endsWith(USER_DB)).map(f => f.slice(0, -USER_DB.length));
    const file = path.join(this.paths.staging, 'user_words.txt');   // 导出、导入用的临时文件，使用后删除
    return this.withoutSessions(() => {
      const result: DroppedWords = { count: 0, failed: [] };
      try {
        for (const dict of dicts) {
          const count = this.dropFrom(dict, file, drop);
          if (count < 0) result.failed.push(dict);
          else result.count += count;
        }
      } finally {
        fs.rmSync(file, { force: true });
      }
      return result;
    });
  }

  // 从一个用户词库里删除 drop 为真的词，返回条数，词库无法读写时为 -1
  private dropFrom(dict: string, file: string, drop: (word: string) => boolean): number {
    if (this.userDict('export_user_dict', dict, file) < 0) return -1;
    const lines = deletions(fs.readFileSync(file, 'utf8'), drop);
    if (!lines.length) return 0;
    fs.writeFileSync(file, lines.join(''));
    return this.userDict('import_user_dict', dict, file) < 0 ? -1 : lines.length;
  }

  // 调 levers 模块里导出、导入一个用户词库的函数，返回条数，失败为 -1；会话打开着词库时无法读写
  private userDict(name: 'export_user_dict' | 'import_user_dict', dict: string, file: string): number {
    const mod = this.call('find_module', 'levers') as unknown;
    if (!mod) throw new Error('rime.dll 中没有 levers 模块');
    const getApi = koffi.decode(mod, MODULE_GET_API, 'void *') as unknown;
    const levers = koffi.call(getApi, this.proto('void * __cdecl leversGetApi()')) as unknown;
    const fn = koffi.decode(levers, tableOffset(RIME_LEVERS_API_METHODS.indexOf(name)), 'void *') as unknown;
    return koffi.call(fn, this.proto('int __cdecl leversUserDict(const char *dict, const char *file)'), dict, file) as number;
  }

  // 关闭全部会话(连同它们打开的用户词库)后执行 op，之后(出错时同样)创建新会话(调用方需重新选方案和开关)
  private withoutSessions<T>(op: () => T): T {
    this.call('cleanup_all_sessions');
    try {
      return op();
    } finally {
      this.session = this.createSession();
    }
  }
}

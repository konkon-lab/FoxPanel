import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IdleKeyNotice, ImePack, KeyboardEngineResult, KeyboardSettings, KeyboardState, KeyCode, OutputPayload } from '@konkon-lab/foxpanel-sdk';
import type { ImePort } from '../components/ime/src/client.ts';
import { parseIme } from '../components/ime/src/imepack.ts';
import type { EngineRemote } from '../components/ime/src/engine-external.ts';
import { KeyboardService, SETTLE_MS } from '../components/ime/src/keyboard.ts';
import type { ImeReply, ImeRequest, ImeResult } from '../components/ime/src/protocol.ts';
import { normalizeKeyboard } from '../components/ime/src/settings.ts';
import { until } from './wait.ts';

// 假的 rime，输入状态的变化与 librime 一致：字母进输入串的光标处，Left、Home、End 移动光标；第一个候选对应光标之前的输入
// (光标在开头时为整个输入串)，到字母 v 为止，v 无法转换、它开头的输入没有候选；候选是 [那段输入]、[那段输入]2、一个 emoji。
// 空格和选词确认一个候选，光标到末尾，整个输入串转换完时才一次交出上屏的文字；没有候选时空格原样上屏。
// 回车只上屏光标之前的字母。逗号和输入中的符号由它处理(光标处放入全角逗号)，别的符号不处理
class FakeIme implements ImePort {
  input = '';                  // 尚未确认的字母
  spaceWorks = true;           // 为假时空格不改变输入状态
  readings: readonly string[] = [];   // 有候选时给出的可选读法，第一个是输入串正在使用的
  private fixed = 0;           // 选用过读法的次数，每次算输入串里的一个字符
  readonly keys: string[] = [];   // 收到的 key 请求的键名，按先后，含报错的
  private done = '';           // 已确认、尚未上屏的文字，显示在输入串开头
  private doneRaw = '';        // done 对应的字母
  private back = 0;            // 光标之后的字母数
  schema: string | null = null;
  switches: Record<string, boolean> = {};
  delayMs = 0;                 // 每个请求的响应延迟(毫秒)
  failing = new Set<string>(); // 这些 kind 的请求报错
  rest: readonly string[] = [];   // 未放进状态的候选，由 slice 续取
  exported = '# Rime user dictionary export\r\n你好\tni hao\t2\r\n';   // 用户词库导出的内容
  readonly imported: string[] = [];   // 导入过的各个文件的内容
  emojiWords = 0;                 // 用户词库里含 emoji 的词数
  brokenDicts: string[] = [];     // 无法读写的用户词库
  readonly kinds: string[] = [];
  stopped = false;
  private notifyDown = (): void => assert.fail('没有订阅 onDown');
  private readonly held = new Map<string, Promise<void>>();

  // 暂缓响应某类请求，调用返回的函数后才继续
  hold(kind: string): () => void {
    let open = (): void => undefined;
    this.held.set(kind, new Promise(resolve => { open = resolve; }));
    return () => {
      this.held.delete(kind);
      open();
    };
  }

  // 光标在 input 里的位置
  private get caret(): number {
    return this.input.length - this.back;
  }

  // 第一个候选对应的输入；没有候选时为空串
  private get head(): string {
    const upTo = this.input.slice(0, this.caret || this.input.length);
    const stray = upTo.indexOf('v');
    return stray < 0 ? upTo : upTo.slice(0, stray);
  }

  private state(commit: string | null = null): ImeResult {
    const { head } = this;
    const candidates = head ? [`[${head}]`, `[${head}]2`, '😀'].map((text, index) => ({ index, text })) : [];
    return {
      commit, composition: this.done + this.input, compositionCaret: this.done.length + this.caret,
      candidates, next: head && this.rest.length ? candidates.length : null,
      spellings: head ? [...this.readings] : [], spelling: head && this.readings.length ? 0 : null, compositionFixed: head ? this.fixed : 0,
    };
  }

  private reset(): void {
    this.fixed = 0;
    this.input = '';
    this.done = '';
    this.doneRaw = '';
    this.back = 0;
  }

  // 结束输入并上屏 text
  private take(text: string): ImeResult {
    this.reset();
    return this.state(text);
  }

  // 确认第一个候选对应的输入，显示为 text；整个输入串转换完时上屏
  private confirm(text: string): ImeResult {
    const { head } = this;
    this.done += text;
    this.doneRaw += head;
    this.input = this.input.slice(head.length);
    this.back = 0;
    return this.input ? this.state() : this.take(this.done);
  }

  private space(): ImeResult {
    if (!this.spaceWorks) return this.state();
    return this.head ? this.confirm(`[${this.head}]`) : this.take(this.done + this.input);
  }

  // 字母放在光标处
  private type(letter: string): void {
    this.input = this.input.slice(0, this.caret) + letter + this.input.slice(this.caret);
  }

  // 新会话：没有输入串，尚未选择方案和开关
  private open(): void {
    this.reset();
    this.schema = null;
    this.switches = {};
  }

  private handle(req: ImeRequest): ImeReply {
    if (req.kind === 'init' || req.kind === 'deploy' || req.kind === 'importDict' || req.kind === 'exportDict' || req.kind === 'dropEmoji') this.open();
    if (req.kind === 'key') this.keys.push(req.name);
    if (this.failing.has(req.kind)) throw new Error(`${req.kind} failed`);
    switch (req.kind) {
      case 'init':
      case 'deploy':
        return undefined;
      case 'importDict':
        if (fs.existsSync(req.file)) this.imported.push(fs.readFileSync(req.file, 'utf8'));
        return 3;
      case 'exportDict':
        fs.writeFileSync(req.file, this.exported);
        return this.exported.split('\n').filter(line => line && !line.startsWith('#')).length;
      case 'dropEmoji': return { count: this.emojiWords, failed: this.brokenDicts };
      case 'schema':
        if (req.id !== this.schema) this.reset();
        this.schema = req.id;
        this.switches = req.switches;
        return this.state();
      case 'clear':
        this.reset();
        return this.state();
      case 'key':
        if (req.name === 'space') return this.space();
        if (req.name === 'Return') return this.take(this.doneRaw + this.input.slice(0, this.caret || this.input.length));
        if (req.name === 'BackSpace') this.input = this.input.slice(0, Math.max(0, this.caret - 1)) + this.input.slice(this.caret);
        else if (req.name === 'Left') this.back = Math.min(this.input.length, this.back + 1);
        else if (req.name === 'Home') this.back = this.input.length;
        else if (req.name === 'End') this.back = 0;
        else if (req.name.length === 1) this.type(req.name);
        return this.state();
      case 'char': {
        const handled = this.input !== '' || req.char === ',';
        return { ...(handled ? this.confirm(`${this.head ? `[${this.head}]` : ''}，`) : this.state()), handled };
      }
      case 'select': return this.confirm(`[${this.head}]${req.index ? req.index + 1 : ''}`);
      case 'spell':
        if (req.index < this.readings.length) this.fixed++;
        return this.state();
      case 'raw': return this.take(this.doneRaw + this.input);
      case 'slice': {
        const items = this.rest.map((text, i) => ({ index: 3 + i, text })).filter(c => c.index >= req.from);
        return { items: items.slice(0, req.limit), next: items[req.limit]?.index ?? null };
      }
    }
  }

  async request<R extends ImeRequest>(req: R): Promise<ImeReply<R>> {
    this.kinds.push(req.kind);
    if (this.delayMs) await new Promise(resolve => setTimeout(resolve, this.delayMs));
    await this.held.get(req.kind);
    return this.handle(req) as ImeReply<R>;
  }

  onDown(fn: () => void): void {
    this.notifyDown = fn;
  }

  // 线程意外终止：之后的请求均失败
  crash(): void {
    for (const kind of ['init', 'schema', 'deploy', 'importDict', 'exportDict', 'dropEmoji', 'clear', 'key', 'char', 'select', 'spell', 'raw', 'slice'] as const) this.failing.add(kind);
    this.notifyDown();
  }

  stop(): Promise<void> {
    this.stopped = true;
    return Promise.resolve();
  }
}

const pack = (id: string, ime: object): ImePack => ({ ...parseIme(ime, id), id, name: id, layout: 'a.keys', layoutName: 'full-keys' });
const ZH = pack('zh', { schema: 'clover', modes: [{ id: 'simp', label: '简', switches: { s2t: false } }, { id: 'trad', label: '繁', switches: { s2t: true } }] });
const EN = pack('en', { schema: 'easy_en', latin: true, modes: [{ id: 'word', label: 'w' }, { id: 'letter', label: 'l', direct: true }] });
const JA = pack('ja', {
  schema: 'jaroomaji', enter: 'rime',
  modes: [{ id: 'kanji', label: '漢' }, { id: 'hiragana', label: 'あ', output: 'composition' }, { id: 'katakana', label: 'ア', output: 'katakana' }],
});
const KO = pack('ko', { engine: 'hangul', modes: [{ id: 'hangul', label: '한글' }, { id: 'hanja', label: '한자' }] });
// 外接输入引擎的提供方和它的一种语言
const ENGINE = 'test.engine';
const EXT: ImePack = { id: `${ENGINE}:pinyin`, engine: 'external', name: '外接', short: '外', lang: 'zh-Hans', layout: 'a.keys', layoutName: 'full-keys', modes: [{ id: 'default', label: '外接', key: '外', lang: 'zh-Hans' }] };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-ime-'));
const hanjaFile = path.join(tmp, 'hanja.txt');
fs.writeFileSync(hanjaFile, '한:韓:\n한:漢:\n');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// 一个键盘服务：假的 rime，没有显示「正在输入」的输出，收实时内容的输出默认也没有
class Rig {
  readonly ime = new FakeIme();
  engine: (method: string, ...args: unknown[]) => Promise<unknown> = () => Promise.resolve(null);   // 外接输入引擎的提供方 ENGINE 收到的调用
  packs: ImePack[] = [ZH, EN, JA, KO];
  settings: KeyboardSettings;
  readonly sent: { payload: OutputPayload; live: boolean }[] = [];
  readonly logs: string[] = [];
  readonly clipboard = { text: '', delayMs: 0, broken: false };
  // told = 发给语音输入的提供方的开和关，按先后；held = 各次开始是否由按住按键开始；waits = 提供方会告知结果到齐
  readonly dictation = { can: true, on: false, waits: false, told: [] as boolean[], held: [] as boolean[] };
  live = false;                // 有收实时内容的输出
  outputs: KeyboardState['outputs'] = [];   // 已安装的发送目标
  readonly switched: [string, boolean][] = [];   // 开关过的组件
  after: Record<string, string[]> = {};   // 联想表：「表名:光标前的文字」→ 联想词
  readonly looked: string[] = [];         // 查过的「表名:光标前的文字」，按先后
  cleared = 0;                 // 清除各输出显示内容的次数
  readonly kb: KeyboardService;
  readonly states: KeyboardState[] = [];   // 推出去的状态

  constructor(lang: string, modes: Record<string, string> = {}) {
    this.settings = normalizeKeyboard({ lang, modes });
    this.kb = new KeyboardService({
      settings: () => this.settings,
      save: patch => { this.settings = normalizeKeyboard(patch, this.settings); },
      output: (payload, live) => { this.sent.push({ payload, live }); },
      hasLive: () => this.live,
      hasTyping: () => false,
      typing: () => undefined,
      clearOutputs: () => { this.cleared++; },
      setOutput: (id, on) => { this.switched.push([id, on]); },
      outputs: () => this.outputs,
      translate: text => Promise.resolve(text),
      dictate: (on, hold) => {
        this.dictation.on = on;
        this.dictation.told.push(on);
        if (on) this.dictation.held.push(hold);
      },
      canDictate: () => this.dictation.can,
      dictationWaits: () => this.dictation.waits,
      clipboard: {
        read: async () => {
          if (this.clipboard.delayMs) await new Promise(resolve => setTimeout(resolve, this.clipboard.delayMs));
          if (this.clipboard.broken) throw new Error('clipboard broken');
          return this.clipboard.text;
        },
        write: text => { this.clipboard.text = text; },
      },
      broadcast: state => { this.states.push(state); },
      log: text => { this.logs.push(text); },
      ime: this.ime,
      engine: { provider: ENGINE, call: ((method, ...args) => this.engine(method, ...args)) as EngineRemote['call'] },
      rimePaths: { dll: '', shared: '', user: '', prebuilt: '', staging: tmp },
      predict: (table, text) => {
        this.looked.push(`${table}:${text}`);
        return Promise.resolve(this.after[`${table}:${text}`] ?? []);
      },
      hanjaFile,
      packs: () => this.packs,
      uiLang: () => 'zh-Hans',
    });
  }

  // 最近一次推出去的状态
  get last(): KeyboardState {
    return this.states.at(-1) ?? assert.fail('没有推过状态');
  }

  // 已推送状态中 idleKey 字段出现过的各个值，按先后排列；同一序号只计一次
  get idle(): IdleKeyNotice[] {
    const seen: IdleKeyNotice[] = [];
    for (const { idleKey } of this.states) if (idleKey && idleKey.seq !== seen.at(-1)?.seq) seen.push(idleKey);
    return seen;
  }

  key(code: KeyCode, shift = false): Promise<void> {
    return this.kb.act({ kind: 'key', code, shift });
  }

  // 依次按小写字母键
  async type(letters: string): Promise<void> {
    for (const c of letters) await this.key(`Key${c.toUpperCase()}` as KeyCode);
  }

  // 外接输入引擎发布的状态中有一次自己发生的变化；input = 变化所属的语言
  engineUpdate(result: KeyboardEngineResult, input = 'pinyin'): void {
    this.kb.followEngine(ENGINE, { ...result, input });
  }

  // 等待队列中的操作全部完成(refresh、dictated 不返回 promise)
  settle(): Promise<void> {
    return this.kb.act({ kind: 'caret', position: Number.MAX_SAFE_INTEGER });
  }
}

test('读法：rime 给出的可选读法、正在使用的一个和已固定的长度写进键盘状态；spell 操作交给 rime，未在输入时不发；输入结束后和不经过 rime 的模式没有读法', async () => {
  const r = await ready('zh');
  const readings = (): [string[], number | null, number] => [r.last.spellings, r.last.spelling, r.last.compositionFixed];
  assert.deepEqual(readings(), [[], null, 0]);
  r.ime.readings = ['ni', 'mi'];
  await r.kb.act({ kind: 'spell', index: 1 });
  assert.ok(!r.ime.kinds.includes('spell'));
  await r.type('mg');
  assert.deepEqual(readings(), [['ni', 'mi'], 0, 0]);
  await r.kb.act({ kind: 'spell', index: 1 });
  assert.deepEqual([r.ime.kinds.at(-1), ...readings()], ['spell', ['ni', 'mi'], 0, 1]);
  await r.key('Space');
  assert.deepEqual([r.last.text, ...readings()], ['[mg]', [], null, 0]);
  // 直接打字母的模式
  await r.kb.act({ kind: 'lang', lang: 'en', mode: 'letter' });
  await r.type('mg');
  await r.kb.act({ kind: 'spell', index: 0 });
  assert.deepEqual([r.last.text, ...readings()], ['[mg]mg', [], null, 0]);
  await r.kb.stop();
});

test('外接输入引擎：按候选的标识点选和数字键选词，候选里没有 emoji；面板收起时结束会话，此后延迟到达的变化不予采用；切换回内置拼音', async () => {
  const r = await ready('zh');
  r.packs.push(EXT);
  r.kb.followEngine(ENGINE, null);
  let revision = 0;
  const kinds: string[] = [];
  r.engine = (method, ...args) => {
    kinds.push(method);
    const snapshot = { revision: ++revision, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '' };
    if (method === 'reset') return Promise.resolve(snapshot);
    if (method === 'select') {
      assert.deepEqual(args, ['pinyin', 2]);
      return Promise.resolve({ ...snapshot, commit: '泥' });
    }
    assert.deepEqual([method, ...args], ['key', 'pinyin', 'KeyN']);
    return Promise.resolve({ ...snapshot, composition: 'ni', compositionCaret: 2, next: 2,
      candidates: [{ index: 0, text: '你' }, { index: 1, text: '😀' }, { index: 2, text: '泥' }] });
  };
  await r.kb.act({ kind: 'lang', lang: EXT.id });
  assert.equal(r.last.status, 'ready');
  await r.key('KeyN');
  assert.deepEqual(r.last.candidates.map(c => c.index), [0, 2]);
  assert.equal(r.last.candidatesNext, 2);
  await r.kb.act({ kind: 'select', index: 2 });
  assert.equal(r.last.text, '泥');
  assert.equal(r.last.candidatesNext, null);
  await r.key('KeyN');
  await r.key('Digit2');
  assert.equal(r.last.text, '泥泥');
  await r.key('KeyN');
  const previous = revision;
  await r.kb.act({ kind: 'hidden' });
  assert.equal(kinds.at(-1), 'reset');
  assert.equal(r.last.composition, '');
  r.engineUpdate({ revision: previous, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '迟到' });
  await r.kb.act({ kind: 'lang', lang: 'zh' });
  assert.equal(r.last.text, '泥泥');
  assert.equal(r.last.composition, '');
  await r.key('KeyN');
  assert.equal(r.last.composition, 'n');
  // 不是当前语言的变化不用
  r.engineUpdate({ revision: revision + 1, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '别的' });
  await r.settle();
  assert.equal(r.last.text, '泥泥');
  await r.kb.stop();
});

test('外接输入引擎：自己发生的变化按序号用一次；续取候选转交提供方，未处于输入中时不发起请求', async () => {
  const r = await ready('zh');
  r.packs.push(EXT);
  r.kb.followEngine(ENGINE, null);
  const asked: unknown[] = [];
  r.engine = (method, ...args) => {
    asked.push([method, ...args]);
    if (method === 'candidateSlice') return Promise.resolve({ items: [{ index: 7, text: '拟' }, { index: 8, text: '😀' }], next: 8 });
    return Promise.resolve({ revision: 1, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '' });
  };
  await r.kb.act({ kind: 'lang', lang: EXT.id });
  assert.deepEqual(await r.kb.candidateSlice(3, 20), { items: [], next: null });
  const update = { revision: 5, handled: true, composition: 'ni', compositionCaret: 2, candidates: [{ index: 3, text: '你' }], next: 3, commit: '好' };
  r.engineUpdate(update);
  r.engineUpdate(update);
  await r.settle();
  assert.deepEqual([r.last.text, r.last.composition, r.last.candidatesNext], ['好', 'ni', 3]);
  assert.deepEqual(await r.kb.candidateSlice(3, 20), { items: [{ index: 7, text: '拟' }], next: 8 });
  assert.deepEqual(asked.at(-1), ['candidateSlice', 'pinyin', 3, 20]);
  // 提供方给出的续取位置停在请求的位置：视为已取完
  assert.deepEqual(await r.kb.candidateSlice(8, 20), { items: [{ index: 7, text: '拟' }], next: null });
  // 其他引擎的语言：续取不向提供方请求
  await r.kb.act({ kind: 'lang', lang: 'zh' });
  const before = asked.length;
  await r.type('ni');
  assert.equal(r.last.candidatesNext, null);
  assert.deepEqual(await r.kb.candidateSlice(1, 20), { items: [], next: null });
  assert.equal(asked.length, before);
  await r.kb.stop();
});

test('外接输入引擎：提供方变更后结果序号重新计数；其状态中已有的变化仅记录序号、不予采用', async () => {
  const r = await ready('zh');
  r.packs.push(EXT);
  r.kb.followEngine(ENGINE, null);
  const result = (revision: number, patch: Partial<KeyboardEngineResult> = {}): KeyboardEngineResult => (
    { revision, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '', ...patch });
  r.engine = () => Promise.resolve(result(900, { composition: 'ni', compositionCaret: 2 }));
  await r.kb.act({ kind: 'lang', lang: EXT.id });
  await r.key('KeyN');
  assert.equal(r.last.composition, 'ni');
  // 同一提供方：序号不大于已采用结果的不予采用
  r.engine = () => Promise.resolve(result(1, { composition: 'n', compositionCaret: 1 }));
  await r.key('KeyN');
  assert.equal(r.last.composition, 'ni');
  // 提供方重新登记，序号从 1 开始：正常采用
  r.kb.followEngine(null, null);
  r.kb.followEngine(ENGINE, null);
  await r.key('KeyN');
  assert.equal(r.last.composition, 'n');
  // 首次读取的提供方状态中已有变化：仅记录其序号，只采用更新的、属于当前语言的变化
  r.kb.followEngine(null, null);
  r.engineUpdate(result(7, { commit: '旧' }));
  r.engineUpdate(result(7, { commit: '旧' }));
  r.engineUpdate(result(9, { commit: '别的' }), 'kana');
  await r.settle();
  assert.equal(r.last.text, '');
  r.engineUpdate(result(8, { commit: '新' }));
  await r.settle();
  assert.equal(r.last.text, '新');
  await r.kb.stop();
});

test('外接输入引擎：状态刷新后仍能逐键退格，删空后继续输入保留已上屏的文字；提供方不在时按键不出错', async () => {
  const r = await ready('zh');
  const id = EXT.id;
  r.packs.push(EXT);
  let revision = 0;
  let composition = '';
  r.engine = (method, _input, code) => {
    assert.ok(method === 'key' && typeof code === 'string');
    composition = code === 'Backspace' ? composition.slice(0, -1) : composition + code.slice(3).toLowerCase();
    return Promise.resolve({ revision: ++revision, handled: !!composition, composition, compositionCaret: composition.length,
      candidates: [], next: null, commit: '' });
  };
  await r.kb.act({ kind: 'lang', lang: id });
  await r.kb.act({ kind: 'text', text: '你' });
  await r.type('nihao');
  r.kb.refresh();
  await r.key('Backspace');
  assert.deepEqual([r.last.text, r.last.composition], ['你', 'niha']);
  await r.type('m');
  assert.equal(r.last.composition, 'niham');
  for (let i = 0; i < 5; i++) await r.key('Backspace');
  assert.deepEqual([r.last.text, r.last.composition], ['你', '']);
  await r.type('a');
  assert.deepEqual([r.last.text, r.last.composition], ['你', 'a']);
  await r.key('Backspace');
  await r.key('Backspace');
  assert.deepEqual([r.last.text, r.last.composition], ['', '']);
  // 提供方不可用(返回 null)、返回格式错误、调用失败：该键不生效，后续按键正常处理
  r.engine = () => Promise.resolve(null);
  await r.type('n');
  r.engine = () => Promise.resolve({ revision: 'x' });
  await r.type('n');
  r.engine = () => Promise.reject(new Error('gone'));
  await r.type('n');
  assert.deepEqual([r.last.text, r.last.composition], ['', '']);
  assert.ok(r.logs.includes('keyboard-engine: gone'));
  await r.key('Digit1');
  assert.equal(r.last.text, '1');
  await r.kb.stop();
});

// rime 已经启动好的
async function ready(lang: string, modes: Record<string, string> = {}): Promise<Rig> {
  const r = new Rig(lang, modes);
  await r.kb.deploy();
  return r;
}

test('启动：按设置选方案和开关，就绪后推状态', async () => {
  const r = await ready('zh', { zh: 'trad' });
  assert.deepEqual(r.ime.kinds, ['init', 'dropEmoji', 'schema']);
  assert.equal(r.ime.schema, 'clover');
  assert.deepEqual(r.ime.switches, { s2t: true });
  const s = r.last;
  assert.equal(s.status, 'ready');
  assert.equal(s.lang, 'zh');
  assert.equal(s.mode.id, 'trad');
  assert.deepEqual(s.packs.map(p => p.id), ['zh', 'en', 'ja', 'ko']);
  assert.ok(r.logs.includes('ime ready'));
  await r.kb.stop();
  assert.ok(r.ime.stopped);
});

test('启动：当前语言不用 rime 时不选方案', async () => {
  const r = await ready('ko');
  assert.deepEqual(r.ime.kinds, ['init', 'dropEmoji']);
  assert.equal(r.ime.schema, null);
  assert.equal(r.last.status, 'ready');
  await r.kb.stop();
});

test('启动：从用户词库删除了含 emoji 的词时记一行日志；词库无法读写或出错时记下原因，rime 仍可使用', async () => {
  const dropped = new Rig('zh');
  dropped.ime.emojiWords = 2;
  dropped.ime.brokenDicts = ['clover', 'easy_en'];
  await dropped.kb.deploy();
  assert.deepEqual(dropped.logs, ['ime removed 2 user words with emoji', 'ime user words: cannot open clover, easy_en', 'ime ready']);
  await dropped.kb.stop();

  const broken = new Rig('zh');
  broken.ime.failing.add('dropEmoji');
  await broken.kb.deploy();
  assert.deepEqual([broken.logs, broken.last.status], [['ime user words: dropEmoji failed', 'ime ready'], 'ready']);
  await broken.type('ni');
  assert.equal(broken.last.composition, 'ni');
  await broken.kb.stop();
});

test('拼音：字母进输入串，候选里没有 emoji；空格上屏第一个候选，数字选候选', async () => {
  const r = await ready('zh');
  await r.type('ni');
  assert.equal(r.last.composition, 'ni');
  assert.deepEqual(r.last.candidates, [{ index: 0, text: '[ni]' }, { index: 1, text: '[ni]2' }]);
  await r.key('Space');
  assert.equal(r.last.text, '[ni]');
  assert.equal(r.last.composition, '');
  await r.type('hao');
  await r.key('Digit2');
  assert.equal(r.last.text, '[ni][hao]2');
  // 超出候选数量的数字键不生效
  await r.type('a');
  await r.key('Digit9');
  assert.equal(r.last.composition, 'a');
  assert.equal(r.last.text, '[ni][hao]2');
  await r.kb.stop();
});

test('拼音：候选未给全时状态中有续取的位置，续取的候选里没有 emoji，可按其序号选词；不在输入中时不发请求，rime 出错时续取失败', async () => {
  const r = await ready('zh');
  r.ime.rest = ['四', '😀', '六', '七'];
  assert.deepEqual(await r.kb.candidateSlice(3, 2), { items: [], next: null });
  assert.equal(r.ime.kinds.includes('slice'), false);
  await r.type('a');
  assert.equal(r.last.candidatesNext, 3);
  const states = r.states.length;
  assert.deepEqual(await r.kb.candidateSlice(3, 2), { items: [{ index: 3, text: '四' }], next: 5 });
  assert.deepEqual(await r.kb.candidateSlice(5, 2), { items: [{ index: 5, text: '六' }, { index: 6, text: '七' }], next: null });
  assert.equal(r.states.length, states);
  await r.kb.act({ kind: 'select', index: 5 });
  assert.deepEqual([r.last.text, r.last.candidatesNext], ['[a]6', null]);
  await r.type('a');
  r.ime.crash();
  await r.settle();
  assert.deepEqual(await r.kb.candidateSlice(3, 2), { items: [], next: null });

  const failing = await ready('zh');
  failing.ime.rest = ['四'];
  await failing.type('a');
  failing.ime.failing.add('slice');
  await assert.rejects(failing.kb.candidateSlice(3, 2), /slice failed/);
  await failing.kb.act({ kind: 'select', index: 0 });
  assert.equal(failing.last.text, '[a]');
});

test('拼音：不在输入中时数字、空格直接插入；大写字母在输入串上屏后插入', async () => {
  const r = await ready('zh');
  await r.key('Digit1');
  await r.key('Space');
  await r.key('Digit1', true);
  assert.equal(r.last.text, '1 !');
  await r.type('ni');
  await r.key('KeyA', true);
  assert.equal(r.last.text, '1 ![ni]A');
  assert.equal(r.last.composition, '');
  await r.kb.stop();
});

test('拼音：符号交给 rime，rime 不处理的照原样插入', async () => {
  const r = await ready('zh');
  await r.key('Comma');
  await r.key('Slash');
  assert.equal(r.last.text, '，/');
  await r.type('ni');
  await r.key('Period');
  assert.equal(r.last.text, '，/[ni]，');
  await r.kb.stop();
});

test('拼音：输入中的回车上屏字母，退格改输入串，方向键不动输入框', async () => {
  const r = await ready('zh');
  await r.type('nii');
  await r.key('Backspace');
  assert.equal(r.last.composition, 'ni');
  await r.key('ArrowLeft');
  assert.equal(r.last.caret, 0);
  await r.key('Enter');
  assert.equal(r.last.text, 'ni');
  assert.deepEqual(r.sent, []);
  await r.kb.stop();
});

test('输入框：不在输入中时退格、方向键、回车(发送并清空)', async () => {
  const r = await ready('zh');
  await r.kb.act({ kind: 'text', text: 'abc' });
  await r.key('ArrowLeft');
  await r.key('Backspace');
  assert.equal(r.last.text, 'ac');
  assert.equal(r.last.caret, 1);
  await r.key('Home');
  await r.key('Delete');
  assert.equal(r.last.text, 'c');
  await r.key('Enter');
  await r.settle();
  assert.deepEqual(r.sent, [{ payload: { text: 'c', spoken: 'c', notify: true }, live: false }]);
  assert.equal(r.last.text, '');
  await r.kb.stop();
});

test('发送：输入中的内容上屏后一起发；开着 PIN 时文字留在输入框', async () => {
  const r = await ready('zh');
  await r.type('ni');
  await r.kb.act({ kind: 'send' });
  await r.settle();
  assert.equal(r.sent[0]?.payload.text, '[ni]');
  assert.equal(r.last.text, '');
  await r.kb.act({ kind: 'settings', patch: { pinMessage: true } });
  await r.kb.act({ kind: 'text', text: 'x' });
  await r.kb.act({ kind: 'send' });
  await r.settle();
  assert.equal(r.sent[1]?.payload.text, 'x');
  assert.equal(r.last.text, 'x');
  await r.kb.stop();
});

// 开着 PIN 在输入中发送之后的情况：结束输入时按空格的次数、发出的文字、输入框里的文字和剩余的输入串
interface SentWhileComposing { spaces: number; sent: string | undefined; text: string; composition: string }

// 用 rime 的拼音打出 letters、光标左移 lefts 次后发送；setup 在发送前改动假 rime
async function sendInRime(letters: string, lefts: number, setup: (ime: FakeIme) => void = () => undefined): Promise<SentWhileComposing> {
  const r = await ready('zh');
  await r.kb.act({ kind: 'settings', patch: { pinMessage: true } });
  await r.type(letters);
  for (let i = 0; i < lefts; i++) await r.key('ArrowLeft');
  setup(r.ime);
  await r.kb.act({ kind: 'send' });
  await r.settle();
  const result = { spaces: r.ime.keys.filter(name => name === 'space').length, sent: r.sent[0]?.payload.text, text: r.last.text, composition: r.last.composition };
  assert.equal(r.sent.length, 1);
  await r.kb.stop();
  return result;
}

test('发送：光标在输入串中间时移到末尾，整个输入串按第一个候选上屏；无法转换的部分随下一次空格原样上屏', async () => {
  assert.deepEqual(await sendInRime('abcd', 2), { spaces: 1, sent: '[abcd]', text: '[abcd]', composition: '' });
  assert.deepEqual(await sendInRime('abvcd', 0), { spaces: 2, sent: '[ab]vcd', text: '[ab]vcd', composition: '' });
  assert.deepEqual(await sendInRime('abvcd', 4), { spaces: 2, sent: '[ab]vcd', text: '[ab]vcd', composition: '' });
});

test('发送：空格不结束输入时按满 8 次，rime 出错时立即停下；显示着的输入串原样上屏，引擎里的输入丢弃', async () => {
  assert.deepEqual(await sendInRime('abcd', 0, ime => { ime.spaceWorks = false; }), { spaces: 8, sent: 'abcd', text: 'abcd', composition: '' });
  assert.deepEqual(await sendInRime('abcd', 1, ime => { ime.failing.add('key'); }), { spaces: 1, sent: 'abcd', text: 'abcd', composition: '' });
  // 清除同样出错：显示的输入串和候选仍被清除
  assert.deepEqual(await sendInRime('ab', 0, ime => { ime.failing.add('key').add('clear'); }), { spaces: 1, sent: 'ab', text: 'ab', composition: '' });
});

test('空格键：光标在输入串中间时确认光标之前的候选，其余部分仍有候选，留待继续选；再按一次全部上屏。无法转换的其余部分一并原样上屏', async () => {
  const r = await ready('zh');
  await r.type('abcd');
  await r.key('ArrowLeft');
  await r.key('ArrowLeft');
  assert.deepEqual(r.last.candidates[0], { index: 0, text: '[ab]' });
  await r.key('Space');
  assert.deepEqual([r.last.text, r.last.composition, r.last.candidates[0]?.text], ['', '[ab]cd', '[cd]']);
  await r.key('Space');
  assert.deepEqual([r.last.text, r.last.composition], ['[ab][cd]', '']);
  await r.type('abvcd');
  await r.key('Space');
  assert.deepEqual([r.last.text, r.last.composition], ['[ab][cd][ab]vcd', '']);
  await r.kb.stop();
});

// 外接输入引擎的提供方对空格的处理：数字 = 上屏输入串开头的这么多个字符(0 = 整个输入串)，其余仍为输入串；
// ignored = 不处理；kept = 处理了但输入串保持不变(空格另有含义)；turned = 处理了，显示的输入串替换为下一个候选「字母#次数」(空格用于转换)
type ExternalSpace = number | 'ignored' | 'kept' | 'turned';

// 用外接输入引擎打出 letters 后发送。假的提供方：字母进输入串，输入串有候选
async function sendInExternal(letters: string, space: ExternalSpace): Promise<SentWhileComposing> {
  const r = await ready('zh');
  r.packs.push(EXT);
  r.kb.followEngine(ENGINE, null);
  let revision = 0;
  let composition = '';
  let spaces = 0;
  r.engine = (method, _input, code) => {
    let commit = '';
    if (method === 'cancel') {
      composition = '';
    } else {
      assert.ok(method === 'key' && typeof code === 'string');
      if (code !== 'Space') {
        composition += code.slice(3).toLowerCase();
      } else {
        spaces++;
        if (typeof space === 'number') {
          commit = `[${composition.slice(0, space || composition.length)}]`;
          composition = composition.slice(commit.length - 2);
        } else if (space === 'turned') {
          composition = `${letters}#${spaces}`;
        }
      }
    }
    const result: KeyboardEngineResult = {
      revision: ++revision, handled: code !== 'Space' || space !== 'ignored', composition, compositionCaret: composition.length,
      candidates: composition ? [{ index: 0, text: `[${composition}]` }] : [], next: null, commit,
    };
    return Promise.resolve(result);
  };
  await r.kb.act({ kind: 'lang', lang: EXT.id });
  await r.kb.act({ kind: 'settings', patch: { pinMessage: true } });
  await r.type(letters);
  await r.kb.act({ kind: 'send' });
  await r.settle();
  assert.equal(r.sent.length, 1);
  await r.kb.stop();
  return { spaces, sent: r.sent[0]?.payload.text, text: r.last.text, composition: r.last.composition };
}

test('外接输入引擎的发送：其余部分仍有候选时继续按空格，直到没有未完成的输入；提供方未处理空格时立即停下，空格不结束输入时按满 8 次，剩余的输入串原样上屏', async () => {
  assert.deepEqual(await sendInExternal('abcde', 2), { spaces: 3, sent: '[ab][cd][e]', text: '[ab][cd][e]', composition: '' });
  assert.deepEqual(await sendInExternal('ab', 'ignored'), { spaces: 1, sent: 'ab', text: 'ab', composition: '' });
  assert.deepEqual(await sendInExternal('ab', 'kept'), { spaces: 8, sent: 'ab', text: 'ab', composition: '' });
  assert.deepEqual(await sendInExternal('abcdefghij', 1),
    { spaces: 8, sent: '[a][b][c][d][e][f][g][h]ij', text: '[a][b][c][d][e][f][g][h]ij', composition: '' });
});

test('外接输入引擎的发送：空格用于转换的提供方同样按满 8 次，上屏的是最后显示的输入串', async () => {
  assert.deepEqual(await sendInExternal('ab', 'turned'), { spaces: 8, sent: 'ab#8', text: 'ab#8', composition: '' });
});

test('Tab 和 text：输入中的内容上屏后插入', async () => {
  const r = await ready('zh');
  await r.type('ni');
  await r.key('Tab');
  assert.equal(r.last.text, '[ni]    ');
  await r.type('a');
  await r.kb.act({ kind: 'text', text: '♪' });
  assert.equal(r.last.text, '[ni]    [a]♪');
  await r.kb.stop();
});

test('Tab、text、大写字母、语音输入的整句：光标在输入串中间时，整个输入串上屏后插入', async () => {
  const r = await ready('zh');
  const insert: (() => Promise<void> | void)[] = [
    () => r.key('Tab'), () => r.kb.act({ kind: 'text', text: '♪' }), () => r.key('KeyA', true), () => r.kb.dictated('整句', true),
  ];
  for (const act of insert) {
    await r.type('nihao');
    await r.key('ArrowLeft');
    await r.key('ArrowLeft');
    await act();
    await r.settle();
    assert.equal(r.last.composition, '');
  }
  assert.equal(r.last.text, '[nihao]    [nihao]♪[nihao]A[nihao]整句');
  await r.kb.stop();
});

test('假名模式：不出候选，回车和空格上屏输入串；片假名模式上屏片假名', async () => {
  const r = await ready('ja', { ja: 'hiragana' });
  r.ime.rest = ['仮名'];
  r.ime.input = 'かな';
  await r.type('a');
  assert.equal(r.last.composition, 'かなa');
  assert.deepEqual([r.last.candidates, r.last.candidatesNext], [[], null]);
  assert.deepEqual(await r.kb.candidateSlice(3, 20), { items: [], next: null });
  await r.key('Enter');
  assert.equal(r.last.text, 'かなa');
  r.ime.input = 'か';
  await r.type('a');
  await r.key('Digit1');
  assert.equal(r.last.text, 'かなaかa1');
  await r.kb.act({ kind: 'lang', lang: 'ja', mode: 'katakana' });
  assert.equal(r.settings.modes['ja'], 'katakana');
  r.ime.input = 'かな';
  await r.type('a');
  assert.equal(r.last.composition, 'カナa');
  await r.key('Space');
  assert.equal(r.last.text, 'かなaかa1カナa');
  // 取输入串之前光标移到末尾
  assert.deepEqual(r.ime.keys.slice(-2), ['a', 'End']);
  await r.kb.stop();
});

test('日语汉字模式：输入中的回车交给 rime，光标在输入串中间时整个输入串上屏', async () => {
  const r = await ready('ja');
  await r.type('ka');
  await r.key('Enter');
  assert.equal(r.last.text, 'ka');
  assert.equal(r.ime.kinds.at(-1), 'key');
  await r.type('kana');
  await r.key('ArrowLeft');
  await r.key('Enter');
  assert.deepEqual([r.last.text, r.last.composition], ['kakana', '']);
  await r.kb.stop();
});

test('拼音文字：字母(含大写)进输入串，空格、数字、符号在单词上屏后插入', async () => {
  const r = await ready('en');
  await r.key('KeyH', true);
  await r.type('i');
  assert.equal(r.last.composition, 'Hi');
  await r.key('Space');
  assert.equal(r.last.text, '[Hi] ');
  await r.type('a');
  await r.key('Digit1');
  await r.key('Comma');
  assert.equal(r.last.text, '[Hi] [a]1,');
  await r.kb.stop();
});

test('直接打字母：不经过 rime', async () => {
  const r = await ready('en', { en: 'letter' });
  const before = r.ime.kinds.length;
  await r.type('ab');
  await r.key('KeyC', true);
  await r.key('Digit1', true);
  await r.key('Space');
  await r.key('Backspace');
  assert.equal(r.last.text, 'abC!');
  assert.equal(r.ime.kinds.length, before);
  await r.kb.stop();
});

test('直接打字母：rime 部署期间即可使用；换到用 rime 的模式后等待部署完成', async () => {
  const r = new Rig('en', { en: 'letter' });
  const release = r.ime.hold('init');
  const started = r.kb.deploy();
  await until(() => r.states.length > 0);
  assert.equal(r.last.status, 'ready');
  await r.type('ab');
  assert.equal(r.last.text, 'ab');
  await r.kb.act({ kind: 'lang', lang: 'en', mode: 'word' });
  assert.equal(r.last.status, 'deploying');
  release();
  await started;
  assert.equal(r.last.status, 'ready');
  assert.equal(r.ime.schema, 'easy_en');
  await r.kb.stop();
});

test('同一种语言换到直接打字母的模式：未完成的输入串和候选被丢弃；换回后重新选择方案', async () => {
  const r = await ready('en');
  await r.type('hi');
  assert.deepEqual([r.last.composition, r.last.candidates.length], ['hi', 2]);
  await r.kb.act({ kind: 'lang', lang: 'en', mode: 'letter' });
  assert.deepEqual([r.last.composition, r.last.candidates.length, r.last.text, r.ime.input], ['', 0, '', '']);
  await r.type('a');
  assert.equal(r.last.text, 'a');
  await r.kb.act({ kind: 'lang', lang: 'en', mode: 'word' });
  assert.equal(r.ime.kinds.at(-1), 'schema');
  await r.type('b');
  assert.deepEqual([r.last.text, r.last.composition], ['a', 'b']);
  await r.kb.stop();
});

test('韩文：拼好的音节上屏，在拼的留在输入串；退格退字母，回车上屏；韩文汉字模式数字选汉字', async () => {
  const r = await ready('ko');
  await r.type('dkss');   // 안 + ㄴ
  assert.equal(r.last.text, '안');
  assert.equal(r.last.composition, 'ㄴ');
  await r.key('Backspace');
  assert.equal(r.last.composition, '');
  await r.type('s');
  await r.key('Enter');
  assert.equal(r.last.text, '안ㄴ');
  assert.deepEqual(r.sent, []);
  await r.key('Digit1');
  assert.equal(r.last.text, '안ㄴ1');
  await r.kb.act({ kind: 'clear' });

  await r.kb.act({ kind: 'lang', lang: 'ko', mode: 'hanja' });
  await r.type('gks');    // 한
  assert.equal(r.last.composition, '한');
  assert.deepEqual(r.last.candidates.map(c => c.text), ['韓', '漢']);
  await r.key('Digit2');
  assert.equal(r.last.text, '漢');
  assert.equal(r.last.composition, '');
  await r.kb.stop();
});

test('排队：rime 响应较慢时，后续按键等待前序结果', async () => {
  const r = await ready('zh');
  r.ime.delayMs = 5;
  const all = [r.key('KeyN'), r.key('KeyI'), r.key('Space'), r.key('Digit1'), r.key('KeyA'), r.key('Enter'), r.kb.act({ kind: 'text', text: '!' })];
  await Promise.all(all);
  assert.equal(r.last.text, '[ni]1a!');
  assert.equal(r.last.composition, '');
  await r.kb.stop();
});

test('排队：粘贴等剪贴板时按的键排在粘贴后面；单个操作出错不阻塞后续操作', async () => {
  const r = await ready('zh');
  r.clipboard.text = 'a\r\nb';
  r.clipboard.delayMs = 5;
  const paste = r.kb.act({ kind: 'paste' });
  const key = r.key('Digit1');
  await Promise.all([paste, key]);
  assert.equal(r.last.text, 'a b1');

  r.clipboard.broken = true;
  const broken = r.kb.act({ kind: 'paste' });
  const after = r.key('Digit2');
  await assert.rejects(broken, /clipboard broken/);
  await after;
  assert.equal(r.last.text, 'a b12');
  await r.kb.stop();
});

test('初始化失败：rime 的语言为 failed，用到 rime 的键不生效；直接打字母和韩文仍为 ready、可以输入；重新部署仅确定当前语言，不恢复为 ready', async () => {
  const r = new Rig('zh');
  r.ime.failing.add('init');
  await r.kb.deploy();
  assert.equal(r.last.status, 'failed');
  assert.ok(r.logs.some(l => l.startsWith('ime init failed')));
  await r.type('ni');
  await r.key('Digit1');
  assert.deepEqual([r.last.composition, r.last.text], ['', '1']);
  await r.kb.act({ kind: 'lang', lang: 'en', mode: 'letter' });
  await r.type('ab');
  assert.deepEqual([r.last.status, r.last.text], ['ready', '1ab']);
  await r.kb.act({ kind: 'lang', lang: 'ko' });
  await r.type('dk');
  assert.deepEqual([r.last.status, r.last.composition], ['ready', '아']);
  r.packs = [ZH];
  await r.kb.deploy();
  assert.deepEqual([r.last.lang, r.last.status, r.last.composition], ['zh', 'failed', '']);
  assert.deepEqual(r.ime.kinds, ['init']);
  await r.kb.stop();
});

test('工作线程意外终止：rime 的语言变为 failed，未完成的输入串和候选被清除；韩文仍可输入；重新部署不恢复为 ready', async () => {
  const r = await ready('zh');
  await r.type('ni');
  assert.equal(r.last.composition, 'ni');
  r.ime.crash();
  await r.settle();
  assert.deepEqual([r.last.status, r.last.composition, r.last.candidates.length, r.last.text], ['failed', '', 0, '']);
  const { length } = r.logs;
  await r.type('ni');
  assert.deepEqual([r.last.composition, r.logs.length], ['', length]);
  await r.kb.deploy();
  assert.equal(r.last.status, 'failed');
  await r.kb.act({ kind: 'lang', lang: 'ko' });
  await r.type('dk');
  assert.deepEqual([r.last.status, r.last.composition], ['ready', '아']);
  await r.kb.stop();
});

test('工作线程在重新部署期间意外终止：部署结束后为 failed', async () => {
  const r = await ready('zh');
  const release = r.ime.hold('deploy');
  const done = r.kb.deploy();
  await until(() => r.ime.kinds.at(-1) === 'deploy');
  assert.equal(r.last.status, 'deploying');
  r.ime.crash();
  release();
  await done;
  assert.equal(r.last.status, 'failed');
  await r.kb.stop();
});

test('重新部署：丢弃未完成的输入，部署期间不就绪，部署完成后重新选择方案；部署失败也恢复就绪', async () => {
  const r = await ready('zh');
  await r.type('ni');
  const release = r.ime.hold('deploy');
  const done = r.kb.deploy();
  await until(() => r.ime.kinds.at(-1) === 'deploy');
  assert.equal(r.last.status, 'deploying');
  assert.equal(r.last.composition, '');
  // 部署期间按键照常处理，用到 rime 的不生效
  await r.type('a');
  await r.key('Digit1');
  assert.equal(r.last.text, '1');
  assert.equal(r.last.composition, '');
  release();
  await done;
  assert.equal(r.last.status, 'ready');
  assert.equal(r.last.text, '1');
  assert.deepEqual(r.ime.kinds.slice(-3), ['clear', 'deploy', 'schema']);

  r.ime.failing.add('deploy');
  await r.kb.deploy();
  assert.equal(r.last.status, 'ready');
  assert.ok(r.logs.some(l => l.startsWith('ime redeploy failed')));
  assert.equal(r.ime.schema, 'clover');
  await r.type('a');
  assert.equal(r.last.composition, 'a');
  await r.kb.stop();
});

test('启动：部署期间推一次没就绪的状态，语言包和设置已经有了；部署完变成就绪', async () => {
  const r = new Rig('ja', { ja: 'hiragana' });
  const release = r.ime.hold('init');
  const started = r.kb.deploy();
  await until(() => r.states.length > 0);
  assert.equal(r.states.length, 1);
  assert.deepEqual([r.last.status, r.last.lang, r.last.pack.id, r.last.mode.id, r.last.packs.length], ['deploying', 'ja', 'ja', 'hiragana', 4]);
  assert.deepEqual(r.ime.kinds, ['init']);
  release();
  await started;
  assert.deepEqual([r.last.status, r.last.lang, r.last.mode.id], ['ready', 'ja', 'hiragana']);
  assert.deepEqual(r.ime.kinds, ['init', 'dropEmoji', 'schema']);
  await r.kb.stop();
});

test('启动时就要求重新部署：排在初始化后面', async () => {
  const r = new Rig('zh');
  r.ime.delayMs = 2;
  const started = r.kb.deploy();
  const redeployed = r.kb.deploy();
  await Promise.all([started, redeployed]);
  assert.deepEqual(r.ime.kinds, ['init', 'dropEmoji', 'schema', 'deploy', 'schema']);
  assert.equal(r.last.status, 'ready');
  await r.kb.stop();
});

test('refresh：当前语言停用时改用第一个启用的语言，丢弃未完成的输入', async () => {
  const r = await ready('zh');
  await r.type('ni');
  r.packs = [EN, KO];
  r.kb.refresh();
  await r.settle();
  assert.equal(r.last.lang, 'en');
  assert.equal(r.last.pack.id, 'en');
  assert.equal(r.last.composition, '');
  assert.equal(r.ime.schema, 'easy_en');
  // 设置中的语言保持不变：重新启用后切换回该语言
  assert.equal(r.settings.lang, 'zh');
  r.packs = [EN, ZH];
  r.kb.refresh();
  await r.settle();
  assert.equal(r.last.lang, 'zh');
  await r.kb.stop();
});

test('切换语言和模式：关着的语言不能切；同一语言换模式只设开关，不打断输入', async () => {
  const r = await ready('zh');
  r.packs = [ZH, EN];
  await r.kb.act({ kind: 'lang', lang: 'ko' });
  assert.equal(r.last.lang, 'zh');
  await r.type('ni');
  await r.kb.act({ kind: 'settings', patch: { modes: { zh: 'trad' } } });
  assert.deepEqual(r.ime.switches, { s2t: true });
  assert.equal(r.last.mode.id, 'trad');
  assert.equal(r.last.composition, 'ni');
  await r.kb.act({ kind: 'lang', lang: 'en', mode: 'letter' });
  assert.equal(r.last.lang, 'en');
  assert.equal(r.last.mode.id, 'letter');
  assert.equal(r.last.composition, '');
  assert.deepEqual(r.settings.modes, { zh: 'trad', en: 'letter' });
  await r.kb.stop();
});

test('语音输入：开启时未完成的语句仅显示，完成的语句插入；在其他位置停止时随之结束；语音输入不可用时无法开启', async () => {
  const r = await ready('zh');
  r.kb.dictated('忽略', false);
  await r.settle();
  assert.equal(r.last.dictation, '');
  await r.kb.act({ kind: 'dictate' });
  assert.equal(r.last.dictating, true);
  assert.equal(r.dictation.on, true);
  r.kb.dictated('你', false);
  await r.settle();
  assert.equal(r.last.dictation, '你');
  assert.equal(r.last.text, '');
  r.kb.dictated(' 你好', true);
  await r.settle();
  assert.equal(r.last.dictation, '');
  assert.equal(r.last.text, ' 你好');
  r.kb.dictationEnded();
  await r.settle();
  assert.equal(r.last.dictating, false);
  r.dictation.can = false;
  await r.kb.act({ kind: 'dictate' });
  assert.equal(r.last.dictating, false);
  await r.kb.stop();
});

test('语音输入：说完的一句清除半句，未完成的输入上屏后插入；停止之后到达的同样插入，空的只清除半句', async () => {
  const r = await ready('zh');
  await r.kb.act({ kind: 'dictate' });
  await r.type('ni');
  r.kb.dictated('你好', false);
  r.kb.dictated('你好。', true);
  await r.settle();
  assert.deepEqual([r.last.text, r.last.composition, r.last.dictation], ['[ni]你好。', '', '']);
  r.kb.dictated('半句', false);
  r.kb.dictated(' ', true);
  await r.settle();
  assert.deepEqual([r.last.text, r.last.dictation], ['[ni]你好。', '']);
  await r.kb.act({ kind: 'dictate' });
  assert.equal(r.last.dictating, false);
  r.kb.dictated('迟到的半句', false);
  r.kb.dictated('迟到的一句', true);
  await r.settle();
  assert.deepEqual([r.last.text, r.last.dictation, r.last.dictating], ['[ni]你好。迟到的一句', '', false]);
  await r.kb.stop();
});

test('语音输入的一次：按钮和按住各自开始，按住的松开才结束、按钮开始的不受松开影响；说完的文字记进这一次；提供方不告知结果到齐时停止即结束', async () => {
  const r = await ready('en');
  assert.deepEqual([r.last.dictationRun], [null]);
  // 松开时没有按住开始的语音输入：不处理
  await r.kb.act({ kind: 'dictateHold', on: false });
  assert.deepEqual(r.dictation.told, []);
  await r.kb.act({ kind: 'dictateHold', on: true });
  assert.deepEqual([r.last.dictating, r.last.dictationRun, r.dictation.held], [true, { hold: true, said: '', waiting: false }, [true]]);
  // 再按一次不重新开始
  await r.kb.act({ kind: 'dictateHold', on: true });
  assert.deepEqual(r.dictation.told, [true]);
  r.kb.dictated('one', true);
  r.kb.dictated(' two', true);
  r.kb.dictated('thr', false);
  await r.settle();
  assert.deepEqual([r.last.dictationRun?.said, r.last.text, r.last.dictation], ['one two', 'one two', 'thr']);
  await r.kb.act({ kind: 'dictateHold', on: false });
  assert.deepEqual([r.last.dictating, r.last.dictationRun, r.last.dictation, r.dictation.told], [false, null, '', [true, false]]);

  // 按钮开始的：松开按键不结束，按钮再按一次才结束
  await r.kb.act({ kind: 'dictate' });
  await r.kb.act({ kind: 'dictateHold', on: false });
  assert.deepEqual([r.last.dictating, r.last.dictationRun, r.dictation.held], [true, { hold: false, said: '', waiting: false }, [true, false]]);
  await r.kb.act({ kind: 'dictate' });
  assert.deepEqual([r.last.dictating, r.last.dictationRun], [false, null]);

  // 语音输入不可用时不开始
  r.dictation.can = false;
  await r.kb.act({ kind: 'dictateHold', on: true });
  assert.deepEqual([r.last.dictating, r.last.dictationRun], [false, null]);
  await r.kb.stop();
});

test('语音输入的一次：提供方会告知结果到齐时，停止后保留为等待结果，期间到达的整句记进这一次，结果到齐后结束；在别处停止的同样等待；超过时限时结束并记警告', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await ready('en');
  r.dictation.waits = true;
  await r.kb.act({ kind: 'dictate' });
  await r.kb.act({ kind: 'dictate' });
  assert.deepEqual([r.last.dictating, r.last.dictationRun], [false, { hold: false, said: '', waiting: true }]);
  // 没在等待时的告知不处理
  r.kb.dictated('late', true);
  await r.settle();
  assert.deepEqual([r.last.dictationRun?.said, r.last.text], ['late', 'late']);
  r.kb.dictationSettled();
  r.kb.dictationSettled();
  await r.settle();
  assert.deepEqual([r.last.dictationRun], [null]);

  // 在别处停止(自动结束、麦克风无法打开)
  await r.kb.act({ kind: 'dictate' });
  r.kb.dictationEnded();
  await r.settle();
  assert.deepEqual([r.last.dictating, r.last.dictationRun?.waiting, r.dictation.told], [false, true, [true, false, true]]);
  // 等待期间再次开始：换成新的一次，前一次的时限不再起作用
  await r.kb.act({ kind: 'dictate' });
  t.mock.timers.tick(SETTLE_MS);
  await r.settle();
  assert.deepEqual([r.last.dictating, r.last.dictationRun], [true, { hold: false, said: '', waiting: false }]);

  await r.kb.act({ kind: 'dictate' });
  t.mock.timers.tick(SETTLE_MS - 1);
  await r.settle();
  assert.equal(r.last.dictationRun?.waiting, true);
  t.mock.timers.tick(1);
  await r.settle();
  assert.deepEqual([r.last.dictationRun, r.logs.at(-1)], [null, 'recognition results did not arrive within 60s']);

  // 提供方不再可用：正在进行的和等待结果的均结束
  await r.kb.act({ kind: 'dictate' });
  r.kb.dictationLost();
  await r.settle();
  assert.deepEqual([r.last.dictating, r.last.dictationRun], [false, null]);
  await r.kb.stop();
});

test('语音输入：键盘服务停下(组件卸载)时正在语音输入就让它的提供方停下；没在语音输入时不发', async () => {
  const idle = await ready('zh');
  await idle.kb.stop();
  assert.deepEqual(idle.dictation.told, []);

  // 在别处停了的不算正在语音输入
  const ended = await ready('zh');
  await ended.kb.act({ kind: 'dictate' });
  ended.kb.dictationEnded();
  await ended.settle();
  await ended.kb.stop();
  assert.deepEqual(ended.dictation.told, [true]);

  const r = await ready('zh');
  await r.kb.act({ kind: 'dictate' });
  assert.equal(r.last.dictating, true);
  await r.kb.stop();
  assert.deepEqual(r.dictation.told, [true, false]);
  assert.ok(r.ime.stopped);
});

test('发布：一个操作改了状态时仅在结束时发布一次；没改状态的操作不发布', async () => {
  const r = await ready('ja', { ja: 'hiragana' });
  // 执行一个操作，返回其间发布的次数
  const published = async (op: () => Promise<unknown>): Promise<number> => {
    const before = r.states.length;
    await op().catch(() => undefined);
    return r.states.length - before;
  };
  // 输入框为空时的退格：记入 idleKey，输入框也处理一次
  assert.equal(await published(() => r.key('Backspace')), 1);
  // 假名上屏、符号交给 rime、rime 不处理时插入符号
  r.ime.input = 'かな';
  await r.type('a');
  assert.equal(await published(() => r.key('Slash')), 1);
  assert.deepEqual([r.last.text, r.last.composition], ['かなa/', '']);
  assert.equal(await published(() => r.kb.act({ kind: 'lang', lang: 'zh' })), 1);
  await r.type('ni');
  assert.equal(await published(() => r.kb.act({ kind: 'send' })), 1);
  assert.deepEqual([r.last.text, r.sent.at(-1)?.payload.text], ['', 'かなa/[ni]']);

  // 粘贴时读取剪贴板出错：没有改动
  r.clipboard.broken = true;
  for (const kind of ['copy', 'clearOutputs', 'hidden', 'paste'] as const) assert.equal(await published(() => r.kb.act({ kind })), 0, kind);
  assert.equal(await published(() => r.kb.act({ kind: 'output', id: 'x.none', on: true })), 0);
  assert.equal(await published(() => r.kb.candidateSlice(0, 20)), 0);
  await r.kb.stop();
});

test('复制、选区、清空', async () => {
  const r = await ready('zh');
  await r.kb.act({ kind: 'text', text: 'hello' });
  await r.kb.act({ kind: 'copy' });
  assert.equal(r.clipboard.text, 'hello');
  await r.kb.act({ kind: 'range', start: 1, end: 3 });
  assert.deepEqual([r.last.selStart, r.last.selEnd], [1, 3]);
  await r.kb.act({ kind: 'copy' });
  assert.equal(r.clipboard.text, 'el');
  await r.type('ni');
  await r.kb.act({ kind: 'clear' });
  assert.equal(r.last.text, '');
  assert.equal(r.last.composition, '');
  await r.kb.stop();
});

test('开关发送目标：仅启停已安装的发送目标(含已停用的)，忽略其他 id；清除各发送目标显示内容的操作照常转发', async () => {
  const r = await ready('zh');
  r.outputs = [{ id: 'a.out', name: 'A', on: true }, { id: 'b.out', name: 'B', on: false }];
  r.kb.refresh();
  await r.settle();
  assert.deepEqual(r.last.outputs, r.outputs);
  await r.kb.act({ kind: 'output', id: 'a.out', on: false });
  await r.kb.act({ kind: 'output', id: 'b.out', on: true });
  assert.deepEqual(r.switched, [['a.out', false], ['b.out', true]]);
  // 输入法自己、窗口组件、没装的组件、空串：都不是发送目标
  for (const id of ['yanuo.ime', 'yanuo.window-shell', 'x.none', '']) {
    await r.kb.act({ kind: 'output', id, on: false });
    await r.kb.act({ kind: 'output', id, on: true });
  }
  assert.equal(r.switched.length, 2);
  // 发送目标卸载后忽略其 id
  r.outputs = [];
  await r.kb.act({ kind: 'output', id: 'a.out', on: true });
  assert.equal(r.switched.length, 2);
  await r.kb.act({ kind: 'clearOutputs' });
  assert.equal(r.cleared, 1);
  await r.kb.stop();
});

test('搜狗导入：rime 没就绪时不导入', async () => {
  const r = new Rig('zh');
  assert.deepEqual(await r.kb.importSogou(), { ok: false, error: '输入法尚未就绪' });
  await r.kb.stop();
});

test('搜狗导入：导入前丢弃未完成的输入；导入之后(出错时同样)重新选择当前语言的方案和开关', async t => {
  // 用户文件夹里一份没有词条的搜狗用户词库
  const home = path.join(tmp, 'home');
  const users = path.join(home, 'AppData', 'LocalLow', 'SogouPY.users', 'a');
  fs.mkdirSync(users, { recursive: true });
  const dict = Buffer.alloc(0x50);
  dict.write('SGPU', 'latin1');
  fs.writeFileSync(path.join(users, 'sgim_gd_usr.bin'), dict);
  t.mock.method(os, 'homedir', () => home);

  const r = await ready('zh', { zh: 'trad' });
  await r.type('ni');
  assert.deepEqual(await r.kb.importSogou(), { ok: true, count: 3 });
  assert.deepEqual([r.last.composition, r.ime.schema, r.ime.switches], ['', 'clover', { s2t: true }]);
  r.ime.failing.add('importDict');
  assert.deepEqual(await r.kb.importSogou(), { ok: false, error: 'importDict failed' });
  assert.deepEqual([r.ime.schema, r.ime.switches], ['clover', { s2t: true }]);
  // 当前语言不用 rime：不选择方案，换回后才选择
  r.ime.failing.clear();
  await r.kb.act({ kind: 'lang', lang: 'ko' });
  assert.deepEqual(await r.kb.importSogou(), { ok: true, count: 3 });
  assert.equal(r.ime.schema, null);
  await r.kb.act({ kind: 'lang', lang: 'zh' });
  assert.equal(r.ime.schema, 'clover');
  await r.kb.stop();
});

test('个人词库：导出、导入拼音的用户词库，之前丢弃未完成的输入，之后(失败时同样)重新选择当前语言的方案和开关；rime 未就绪时不执行', async () => {
  const idle = new Rig('zh');
  assert.deepEqual([await idle.kb.exportWords(path.join(tmp, 'never.txt')), await idle.kb.importWords(path.join(tmp, 'never.txt'))], [null, null]);
  assert.deepEqual(idle.ime.kinds, []);

  const r = await ready('zh', { zh: 'trad' });
  const out = path.join(tmp, 'words-out.txt');
  await r.type('ni');
  assert.equal(await r.kb.exportWords(out), 1);
  assert.equal(fs.readFileSync(out, 'utf8'), r.ime.exported);
  assert.deepEqual([r.last.composition, r.ime.schema, r.ime.switches], ['', 'clover', { s2t: true }]);
  assert.deepEqual(r.ime.kinds.slice(-3), ['clear', 'exportDict', 'schema']);
  const into = path.join(tmp, 'words-in.txt');
  fs.writeFileSync(into, '雅诺狐\tya nuo hu\t1\n');
  await r.type('ni');
  assert.equal(await r.kb.importWords(into), 3);
  assert.deepEqual(r.ime.imported, ['雅诺狐\tya nuo hu\t1\n']);
  assert.deepEqual([r.last.composition, r.ime.schema, r.ime.switches], ['', 'clover', { s2t: true }]);
  r.ime.failing.add('exportDict');
  await assert.rejects(r.kb.exportWords(out), /exportDict failed/);
  assert.deepEqual([r.ime.schema, r.ime.switches], ['clover', { s2t: true }]);
  await r.kb.stop();
});

test('自动送出：文字未变化的编辑(边界上的退格 / Delete、删除后立即重新输入、值未变的设置)不重复送出同一句', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await ready('en', { en: 'letter' });
  r.live = true;
  await r.kb.act({ kind: 'settings', patch: { autoSend: true } });
  // 停止输入达到自动送出时长，返回截至此时已送出的文字
  const rested = async (): Promise<string[]> => {
    t.mock.timers.tick(1500);
    await new Promise(resolve => setImmediate(resolve));
    return r.sent.map(s => s.payload.text);
  };
  await r.type('a');
  assert.deepEqual(await rested(), ['a']);
  await r.key('Home');
  await r.key('Backspace');
  assert.deepEqual(await rested(), ['a']);
  await r.key('ArrowDown');
  await r.key('Delete');
  assert.deepEqual(await rested(), ['a']);
  await r.type('b');
  assert.deepEqual(await rested(), ['a', 'ab']);
  await r.key('Backspace');
  await r.type('b');
  assert.deepEqual(await rested(), ['a', 'ab']);
  await r.kb.act({ kind: 'settings', patch: { autoSend: true } });
  assert.deepEqual(await rested(), ['a', 'ab']);
  // 清空后再打出同一句照常送
  await r.kb.act({ kind: 'clear' });
  await r.type('ab');
  assert.deepEqual(await rested(), ['a', 'ab', 'ab']);
  assert.ok(r.sent.every(s => s.live && s.payload.notify));
  await r.kb.stop();
});

test('setMode：前序操作未完成时连续修改两种语言的模式，两项均被保留', async () => {
  const r = await ready('zh');
  const release = r.ime.hold('key');
  const typed = r.key('KeyN');
  r.kb.setMode('zh', 'trad');
  r.kb.setMode('ja', 'hiragana');
  assert.deepEqual(r.settings.modes, {});
  release();
  await typed;
  await r.settle();
  assert.deepEqual(r.settings.modes, { zh: 'trad', ja: 'hiragana' });
  assert.deepEqual(r.ime.switches, { s2t: true });
  assert.equal(r.last.mode.id, 'trad');
  assert.equal(r.last.composition, 'n');
  await r.kb.stop();
});

test('退格：仅在输入框为空时写入状态的 idleKey，长按从有字删至空时不写入，松开后再次按下才写入，序号每次加 1', async t => {
  const r = new Rig('en', { en: 'letter' });
  t.after(() => r.kb.stop());
  await r.kb.deploy();
  const back = (repeat: boolean): Promise<void> => r.kb.act({ kind: 'key', code: 'Backspace', shift: false, repeat });
  assert.equal(r.last.idleKey, null);
  await r.kb.act({ kind: 'text', text: '你好' });
  await back(false);
  for (let i = 0; i < 4; i++) await back(true);
  assert.deepEqual([r.last.text, r.last.idleKey], ['', null]);
  await back(false);
  assert.deepEqual(r.last.idleKey, { seq: 1, key: 'Backspace', repeat: false });
  await back(true);
  assert.deepEqual(r.last.idleKey, { seq: 2, key: 'Backspace', repeat: true });
  assert.deepEqual(r.idle, [{ seq: 1, key: 'Backspace', repeat: false }, { seq: 2, key: 'Backspace', repeat: true }]);
});

test('退格：正在组字的输入串不视为空，删除输入串时 idleKey 不变', async t => {
  const r = new Rig('zh');
  t.after(() => r.kb.stop());
  await r.kb.deploy();
  await r.kb.act({ kind: 'key', code: 'KeyN', shift: false });
  await r.kb.act({ kind: 'key', code: 'Backspace', shift: false });
  await r.kb.act({ kind: 'key', code: 'Backspace', shift: false, repeat: true });
  assert.deepEqual([r.last.idleKey, r.idle], [null, []]);
});

test('语音输入中还没说完的一句不算空，这时的退格 idleKey 不动', async t => {
  const r = new Rig('en', { en: 'letter' });
  t.after(() => r.kb.stop());
  await r.kb.deploy();
  await r.key('Backspace');
  await r.kb.act({ kind: 'dictate' });
  r.kb.dictated('你', false);
  await r.key('Backspace');
  assert.deepEqual([r.last.dictation, r.last.idleKey], ['你', { seq: 1, key: 'Backspace', repeat: false }]);
});

test('输入框为空时的按键：外接输入引擎未返回结果时也推送一次含 idleKey 的状态，其他按键和操作不改变序号', async t => {
  const r = new Rig(EXT.id);
  r.packs = [EXT];
  t.after(() => r.kb.stop());
  await r.kb.deploy();
  const before = r.states.length;
  await r.key('ArrowLeft');
  assert.ok(r.states.length > before);
  assert.deepEqual(r.last.idleKey, { seq: 1, key: 'ArrowLeft', repeat: false });
  await r.key('Delete');
  await r.key('Enter');
  await r.kb.act({ kind: 'caret', position: 0 });
  await r.kb.act({ kind: 'clear' });
  assert.deepEqual(r.idle, [{ seq: 1, key: 'ArrowLeft', repeat: false }]);
});

test('方向键：仅在输入框为空时写入 idleKey，有文字时仅移动输入框光标', async t => {
  const r = new Rig('en', { en: 'letter' });
  t.after(() => r.kb.stop());
  await r.kb.deploy();
  const key = (code: KeyCode, repeat = false): Promise<void> => r.kb.act({ kind: 'key', code, shift: false, repeat });
  await r.kb.act({ kind: 'text', text: 'ab' });
  await key('ArrowLeft');
  await key('ArrowLeft', true);
  await key('ArrowRight');
  await key('ArrowUp');
  await key('ArrowDown');
  assert.deepEqual(r.idle, []);
  await r.kb.act({ kind: 'clear' });
  await key('ArrowLeft');
  await key('ArrowLeft', true);
  await key('ArrowRight');
  await key('ArrowUp');
  await key('ArrowDown');
  await key('Home');
  assert.deepEqual(r.idle.map(({ seq, key, repeat }) => [seq, key, repeat]), [
    [1, 'ArrowLeft', false], [2, 'ArrowLeft', true], [3, 'ArrowRight', false], [4, 'ArrowUp', false], [5, 'ArrowDown', false],
  ]);
});

// 两个模式各写了一份联想表的拼音
const PREDICTING = pack('pz', { schema: 'clover', modes: [{ id: 'simp', label: '简', predict: 'hans' }, { id: 'trad', label: '繁', predict: 'hant' }] });

// 当前语言是 PREDICTING 的键盘服务
async function predicting(modes: Record<string, string> = {}): Promise<Rig> {
  const r = new Rig('pz', modes);
  r.packs = [PREDICTING, ZH, JA];
  await r.kb.deploy();
  return r;
}

test('联想：rime 上屏后按光标前的文字查当前模式的联想表；点选联想词插入输入框并再查；不在显示着的联想词里的不处理', async () => {
  const r = await predicting();
  r.after = { 'hans:[ni]': ['好', '们'], 'hans:[ni]好': ['吗'] };
  assert.deepEqual(r.last.predictions, []);
  await r.type('ni');
  assert.deepEqual(r.looked, []);
  await r.key('Space');
  assert.equal(r.last.text, '[ni]');
  assert.deepEqual(r.last.predictions, ['好', '们']);
  assert.deepEqual(r.last.candidates, []);
  assert.equal(r.last.composition, '');
  await r.kb.act({ kind: 'predict', text: '好' });
  assert.equal(r.last.text, '[ni]好');
  assert.deepEqual(r.last.predictions, ['吗']);
  await r.kb.act({ kind: 'predict', text: '们' });
  assert.equal(r.last.text, '[ni]好');
  assert.deepEqual(r.last.predictions, []);
  await r.kb.act({ kind: 'predict', text: '吗' });
  assert.equal(r.last.text, '[ni]好');
  assert.deepEqual(r.looked, ['hans:[ni]', 'hans:[ni]好']);
  // 光标不在末尾时只看光标之前的文字
  await r.kb.act({ kind: 'caret', position: 0 });
  r.after['hans:[a]'] = ['啊'];
  await r.type('a');
  await r.key('Space');
  assert.equal(r.last.text, '[a][ni]好');
  assert.deepEqual(r.last.predictions, ['啊']);
  await r.kb.stop();
});

test('联想：显示着时各键与输入框为空闲时相同，下一次操作时清除；打字母开始新的输入', async () => {
  const r = await predicting();
  r.after = { 'hans:[ni]': ['好'], 'hans:[ni] [ni]': ['好'], 'hans:[ni][ni]': ['好'], 'hans:[ni][ni]1[ni]': ['好'] };
  const say = async (): Promise<void> => {
    await r.type('ni');
    await r.key('Space');
    assert.deepEqual(r.last.predictions, ['好']);
  };
  await say();
  await r.key('Space');
  assert.equal(r.last.text, '[ni] ');
  assert.deepEqual(r.last.predictions, []);
  await say();
  await r.key('Backspace');
  assert.equal(r.last.text, '[ni] [ni');
  assert.deepEqual(r.last.predictions, []);
  await r.kb.act({ kind: 'clear' });
  await say();
  await r.kb.act({ kind: 'caret', position: 4 });
  assert.deepEqual(r.last.predictions, []);
  await say();
  await r.key('Digit1');
  assert.equal(r.last.text, '[ni][ni]1');
  assert.deepEqual(r.last.predictions, []);
  await say();
  await r.type('n');
  assert.deepEqual(r.last.predictions, []);
  assert.equal(r.last.composition, 'n');
  assert.equal(r.last.text, '[ni][ni]1[ni]');
  await r.kb.stop();
});

test('联想：选了一段候选而输入未结束、插入的文字、语音输入的结果、发送之后均没有联想词', async () => {
  const r = await predicting();
  r.after = new Proxy({}, { get: () => ['词'] }) as Record<string, string[]>;
  // 确认了前一段、后面还有无法转换的输入：仍在输入中，没有文字上屏
  await r.type('nivx');
  await r.kb.act({ kind: 'select', index: 0 });
  assert.equal(r.last.composition, '[ni]vx');
  assert.deepEqual(r.last.predictions, []);
  assert.deepEqual(r.looked, []);
  await r.kb.act({ kind: 'clear' });
  // 输入中插入文字：输入串先上屏，之后没有联想词
  await r.type('ni');
  await r.kb.act({ kind: 'text', text: '常用语' });
  assert.equal(r.last.text, '[ni]常用语');
  assert.deepEqual(r.last.predictions, []);
  await r.kb.act({ kind: 'clear' });
  // 显示着联想词时到达的语音输入结果清除它们
  await r.type('ni');
  await r.key('Space');
  assert.deepEqual(r.last.predictions, ['词']);
  r.kb.dictated('说完的一句', true);
  await r.settle();
  assert.equal(r.last.text, '[ni]说完的一句');
  assert.deepEqual(r.last.predictions, []);
  await r.kb.act({ kind: 'clear' });
  // 输入中发送：输入串上屏后发出，输入框清空
  await r.type('ni');
  await r.kb.act({ kind: 'send' });
  assert.equal(r.sent.at(-1)?.payload.text, '[ni]');
  assert.deepEqual(r.last.predictions, []);
  // PIN 开着时文字留在输入框，同样没有联想词
  await r.kb.act({ kind: 'settings', patch: { pinMessage: true } });
  await r.type('ni');
  await r.kb.act({ kind: 'send' });
  assert.equal(r.last.text, '[ni]');
  assert.deepEqual(r.last.predictions, []);
  await r.kb.stop();
});

test('联想：繁体模式查繁体的表；设置关闭、模式没有写联想表、不出候选的模式均不查；关闭设置时清除显示着的联想词', async () => {
  const r = await predicting({ pz: 'trad' });
  r.after = { 'hant:[ni]': ['們'], 'hans:[ni]': ['们'] };
  const say = async (): Promise<void> => {
    await r.kb.act({ kind: 'clear' });
    await r.type('ni');
    await r.key('Space');
  };
  await say();
  assert.deepEqual(r.last.predictions, ['們']);
  await r.kb.act({ kind: 'lang', lang: 'pz', mode: 'simp' });
  assert.deepEqual(r.last.predictions, []);
  await say();
  assert.deepEqual(r.last.predictions, ['们']);
  await r.kb.act({ kind: 'settings', patch: { predict: false } });
  assert.deepEqual(r.last.predictions, []);
  const looked = r.looked.length;
  await say();
  assert.deepEqual(r.last.predictions, []);
  await r.kb.act({ kind: 'settings', patch: { predict: true } });
  await r.kb.act({ kind: 'lang', lang: 'zh' });
  await say();
  await r.kb.act({ kind: 'lang', lang: 'ja', mode: 'hiragana' });
  await r.type('ni');
  await r.key('Enter');
  assert.deepEqual(r.last.predictions, []);
  assert.equal(r.looked.length, looked);
  await r.kb.stop();
});

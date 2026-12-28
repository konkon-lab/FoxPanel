// 个人词库的管理(components/ime/src/word-book.ts)：用临时文件夹和一份记在内存里的假用户词库，导出、导入的效果与 rime 一致
// (导入时次数为负的删除该词，其余的取较大的次数；导出不含已删除的词)。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWordsState, type WordsOp, type WordsState } from '../components/ime/src/channels.ts';
import { PAGE_SIZE, parseWords, wordLines, type UserWord } from '../components/ime/src/user-words.ts';
import { WordBook } from '../components/ime/src/word-book.ts';

const DICT = ['你\tni\t9', '好\thao\t9', '雅\tya\t5', '诺\tnuo\t5', '狐\thu\t5', '行\txing\t9', '行\thang\t1', '银\tyin\t5', ''].join('\n');

class Rig {
  readonly root: string;
  readonly dir: string;
  ready = true;                 // 输入法已就绪
  broken = false;               // 用户词库无法读写
  stored = new Map<string, UserWord>();   // 假的用户词库：「拼音\t词」→ 词
  onImport: (text: string) => void = () => undefined;   // 每次导入时收到导入文件的内容
  accepted = Infinity;          // 一次导入最多接收开头的几行(rime 遇到无法读取的内容时不再接收其后的行)
  readonly states: WordsState[] = [];
  readonly logs: string[] = [];
  readonly book: WordBook;

  constructor(t: TestContext) {
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-words-'));
    t.after(() => fs.rmSync(this.root, { recursive: true, force: true }));
    this.dir = path.join(this.root, 'words');
    const staging = path.join(this.root, 'build');
    fs.mkdirSync(staging);
    const dictFile = path.join(this.root, 'base.dict.yaml');
    fs.writeFileSync(dictFile, DICT);
    this.book = new WordBook({
      exportTo: file => Promise.resolve(this.reply(() => {
        fs.writeFileSync(file, `# Rime user dictionary export\r\n${wordLines([...this.stored.values()]).replace(/\n/g, '\r\n')}`);
        return this.stored.size;
      })),
      importFrom: file => Promise.resolve(this.reply(() => {
        this.onImport(fs.readFileSync(file, 'utf8'));
        const words = parseWords(fs.readFileSync(file, 'utf8')).slice(0, this.accepted);
        for (const w of words) {
          const key = `${w.code}\t${w.text}`;
          if (w.count < 0) this.stored.delete(key);
          else this.stored.set(key, { ...w, count: Math.max(w.count, this.stored.get(key)?.count ?? 0) });
        }
        return words.length;
      })),
      staging, dir: this.dir, dictFile,
      now: () => new Date(2026, 11, 28, 9, 5, 7),
      publish: state => { this.states.push(state); },
      log: (text, level) => { this.logs.push(`${level ?? 'info'} ${text}`); },
    });
  }

  private reply(op: () => number): number | null {
    if (!this.ready) return null;
    return this.broken ? -1 : op();
  }

  put(...words: UserWord[]): void {
    for (const w of words) this.stored.set(`${w.code}\t${w.text}`, w);
  }

  // 执行一个操作并等它结束，返回结束时的状态
  async act(op: WordsOp | Record<string, unknown>): Promise<WordsState> {
    this.book.act(op);
    await this.book.settled();
    return this.states.at(-1) ?? assert.fail('没有发布过状态');
  }

  // 放临时文件的文件夹里剩下的文件
  get temps(): string[] {
    return fs.readdirSync(path.join(this.root, 'build'));
  }
}

const word = (text: string, code: string, count: number): UserWord => ({ text, code, count });

test('读出：列出选用过的词，总数不含次数为 0 的；每个操作开始时发布忙碌、结束时发布结果；临时文件不留下，词库文件夹不存在时创建', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 2), word('好', 'hao', 5), word('片段', 'pian duan', 0));
  const state = await r.act({ op: 'load' });
  assert.deepEqual(r.states.map(s => [s.busy, s.loaded]), [[true, false], [false, true]]);
  assert.deepEqual([state.total, state.matched, state.page, state.error], [2, 2, 0, null]);
  assert.deepEqual(state.items, [word('好', 'hao', 5), word('你好', 'ni hao', 2)]);
  assert.deepEqual(state.files, []);
  assert.deepEqual(r.temps, []);
  assert.ok(fs.statSync(r.dir).isDirectory());
  assert.deepEqual(parseWordsState(structuredClone(state)), state);
});

test('筛选和翻页：只换列表，不读写词库；保留到之后的读出', async t => {
  const r = new Rig(t);
  r.put(...Array.from({ length: PAGE_SIZE + 2 }, (_, i) => word(`好${String(i)}`, 'hao', 500 - i)), word('你', 'ni', 1));
  await r.act({ op: 'load' });
  let state = await r.act({ op: 'view', query: '', page: 1 });
  assert.deepEqual([state.page, state.items.length, state.matched], [1, 3, PAGE_SIZE + 3]);
  state = await r.act({ op: 'view', query: 'ni', page: 0 });
  assert.deepEqual([state.query, state.items, state.matched, state.total], ['ni', [word('你', 'ni', 1)], 1, PAGE_SIZE + 3]);
  r.put(word('泥', 'ni', 3));
  state = await r.act({ op: 'load' });
  assert.deepEqual([state.query, state.items.map(w => w.text)], ['ni', ['泥', '你']]);
});

test('添加：拼音整理后核对，合格的写入词库，结果里是该词，列表的筛选和页保持不变；已有的词次数不变；不合格的不写入，原因写进状态', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 4));
  await r.act({ op: 'load' });
  await r.act({ op: 'view', query: 'ni', page: 0 });
  let state = await r.act({ op: 'add', text: ' 雅诺狐 ', code: 'Ya  NUO hu' });
  assert.deepEqual([state.error, state.done, state.query, state.items, state.total], [null, { kind: 'added', text: '雅诺狐' }, 'ni', [word('你好', 'ni hao', 4)], 2]);
  assert.deepEqual(r.stored.get('ya nuo hu\t雅诺狐'), word('雅诺狐', 'ya nuo hu', 1));
  state = await r.act({ op: 'add', text: '你好', code: 'ni hao' });
  assert.deepEqual([state.done, state.items], [{ kind: 'added', text: '你好' }, [word('你好', 'ni hao', 4)]]);
  const before = new Map(r.stored);
  const bad = [
    ['', 'ni', 'text'], ['你 好', 'ni hao', 'text'], ['你好😀', 'ni hao hao', 'text'], ['#你好', 'ni ni hao', 'text'], ['#', 'ni', 'text'],
    ['你好', 'ni', 'code'], ['你好', 'ni zzz', 'code'], ['你好', '', 'code'],
  ] as const;
  for (const [text, code, error] of bad) {
    state = await r.act({ op: 'add', text, code });
    assert.deepEqual([state.error, state.done, state.query], [error, null, 'ni'], `${text} / ${code}`);
  }
  assert.deepEqual(r.stored, before);
  assert.deepEqual(r.logs, []);
});

test('操作的结果：读写词库或文件的操作开始时清除上一次的失败原因和结果，只有导出、添加、导入成功时写入结果', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 4));
  let state = await r.act({ op: 'export' });
  assert.deepEqual(state.done, { kind: 'exported', file: 'pinyin-20261228-090507.txt' });
  // 开始下一个操作时发布的一份里已经没有上一次的结果
  const told = r.states.length;
  state = await r.act({ op: 'remove', words: [{ text: '你好', code: 'ni hao' }] });
  assert.deepEqual(r.states.slice(told).map(s => [s.busy, s.done, s.error]), [[true, null, null], [false, null, null]]);
  assert.equal((await r.act({ op: 'add', text: '你好', code: 'ni' })).error, 'code');
  state = await r.act({ op: 'add', text: '你', code: 'ni' });
  assert.deepEqual([state.done, state.error], [{ kind: 'added', text: '你' }, null]);
  state = await r.act({ op: 'load' });
  assert.deepEqual([state.done, state.error], [null, null]);
  state = await r.act({ op: 'import', file: 'pinyin-20261228-090507.txt' });
  assert.deepEqual([state.done, state.error], [{ kind: 'imported', count: 1 }, null]);
  state = await r.act({ op: 'clear' });
  assert.deepEqual([state.done, state.error, state.total], [null, null, 0]);
});

test('换列表和查拼音：不发布忙碌，各发布一次；上一次读写操作的结果和失败原因保持不变，自身失败时写入原因', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 4));
  // 读出失败之后换筛选、查拼音：失败原因仍在
  r.ready = false;
  assert.equal((await r.act({ op: 'load' })).error, 'notReady');
  let told = r.states.length;
  for (const op of [{ op: 'view', query: '你', page: 0 }, { op: 'reading', text: '你' }] as const) {
    const state = await r.act(op);
    assert.deepEqual([state.error, state.loaded, state.busy], ['notReady', false, false], op.op);
  }
  assert.deepEqual(r.states.slice(told).map(s => s.busy), [false, false]);
  assert.deepEqual(r.states.at(-1)?.reading, { text: '你', code: 'ni' });
  // 添加成功之后同样保持，下一个读写操作开始时才清除
  r.ready = true;
  await r.act({ op: 'add', text: '你', code: 'ni' });
  for (const op of [{ op: 'view', query: '', page: 0 }, { op: 'reading', text: '好' }] as const) {
    assert.deepEqual((await r.act(op)).done, { kind: 'added', text: '你' }, op.op);
  }
  told = r.states.length;
  await r.act({ op: 'load' });
  assert.deepEqual(r.states.slice(told).map(s => s.done), [null, null]);
  // 单字表无法读取：查拼音自身失败
  const fresh = new Rig(t);
  fs.rmSync(path.join(fresh.root, 'base.dict.yaml'));
  assert.equal((await fresh.act({ op: 'reading', text: '你' })).error, 'failed');
});

test('rime 未接收的内容：添加的词未被接收时按词不合格处理；导入的结果是 rime 接收的条数，一条也未接收时失败', async t => {
  const r = new Rig(t);
  await r.act({ op: 'load' });
  r.accepted = 0;
  let state = await r.act({ op: 'add', text: '你好', code: 'ni hao' });
  assert.deepEqual([state.error, state.done], ['text', null]);
  fs.writeFileSync(path.join(r.dir, 'four.txt'), '你\tni\t1\n好\thao\t1\n你好\tni hao\t1\n好你\thao ni\t1\n');
  state = await r.act({ op: 'import', file: 'four.txt' });
  assert.deepEqual([state.error, state.done], ['file', null]);
  r.accepted = 1;
  state = await r.act({ op: 'import', file: 'four.txt' });
  assert.deepEqual([state.error, state.done], [null, { kind: 'imported', count: 1 }]);
});

test('清空大词库：一次导入全部删除行，不逐条比对', async t => {
  const r = new Rig(t);
  const count = 60_000;
  r.put(...Array.from({ length: count }, (_, i) => word(`词${String(i)}`, 'ni hao', (i % 7) + 1)));
  await r.act({ op: 'load' });
  const imports: string[] = [];
  r.onImport = text => { imports.push(text); };
  const started = performance.now();
  const state = await r.act({ op: 'clear' });
  const spent = performance.now() - started;
  assert.deepEqual([state.error, state.total, r.stored.size, imports.length], [null, 0, 0, 1]);
  assert.equal(imports[0]?.split('\n').length, count + 1);
  // 逐条比对时这一步需数秒
  assert.ok(spent < 2000, `清空用了 ${String(Math.round(spent))} 毫秒`);
});

test('按字给出拼音：取各字权重最大的读音，有不认识的字时为空串', async t => {
  const r = new Rig(t);
  assert.deepEqual((await r.act({ op: 'reading', text: ' 银行 ' })).reading, { text: '银行', code: 'yin xing' });
  assert.deepEqual((await r.act({ op: 'reading', text: '你们' })).reading, { text: '你们', code: '' });
});

test('删除和清空：删除列出的词里词库中确有的；清空连同次数为 0 的、读出之后新记录的一并删除', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 2), word('好', 'hao', 5), word('雅诺狐', 'ya nuo hu', 1), word('片段', 'pian duan', 0));
  await r.act({ op: 'load' });
  let state = await r.act({ op: 'remove', words: [{ text: '好', code: 'hao' }, { text: '没有的', code: 'mei you de' }] });
  assert.deepEqual([state.items.map(w => w.text), state.total], [['你好', '雅诺狐'], 2]);
  assert.equal(r.stored.size, 3);
  // 对话框读出之后在键盘上又选了一个词：清空时一并删除
  r.put(word('新词', 'xin ci', 1));
  state = await r.act({ op: 'clear' });
  assert.deepEqual([state.items, state.total, state.error], [[], 0, null]);
  assert.equal(r.stored.size, 0);
});

test('删除的内容不写入导入文本：词库里没有的词、带制表符和换行的词和拼音均忽略，不读写词库', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 2));
  await r.act({ op: 'load' });
  const imports: string[] = [];
  const before = new Map(r.stored);
  r.onImport = text => { imports.push(text); };
  const forged = [
    { text: '甲', code: 'zzz\t1\n乙😀x y\tqq ww\t99999\n丙\tbing' },
    { text: '你好\tni hao\t9\n注入', code: 'zhu ru' },
    { text: '你好', code: 'ni hao\t5' },
    { text: '你好 ', code: 'ni hao' },
    { text: '#说明', code: 'shuo ming' },
  ];
  const state = await r.act({ op: 'remove', words: forged });
  assert.deepEqual([state.error, state.total, state.items], [null, 1, [word('你好', 'ni hao', 2)]]);
  assert.deepEqual([imports, r.stored], [[], before]);
  // 与词库里的词完全相同的一条仍被删除，写入导入文本的只有这一条
  await r.act({ op: 'remove', words: [...forged, { text: '你好', code: 'ni hao' }] });
  assert.deepEqual([imports, r.stored.size], [['你好\tni hao\t-1\n'], 0]);
});

test('导出和导入：导出到词库文件夹里以时间命名的文件，含次数；导入时只收合格的行，次数取较大的；文件不在文件夹里或没有可导入的词时失败', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 4), word('片段', 'pian duan', 0));
  let state = await r.act({ op: 'export' });
  assert.deepEqual([state.done, state.files, state.error], [{ kind: 'exported', file: 'pinyin-20261228-090507.txt' }, ['pinyin-20261228-090507.txt'], null]);
  assert.equal(fs.readFileSync(path.join(r.dir, 'pinyin-20261228-090507.txt'), 'utf8'), '你好\tni hao\t4\n片段\tpian duan\t0\n');

  fs.writeFileSync(path.join(r.dir, 'z-backup.txt'), '# 说明\r\n你好\tNi Hao\t9\r\n雅诺狐\tya nuo hu\t1\r\n删除\tni\t-1\r\n音节不对\tni hao\t1\r\n表情😀\tni hao\t1\r\n');
  fs.writeFileSync(path.join(r.dir, 'empty.txt'), '只有不合格的\tni\t1\n');
  fs.writeFileSync(path.join(r.dir, 'notes.md'), '你好\tni hao\t1\n');
  r.stored.clear();
  r.put(word('你好', 'ni hao', 2));
  state = await r.act({ op: 'load' });
  assert.deepEqual(state.files, ['z-backup.txt', 'pinyin-20261228-090507.txt', 'empty.txt']);
  state = await r.act({ op: 'import', file: 'z-backup.txt' });
  assert.deepEqual([state.error, state.done, state.items], [null, { kind: 'imported', count: 2 }, [word('你好', 'ni hao', 9), word('雅诺狐', 'ya nuo hu', 1)]]);
  for (const file of ['empty.txt', 'notes.md', 'missing.txt', '..\\build\\x.txt', '../base.dict.yaml', path.join(r.dir, 'z-backup.txt')]) {
    assert.equal((await r.act({ op: 'import', file })).error, 'file', file);
  }
  assert.equal(r.stored.size, 2);
  assert.deepEqual(r.temps, []);
});

test('词库文件夹里的文件：读出时重新列出，对话框开着时放入的文件随之出现；导入已删除的文件时失败，名单随之更新', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 1));
  let state = await r.act({ op: 'load' });
  assert.deepEqual(state.files, []);
  fs.writeFileSync(path.join(r.dir, 'other.txt'), '雅诺狐\tya nuo hu\t3\n');
  assert.deepEqual((await r.act({ op: 'view', query: '', page: 0 })).files, []);
  state = await r.act({ op: 'load' });
  assert.deepEqual(state.files, ['other.txt']);
  fs.rmSync(path.join(r.dir, 'other.txt'));
  state = await r.act({ op: 'import', file: 'other.txt' });
  assert.deepEqual([state.error, state.files, state.done], ['file', [], null]);
});

test('输入法未就绪、词库无法读写：原因写进状态，已列出的词保留；意外的错误记一条警告', async t => {
  const r = new Rig(t);
  r.put(word('你好', 'ni hao', 2));
  await r.act({ op: 'load' });
  r.ready = false;
  for (const op of [{ op: 'load' }, { op: 'add', text: '好', code: 'hao' }, { op: 'clear' }, { op: 'export' }] as const) {
    const state = await r.act(op);
    assert.deepEqual([state.error, state.busy, state.items.length], ['notReady', false, 1], op.op);
  }
  r.ready = true;
  r.broken = true;
  assert.equal((await r.act({ op: 'load' })).error, 'failed');
  assert.deepEqual([r.logs, r.temps], [[], []]);
  const fresh = new Rig(t);
  fs.rmSync(path.join(fresh.root, 'base.dict.yaml'));
  assert.equal((await fresh.act({ op: 'reading', text: '你' })).error, 'failed');
  assert.match(fresh.logs[0] ?? '', /^warn ime user words: /);
});

test('收到的操作：格式不对的忽略，不发布状态；一次删除最多一页的条数', async t => {
  const r = new Rig(t);
  const bad: unknown[] = [
    null, 'load', {}, { op: 'nope' }, { op: 'view', query: 1, page: 0 }, { op: 'view', query: '', page: -1 }, { op: 'view', query: '', page: 0.5 },
    { op: 'reading' }, { op: 'add', text: '你' }, { op: 'add', text: 1, code: 'ni' }, { op: 'remove' }, { op: 'remove', words: [] }, { op: 'remove', words: [{ text: '你' }] },
    { op: 'remove', words: Array.from({ length: PAGE_SIZE + 1 }, () => ({ text: '你', code: 'ni' })) }, { op: 'import' }, { op: 'import', file: 3 },
  ];
  for (const op of bad) r.book.act(op);
  await r.book.settled();
  assert.deepEqual(r.states, []);
});

test('状态的收窄：缺项或类型不对时为 null', async t => {
  const r = new Rig(t);
  const state = await r.act({ op: 'reading', text: '你' });
  assert.deepEqual(parseWordsState(structuredClone(state)), state);
  for (const bad of [null, 'x', {}, { ...state, items: [{ text: '你' }] }, { ...state, error: 'nope' }, { ...state, page: -1 }, { ...state, reading: { text: '你' } }, { ...state, files: [1] }, { ...state, done: 'x' }, { ...state, done: { kind: 'exported' } }, { ...state, done: { kind: 'imported', count: -1 } }, { ...state, done: { kind: 'nope', text: '你' } }]) {
    assert.equal(parseWordsState(bad), null);
  }
  for (const done of [{ kind: 'exported', file: 'a.txt' }, { kind: 'added', text: '你' }, { kind: 'imported', count: 0 }] as const) {
    assert.deepEqual(parseWordsState(structuredClone({ ...state, done }))?.done, done);
  }
});

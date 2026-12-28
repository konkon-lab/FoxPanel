// 个人词库的管理(主进程部分)：读出拼音的 rime 用户词库，筛选和分页，添加、删除、清空，导出到词库文件夹、从其中的文件导入。
// 主窗口部分发来的操作在 act 里收窄后依次执行，每个操作结束时发布一次状态。状态里的结果和失败原因属于最近一次读写词库或文件的操作，
// 换列表、查拼音不清除它们。

import fs from 'node:fs';
import path from 'node:path';
import type { MainContext } from '@konkon-lab/foxpanel-sdk';
import { errorText, isCount, isObject } from '../../_shared/util.ts';
import { NO_WORDS, type WordsError, type WordsState } from './channels.ts';
import { normalizeCode, PAGE_SIZE, parseWords, Readings, wordFault, wordLines, wordsPage, type UserWord } from './user-words.ts';

export interface WordBookDeps {
  exportTo(file: string): Promise<number | null>;     // 用户词库导出到 file：条数，失败为 -1，输入法未就绪时为 null
  importFrom(file: string): Promise<number | null>;   // file 导入用户词库：同上
  staging: string;      // 放临时文件的文件夹
  dir: string;          // 词库文件夹：导出的文件放在这里，导入其中的文件
  dictFile: string;     // 拼音词库的单字表
  now(): Date;
  publish(state: WordsState): void;
  log: MainContext['log'];
}

const TEMP = 'word_book.txt';   // 导出、导入经过的临时文件
const FILE = /^[^\\/:*?"<>|]+\.txt$/;   // 词库文件夹里的一个文本文件的名字

// 导出文件的名字：pinyin-年月日-时分秒.txt
function fileName(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `pinyin-${String(at.getFullYear())}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.txt`;
}

// 词库里一条的标识：词和拼音均相同的是同一条
const wordKey = (w: Pick<UserWord, 'text' | 'code'>): string => `${w.code}\t${w.text}`;

class Fault extends Error {
  readonly reason: WordsError;
  constructor(reason: WordsError) {
    super(reason);
    this.reason = reason;
  }
}

export class WordBook {
  private readonly deps: WordBookDeps;
  private words: UserWord[] = [];           // 词库里的全部词(含次数为 0 的)
  private state: WordsState = NO_WORDS;
  private readings: Readings | null = null;
  private ops: Promise<void> = Promise.resolve();   // 操作队列的末尾

  constructor(deps: WordBookDeps) {
    this.deps = deps;
  }

  // 主窗口部分发来的一个操作；格式不对的忽略
  act(raw: unknown): void {
    if (!isObject(raw)) return;
    const { op, query, page, text, code, words, file } = raw;
    switch (op) {
      case 'load': return this.run(() => this.load());
      case 'view':
        if (typeof query === 'string' && isCount(page)) this.peek(() => Promise.resolve(this.view(query, page)));
        return;
      case 'reading':
        if (typeof text === 'string') this.peek(() => this.read(text));
        return;
      case 'add':
        if (typeof text === 'string' && typeof code === 'string') this.run(() => this.add(text, code));
        return;
      case 'remove': {
        // 只收窄形状；内容在执行时与词库里的词比对，不在其中的不写入导入文本
        const picked = Array.isArray(words) ? words.flatMap((w: unknown) => (isObject(w) && typeof w['text'] === 'string' && typeof w['code'] === 'string' ? [{ text: w['text'], code: w['code'] }] : [])) : [];
        if (picked.length && picked.length <= PAGE_SIZE) this.run(() => this.remove(picked));
        return;
      }
      case 'clear': return this.run(() => this.clear());
      case 'export': return this.run(() => this.save());
      case 'import':
        if (typeof file === 'string') this.run(() => this.restore(file));
        return;
      default:
    }
  }

  // 等待已收到的操作全部结束
  settled(): Promise<void> {
    return this.ops;
  }

  // 排队执行一个读写词库或文件的操作：开始时发布忙碌并清除上一次这类操作的结果，结束时发布结果；失败的原因写进状态
  private run(op: () => Promise<void>): void {
    this.ops = this.ops.then(async () => {
      this.set({ busy: true, done: null, error: null });
      this.set({ busy: false, error: await this.faultOf(op) });
    });
  }

  // 排队执行一个只换列表或查拼音的操作：不发布忙碌，结束时发布一次；上一次读写操作的结果和失败原因保持不变，自身失败时写入原因
  private peek(op: () => Promise<void>): void {
    this.ops = this.ops.then(async () => {
      const error = await this.faultOf(op);
      this.set(error ? { error } : {});
    });
  }

  // 执行 op：失败的原因，成功时为 null；意外的错误记一条警告
  private async faultOf(op: () => Promise<void>): Promise<WordsError | null> {
    try {
      await op();
      return null;
    } catch (e) {
      if (e instanceof Fault) return e.reason;
      this.deps.log(`ime user words: ${errorText(e)}`, 'warn');
      return 'failed';
    }
  }

  private set(patch: Partial<WordsState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.publish(this.state);
  }

  // 列表换筛选文字或页
  private view(query: string, page: number): void {
    const shown = wordsPage(this.words, query, page);
    this.state = { ...this.state, query, total: this.words.filter(w => w.count > 0).length, ...shown };
  }

  // 读出用户词库和词库文件夹里的文件
  private async load(): Promise<void> {
    const temp = path.join(this.deps.staging, TEMP);
    try {
      this.check(await this.deps.exportTo(temp));
      this.words = parseWords(await fs.promises.readFile(temp, 'utf8'));
    } finally {
      await fs.promises.rm(temp, { force: true });
    }
    this.state = { ...this.state, loaded: true, files: await this.files() };
    this.view(this.state.query, this.state.page);
  }

  // 导出、导入的结果：未就绪或失败时抛出
  private check(count: number | null): number {
    if (count === null) throw new Fault('notReady');
    if (count < 0) throw new Fault('failed');
    return count;
  }

  // 词库文件夹里的文本文件，名字靠后(新导出)的在前；文件夹不存在时创建
  private async files(): Promise<string[]> {
    await fs.promises.mkdir(this.deps.dir, { recursive: true });
    return (await fs.promises.readdir(this.deps.dir)).filter(name => FILE.test(name)).sort().reverse();
  }

  // 把 words 导入用户词库(次数为负的是删除)，之后重新读出；返回 rime 实际接收的条数
  private async change(words: readonly UserWord[]): Promise<number> {
    const temp = path.join(this.deps.staging, TEMP);
    let count = 0;
    try {
      await fs.promises.writeFile(temp, wordLines(words));
      count = this.check(await this.deps.importFrom(temp));
    } finally {
      await fs.promises.rm(temp, { force: true });
    }
    await this.load();
    return count;
  }

  private async book(): Promise<Readings> {
    this.readings ??= new Readings(await fs.promises.readFile(this.deps.dictFile, 'utf8'));
    return this.readings;
  }

  // 按字给出 text 的拼音，供添加前核对
  private async read(text: string): Promise<void> {
    const word = text.trim();
    this.state = { ...this.state, reading: { text: word, code: (await this.book()).of(word) } };
  }

  // 添加一个词；已有的词次数不变。列表的筛选和页保持不变
  private async add(text: string, code: string): Promise<void> {
    const word = { text: text.trim(), code: normalizeCode(code), count: 1 };
    const fault = wordFault(word.text, word.code, (await this.book()).syllables);
    if (fault) throw new Fault(fault);
    // 核对通过而 rime 未接收的词按词不合格处理
    if (!await this.change([word])) throw new Fault('text');
    this.state = { ...this.state, done: { kind: 'added', text: word.text } };
  }

  // 删除 picked 里词库中确有的词(词和拼音均相同)；其余的忽略，一条也不在词库里时不读写词库
  private async remove(picked: readonly Pick<UserWord, 'text' | 'code'>[]): Promise<void> {
    const wanted = new Set(picked.map(wordKey));
    await this.drop(this.words.filter(w => wanted.has(wordKey(w))));
  }

  // 删除全部：重新读出后删除读出的每一条，含读出之后键盘上新记录的词
  private async clear(): Promise<void> {
    await this.load();
    await this.drop(this.words);
  }

  // 以负的次数导入 words(均取自读出的词库)；为空时不读写词库
  private async drop(words: readonly UserWord[]): Promise<void> {
    if (words.length) await this.change(words.map(({ text, code }) => ({ text, code, count: -1 })));
  }

  // 导出到词库文件夹：重新读出后写成可再次导入的文本
  private async save(): Promise<void> {
    await this.load();
    const name = fileName(this.deps.now());
    await fs.promises.writeFile(path.join(this.deps.dir, name), wordLines(this.words));
    this.state = { ...this.state, done: { kind: 'exported', file: name }, files: await this.files() };
  }

  // 导入词库文件夹里的一个文件：只接收词和拼音合格、次数不为负的行。文件不在文件夹里时，状态里的文件名单随之更新
  private async restore(file: string): Promise<void> {
    const files = await this.files();
    this.state = { ...this.state, files };
    if (!FILE.test(file) || !files.includes(file)) throw new Fault('file');
    const { syllables } = await this.book();
    const words = parseWords(await fs.promises.readFile(path.join(this.deps.dir, file), 'utf8'))
      .map(w => ({ ...w, code: normalizeCode(w.code) }))
      .filter(w => w.count >= 0 && wordFault(w.text, w.code, syllables) === null);
    if (!words.length) throw new Fault('file');
    const count = await this.change(words);
    if (!count) throw new Fault('file');
    this.state = { ...this.state, done: { kind: 'imported', count } };
  }
}

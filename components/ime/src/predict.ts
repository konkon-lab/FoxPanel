// 联想表：一个词之后常接的词。表文件(vendor/rime/predict 下，scripts/predict-table.ts 生成)每行为 词\t联想词\t联想词…，
// 一个词一行，行按词的 UTF-8 字节排序；整个文件保留为一块字节，查找时二分。

import type { MainContext, PackMode } from '@konkon-lab/foxpanel-sdk';
import { errorText } from '../../_shared/util.ts';

const TAB = 0x09;
const NEWLINE = 0x0a;
const CONTEXT = 9;   // 表里的词最长的字数：联想只看文字末尾的这几个字

// 语言的模式写的联想表名(PackMode.predict)和它的文件名
export type PredictName = NonNullable<PackMode['predict']>;
export const PREDICT_FILES: Readonly<Record<PredictName, string>> = { hans: 'hans.txt', hant: 'hant.txt' };

export class PredictTable {
  private readonly data: Buffer;
  private readonly starts: Uint32Array;   // 各行开头的字节位置

  constructor(data: Buffer) {
    this.data = data;
    const starts = data.length ? [0] : [];
    for (let at = data.indexOf(NEWLINE); at >= 0 && at + 1 < data.length; at = data.indexOf(NEWLINE, at + 1)) starts.push(at + 1);
    this.starts = Uint32Array.from(starts);
  }

  // word 之后常接的词，按常用程度从高到低；表里没有该词时为空
  after(word: string): string[] {
    const key = Buffer.from(word);
    let low = 0;
    let high = this.starts.length - 1;
    while (key.length && low <= high) {
      const middle = (low + high) >> 1;
      const start = this.starts[middle] ?? 0;
      const end = this.lineEnd(start);
      const tab = this.data.indexOf(TAB, start);
      const order = key.compare(this.data, start, tab < 0 || tab > end ? end : tab);
      if (order === 0) return this.data.toString('utf8', start, end).split('\t').slice(1);
      if (order < 0) high = middle - 1;
      else low = middle + 1;
    }
    return [];
  }

  // text 之后常接的词：取 text 末尾在表里的最长的一段(最多 CONTEXT 个字)查；哪一段都不在表里时为空
  next(text: string): string[] {
    const tail = [...text].slice(-CONTEXT);
    for (let from = 0; from < tail.length; from++) {
      const words = this.after(tail.slice(from).join(''));
      if (words.length) return words;
    }
    return [];
  }

  // 从 start 开始的一行的结尾(不含换行)
  private lineEnd(start: number): number {
    const end = this.data.indexOf(NEWLINE, start);
    return end < 0 ? this.data.length : end;
  }
}

// 各联想表：用到时才读文件，读过的保留；文件无法读取时记一条警告，该表此后没有联想词
export class Predictor {
  private readonly tables = new Map<PredictName, Promise<PredictTable | null>>();
  private readonly read: (file: string) => Promise<Buffer>;
  private readonly log: MainContext['log'];

  // read 读出联想表的一个文件(文件名取自 PREDICT_FILES)
  constructor(read: (file: string) => Promise<Buffer>, log: MainContext['log']) {
    this.read = read;
    this.log = log;
  }

  // 名为 name 的表里 text 之后常接的词
  async next(name: PredictName, text: string): Promise<string[]> {
    let table = this.tables.get(name);
    if (!table) {
      table = this.read(PREDICT_FILES[name]).then(data => new PredictTable(data), (e: unknown) => {
        this.log(`ime predictions: cannot read ${PREDICT_FILES[name]}: ${errorText(e)}`, 'warn');
        return null;
      });
      this.tables.set(name, table);
    }
    return (await table)?.next(text) ?? [];
  }
}

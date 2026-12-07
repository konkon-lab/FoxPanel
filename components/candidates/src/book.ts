// 一批候选的目录：键盘状态里给的开头一段，排不满、翻到头时往后续取接上。候选栏的一行和展开后的一页各记各的翻页位置。
// 键盘状态里的候选换了一批就换一份新的目录。

import type { CandidateItem, CandidateSlice } from '@konkon-lab/foxpanel-sdk';

// 从 after 往后取 limit 个候选；取不到时回空的一段(next 为 null)，不抛出
export type ReadCandidates = (after: number, limit: number) => Promise<CandidateSlice>;

// 一种排法翻到了哪
export class Pager {
  readonly starts = [0];   // 翻过的各页的起点，最后一项是当前页的
  fit = 0;                 // 当前页完整放得下几个(量出来的)；还没量是 0

  get start(): number {
    return this.starts.at(-1)!;
  }

  // 下一页的起点；放得下几个还没量出来时一次翻一个
  get end(): number {
    return this.start + Math.max(1, this.fit);
  }

  get turned(): boolean {
    return this.starts.length > 1;
  }

  // 回到上一页的起点
  back(): void {
    if (this.turned) this.starts.pop();
  }

  // 回到第一页
  rewind(): void {
    this.starts.length = 1;
  }
}

export class CandidateBook {
  readonly items: CandidateItem[];
  readonly row = new Pager();    // 候选栏的一行
  readonly page = new Pager();   // 展开后的一页
  private next: number | null;   // 往后续取的位置；null = 取完了
  private readonly read: ReadCandidates;
  private reading: Promise<void> | null = null;   // 正在进行的续取

  constructor(items: readonly CandidateItem[], next: number | null, read: ReadCandidates) {
    this.items = items.slice();
    this.next = next;
    this.read = read;
  }

  // 后面还有没取的
  get open(): boolean {
    return this.next !== null;
  }

  hasNext(pager: Pager): boolean {
    return pager.end < this.items.length || this.open;
  }

  // 再取 count 个接在后面；取完了时不取，正在取时等那一次
  extend(count: number): Promise<void> {
    const after = this.next;
    if (this.reading || after === null) return this.reading ?? Promise.resolve();
    this.reading = this.read(after, count).then(slice => {
      this.items.push(...slice.items);
      // 位置没往前走的一段当作取完，不反复取同一处
      this.next = slice.next === after ? null : slice.next;
      this.reading = null;
    });
    return this.reading;
  }

  // 翻一页：往后翻到已有候选的末尾时续取一页的量再翻
  async turn(pager: Pager, dir: -1 | 1): Promise<void> {
    if (dir < 0) return pager.back();
    if (pager.end >= this.items.length) await this.extend(Math.max(1, pager.fit));
    if (pager.end < this.items.length) pager.starts.push(pager.end);
  }
}

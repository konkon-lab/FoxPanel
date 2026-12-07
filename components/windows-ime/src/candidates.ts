// 输入法一次只给一页候选：这里把相邻的几页并成一批给键盘，每个候选一个自己的标识；键盘按标识选词时翻到那一页按页内的选词键。
// 往后读完都翻回起始页，输入法那边空格选的仍是第一个候选。读和翻页都靠按输入法的翻页键，每按一下核对组字和候选对不对得上。

import type { CandidateItem, CandidateSlice } from '@konkon-lab/foxpanel-sdk';
import { MAX_SLICE } from '../../_shared/keyboard-engine.ts';
import type { InputMethod } from './methods.ts';
import type { InputSnapshot, TsfInput } from './tsf.ts';

type Input = Pick<TsfInput, 'press' | 'read' | 'focused'>;
type Paging = Pick<InputMethod, 'pagesPerBatch' | 'pageKeys' | 'selectKeys'>;
type Direction = -1 | 1;
// 一个候选在输入法那边的位置：第几页(从这一批的起始页数)和页内的那一项
type Choice = { page: number; item: CandidateItem };

// 给键盘的输入状态：候选是并好的一批，next = 往后续取的位置(后面没有了是 null)
export interface PagedSnapshot extends InputSnapshot {
  next: number | null;
}

const NOTHING: CandidateSlice = { items: [], next: null };

const sameList = (a: CandidateItem[], b: CandidateItem[]): boolean => a === b || (a.length === b.length
  && a.every((item, i) => item.index === b[i]?.index && item.text === b[i]?.text));
const sameInput = (a: InputSnapshot, b: InputSnapshot): boolean =>
  a.composition === b.composition && a.compositionCaret === b.compositionCaret;

// 一次操作里在输入法那边翻到了第几页(position，从开始时那一页数)。组字变了、上屏了或失焦了就不再翻，state 是输入法最后交回的状态
class Cursor {
  readonly input: Input;
  readonly method: Paging;
  readonly origin: InputSnapshot;
  state: InputSnapshot;
  position = 0;

  constructor(input: Input, method: Paging) {
    this.input = input;
    this.method = method;
    this.origin = this.state = input.read();
  }

  private get active(): boolean {
    return this.input.focused && !this.state.commit && !!this.state.candidates.length && sameInput(this.origin, this.state);
  }

  // 翻一页；翻不动(到头了、候选没变)返回 false
  step(dir: Direction): boolean {
    if (!this.active) return false;
    const before = this.state;
    this.input.press(this.method.pageKeys[dir < 0 ? 0 : 1]);
    this.state = this.input.read();
    if (!this.active || sameList(before.candidates, this.state.candidates)) return false;
    this.position += dir;
    return true;
  }

  // 翻到第 page 页；没翻到返回 false
  seek(page: number): boolean {
    while (this.position !== page) {
      if (!this.step(page > this.position ? 1 : -1)) return false;
    }
    return this.active;
  }

  // 从当前位置往后读最多 count 页，遇到末页或输入法绕回已有的页时停下
  following(known: CandidateItem[][], count: number): CandidateItem[][] {
    const pages: CandidateItem[][] = [];
    while (pages.length < count && this.step(1)) {
      const list = this.state.candidates;
      if (known.some(p => sameList(p, list)) || pages.some(p => sameList(p, list))) break;
      pages.push(list);
    }
    return pages;
  }
}

export class CandidatePages {
  private readonly method: Paging;
  private anchor: InputSnapshot | null = null;                // 这一批对着的起始页状态；对不上就重读
  private readonly choices = new Map<number, Choice>();       // 候选的标识 → 它在输入法那边的位置
  private items: CandidateItem[] = [];                        // 给键盘的开头一批(对着没变时是同一个数组)
  private readonly catalog: CandidateItem[] = [];             // 读到的全部候选，续取时接在后面
  private readonly nativePages: CandidateItem[][] = [];       // 读到的各页
  private ended = false;                                      // 读到了末页
  private nextId = Date.now() * 1000;                         // 标识只增，换了一批的旧标识选不中

  constructor(method: Paging) {
    this.method = method;
  }

  clear(): void {
    this.anchor = null;
    this.choices.clear();
    this.items = [];
    this.catalog.length = 0;
    this.nativePages.length = 0;
    this.ended = false;
  }

  private matches(state: InputSnapshot): boolean {
    return !!this.anchor && !state.commit && sameInput(this.anchor, state) && sameList(this.anchor.candidates, state.candidates);
  }

  private paged(state: InputSnapshot): PagedSnapshot {
    return { ...state, candidates: this.items, next: this.ended ? null : this.items.at(-1)?.index ?? null };
  }

  // 输入法这一刻的状态：还对着手里这一批时原样给，否则从当前页起读一批
  private collect(cursor: Cursor): PagedSnapshot {
    if (this.matches(cursor.state)) return this.paged(cursor.state);
    const start = cursor.state;
    const position = cursor.position;
    let pages = [start.candidates, ...cursor.following([start.candidates], this.method.pagesPerBatch - 1)];
    const restored = cursor.seek(position) && sameList(start.candidates, cursor.state.candidates);
    if (!restored) pages = [cursor.state.candidates];
    this.clear();
    this.ended = restored && pages.length < this.method.pagesPerBatch;
    this.anchor = cursor.state.commit || (!restored && cursor.state.candidates.length) ? null : cursor.state;
    for (const items of pages) this.append(items);
    this.items = this.catalog.slice();
    return this.paged(cursor.state);
  }

  private append(items: CandidateItem[]): void {
    const page = this.nativePages.length;
    this.nativePages.push(items);
    for (const item of items) {
      const index = ++this.nextId;
      this.choices.set(index, { page, item });
      this.catalog.push({ index, text: item.text });
    }
  }

  read(input: Input): PagedSnapshot {
    return this.collect(new Cursor(input, this.method));
  }

  // 从 after 这个候选往后续取最多 limit 个，不够时接着读输入法后面的页；给过的候选标识不变。
  // 输入法那边已经不是这一批时重读，新状态交给 changed，回空的一段
  more(input: Input, after: number, changed: (state: PagedSnapshot) => void, limit = MAX_SLICE): CandidateSlice {
    const cursor = new Cursor(input, this.method);
    if (!this.matches(cursor.state)) {
      changed(this.collect(cursor));
      return NOTHING;
    }
    const offset = this.catalog.findIndex(c => c.index === after) + 1;
    if (!offset) return NOTHING;
    const missing = offset + limit - this.catalog.length;
    if (missing > 0 && !this.ended) {
      const last = this.nativePages.length - 1;
      const tail = this.nativePages[last]!;
      const pages = Math.ceil(missing / tail.length);
      const reached = cursor.seek(last) && sameList(tail, cursor.state.candidates);
      const extra = reached ? cursor.following(this.nativePages, pages) : [];
      const restored = cursor.seek(0) && this.matches(cursor.state);
      if (!reached || !restored) {
        this.clear();
        changed(this.collect(cursor));
        return NOTHING;
      }
      for (const items of extra) this.append(items);
      this.ended = extra.length < pages;
    }
    const items = this.catalog.slice(offset, offset + limit);
    const end = offset + items.length === this.catalog.length && this.ended;
    return { items, next: end ? null : items.at(-1)?.index ?? null };
  }

  // 选标识是 index 的候选：翻到它那一页，页内那一项还是它才按选词键；不是这一批的标识不选
  select(input: Input, index: number): PagedSnapshot {
    const cursor = new Cursor(input, this.method);
    const choice = this.choices.get(index);
    if (!choice || !this.matches(cursor.state)) return this.collect(cursor);
    this.clear();
    if (cursor.seek(choice.page)) {
      const item = cursor.state.candidates.find(c => c.index === choice.item.index && c.text === choice.item.text);
      const key = item ? this.method.selectKeys[item.index] : undefined;
      if (key !== undefined) {
        if (input.press(key)) return this.read(input);
        cursor.state = input.read();
      }
    }
    cursor.seek(0);
    return this.collect(cursor);
  }
}

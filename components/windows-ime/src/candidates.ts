// 输入法每次仅提供一页候选：本模块将相邻几页合并为一批交给键盘，每个候选有独立标识；键盘按标识选词时翻至对应页并按页内选词键。
// 向后读取后均翻回起始页，使输入法中按空格选中的仍为第一个候选。读取和翻页均通过输入法的翻页键完成，每次按键后核对组字和候选是否一致。

import type { CandidateItem, CandidateSlice } from '@konkon-lab/foxpanel-sdk';
import { MAX_SLICE } from '../../_shared/keyboard-engine.ts';
import type { InputMethod } from './methods.ts';
import type { InputSnapshot, TsfInput } from './tsf.ts';

type Input = Pick<TsfInput, 'press' | 'read' | 'focused'>;
type Paging = Pick<InputMethod, 'pagesPerBatch' | 'pageKeys' | 'selectKeys'>;
type Direction = -1 | 1;
// 候选在输入法中的位置：页序号(从本批起始页计)和页内序号
type Choice = { page: number; item: CandidateItem };

// 提供给键盘的输入状态：候选为合并后的一批，next 为续取位置(无后续时为 null)
export interface PagedSnapshot extends InputSnapshot {
  next: number | null;
}

const NOTHING: CandidateSlice = { items: [], next: null };

const sameList = (a: CandidateItem[], b: CandidateItem[]): boolean => a === b || (a.length === b.length
  && a.every((item, i) => item.index === b[i]?.index && item.text === b[i]?.text));
const sameInput = (a: InputSnapshot, b: InputSnapshot): boolean =>
  a.composition === b.composition && a.compositionCaret === b.compositionCaret;

// 一次操作中输入法当前所在的页(position，从起始页计)。组字变化、上屏或失焦后停止翻页，state 为输入法最后返回的状态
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

  // 翻一页；无法翻页(已到末页或候选未变化)时返回 false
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
  private anchor: InputSnapshot | null = null;                // 本批对应的起始页状态；不一致时重新读取
  private readonly choices = new Map<number, Choice>();       // 候选的标识 → 它在输入法那边的位置
  private items: CandidateItem[] = [];                        // 提供给键盘的首批候选(起始页状态未变时为同一数组)
  private readonly catalog: CandidateItem[] = [];             // 读到的全部候选，续取时接在后面
  private readonly nativePages: CandidateItem[][] = [];       // 读到的各页
  private ended = false;                                      // 读到了末页
  private nextId = Date.now() * 1000;                         // 标识单调递增，换批后旧标识无法选中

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

  // 输入法当前状态：仍属于当前批次时直接返回，否则从当前页起重新读取一批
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

  // 从 after 这个候选往后续取最多 limit 个，不足时继续读取输入法的后续页；已提供的候选标识保持不变。
  // 输入法状态已不属于本批时重新读取，新状态交给 changed，返回空片段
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

  // 选标识是 index 的候选：翻至其所在页，页内对应项仍为该候选时才按选词键；不属于本批的标识不予选择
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

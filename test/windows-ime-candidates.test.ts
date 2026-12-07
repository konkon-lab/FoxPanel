import test from 'node:test';
import assert from 'node:assert/strict';
import type { CandidateSlice } from '@konkon-lab/foxpanel-sdk';
import { candidateRange } from '../components/_shared/keyboard-engine.ts';
import { CandidatePages } from '../components/windows-ime/src/candidates.ts';
import { METHODS } from '../components/windows-ime/src/methods.ts';
import type { InputSnapshot } from '../components/windows-ime/src/tsf.ts';

// 一批四页，Page Up / Page Down 翻页，页内第 n 个候选按 49 + n 这个键
const paging = {
  pagesPerBatch: 4,
  pageKeys: [33, 34],
  selectKeys: [49, 50, 51, 52, 53],
} as const;

class Input {
  focused = true;
  page = 0;
  composition = 'ni';
  commit = '';
  pressed: number[] = [];
  words = Array.from({ length: 6 }, (_, page) => Array.from({ length: 5 }, (_, i) => `词${page * 5 + i + 1}`));
  onMove?: () => void;

  read(): InputSnapshot {
    const words = this.composition ? this.words[this.page] ?? [] : [];
    const commit = this.commit;
    this.commit = '';
    return { composition: this.composition, compositionCaret: this.composition.length, commit,
      candidates: words.map((text, index) => ({ index, text })) };
  }

  press(key: number): boolean {
    this.pressed.push(key);
    if (key === 33 || key === 34) {
      this.page = Math.min(this.words.length - 1, Math.max(0, this.page + (key === 33 ? -1 : 1)));
      this.onMove?.();
    } else {
      this.commit = this.words[this.page]?.[key - 49] ?? assert.fail('候选序号越界');
      this.composition = '';
    }
    return true;
  }
}

test('候选并成一批：再读时还是同一批、不按键，输入法停在起始页；点后面页的候选时翻到那一页按页内的选词键', () => {
  const input = new Input();
  const pages = new CandidatePages(paging);
  const first = pages.read(input);
  const batch = first.candidates;
  assert.deepEqual(batch.map(c => c.text), input.words.slice(0, 4).flat());
  assert.equal(first.next, batch.at(-1)!.index);
  assert.equal(input.page, 0);
  input.pressed = [];
  assert.equal(pages.read(input).candidates, batch);
  assert.deepEqual(input.pressed, []);
  const picked = pages.select(input, batch[17]!.index);
  assert.equal(picked.commit, '词18');
  assert.deepEqual(input.pressed, [34, 34, 34, 51]);
  assert.deepEqual([picked.candidates, picked.next], [[], null]);
  assert.equal(pages.read(input).commit, '');
});

test('候选不满一批：读到末页就是全部，后面没有可续取的', () => {
  const input = new Input();
  input.words = input.words.slice(0, 3);
  const pages = new CandidatePages(paging);
  const all = pages.read(input);
  assert.deepEqual(all.candidates.map(c => c.text), input.words.flat());
  assert.equal(all.next, null);
  assert.equal(input.page, 0);
  assert.deepEqual(pages.more(input, all.candidates.at(-1)!.index, () => assert.fail('组字未变')), { items: [], next: null });
});

test('输入法的候选重排时不选错词，换了组字或清空之后旧标识选不中', () => {
  const input = new Input();
  const pages = new CandidatePages(paging);
  const old = pages.read(input).candidates[6]!;
  input.words[1]![1] = '新词';
  const refreshed = pages.select(input, old.index);
  assert.equal(refreshed.commit, '');
  assert.equal(input.page, 0);
  assert.equal(refreshed.candidates[6]?.text, '新词');
  assert.notEqual(refreshed.candidates[6]?.index, old.index);
  input.composition = 'ning';
  assert.equal(pages.select(input, refreshed.candidates[6]!.index).commit, '');
  const item = pages.read(input).candidates[9]!;
  pages.clear();
  assert.equal(pages.select(input, item.index).commit, '');
});

test('往后读候选时输入法结束了组字：上屏的文字只交出一次', () => {
  const input = new Input();
  const pages = new CandidatePages(paging);
  input.onMove = () => { input.composition = ''; input.commit = '完成'; };
  assert.equal(pages.read(input).commit, '完成');
  assert.deepEqual(input.pressed, [34]);
  assert.equal(pages.read(input).commit, '');
});

test('续取：一段段往后取，跨过 200 个仍是原来的顺序，标识不重复；开头一批和输入法停在的页不变', () => {
  const input = new Input();
  input.words = Array.from({ length: 45 }, (_, p) => Array.from({ length: 5 }, (_, i) => String(p * 5 + i)));
  const pages = new CandidatePages(paging);
  const first = pages.read(input);
  const all = first.candidates.slice();
  let after = first.next;
  let reads = 0;
  while (after !== null) {
    const part: CandidateSlice = pages.more(input, after, () => assert.fail('组字未变'));
    reads++;
    all.push(...part.items);
    after = part.next;
  }
  assert.deepEqual(all.map(c => c.text), input.words.flat());
  assert.equal(reads, 2);
  assert.equal(new Set(all.map(c => c.index)).size, 225);
  assert.equal(input.page, 0);
  assert.deepEqual(pages.read(input).candidates, first.candidates);
  const resumed = pages.more(input, all[84]!.index, () => assert.fail());
  assert.equal(resumed.items[0]?.index, all[85]?.index);
  // 不认识的位置：空的一段
  assert.deepEqual(pages.more(input, 5, () => assert.fail()), { items: [], next: null });
  assert.equal(pages.select(input, all[175]!.index).commit, '175');
});

test('续取时输入法上屏了：这一批作废，回空的一段，上屏的文字经新状态交出一次', () => {
  const input = new Input();
  const pages = new CandidatePages(paging);
  const last = pages.read(input).candidates.at(-1)!;
  input.onMove = () => { input.composition = ''; input.commit = '完成'; };
  const commits: string[] = [];
  assert.deepEqual(pages.more(input, last.index, state => commits.push(state.commit)), { items: [], next: null });
  assert.deepEqual(commits, ['完成']);
  assert.equal(pages.read(input).commit, '');
});

test('续取：按要的个数读输入法后面的页，下一次从上一段最后一个候选后面接着', () => {
  const input = new Input();
  input.words = Array.from({ length: 80 }, (_, p) => Array.from({ length: 5 }, (_, i) => String(p * 5 + i)));
  const pages = new CandidatePages(paging);
  const last = pages.read(input).candidates.at(-1)!;
  input.pressed = [];
  const part = pages.more(input, last.index, () => assert.fail(), 66);
  assert.equal(part.items.length, 66);
  assert.equal(part.items[0]?.text, '20');
  assert.equal(part.items.at(-1)?.text, '85');
  assert.equal(input.page, 0);
  assert.equal(input.pressed.filter(key => key === 34).length, 17);
  const rest = pages.more(input, part.next ?? assert.fail('后面还有'), () => assert.fail(), 2);
  assert.deepEqual(rest.items.map(c => c.text), ['86', '87']);
});

test('续取候选的参数：个数可以不写，超过上限的按上限；位置或个数不对的不收', () => {
  assert.deepEqual(candidateRange(42), { after: 42, limit: 200 });
  assert.deepEqual(candidateRange(42, 800), { after: 42, limit: 200 });
  assert.deepEqual(candidateRange(0, 4), { after: 0, limit: 4 });
  for (const n of [0, -1, 1.5, Infinity, '12', null]) assert.equal(candidateRange(0, n), null);
  for (const after of [-1, 1.5, undefined, null, '1']) assert.equal(candidateRange(after, 1), null);
});

test('输入法表：id 不重复、合语言 id 的写法，档案是 GUID，选词键和翻页键都有', () => {
  assert.equal(new Set(METHODS.map(m => m.id)).size, METHODS.length);
  const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  for (const m of METHODS) {
    assert.match(m.id, /^[a-z0-9][a-z0-9_-]{0,31}$/);
    assert.ok(m.name && m.short && m.lang);
    assert.match(m.profile.service, guid);
    assert.match(m.profile.profile, guid);
    assert.ok(m.pagesPerBatch >= 1 && m.selectKeys.length > 0 && m.pageKeys.length === 2);
  }
});

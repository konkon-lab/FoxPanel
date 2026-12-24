import test from 'node:test';
import assert from 'node:assert/strict';
import type { CandidateSlice } from '@konkon-lab/foxpanel-sdk';
import { candidateRange, MAX_SLICE } from '../components/_shared/keyboard-engine.ts';
import { CandidatePages } from '../components/windows-ime/src/candidates.ts';
import { GENERIC, langOf, resolveMethods, VERIFIED, type SystemInput } from '../components/windows-ime/src/methods.ts';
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

test('候选并成一批：再读时还是同一批、不按键，输入法停在起始页；选择后续页的候选时翻到对应页并按页内选词键', () => {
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
  assert.deepEqual(pages.more(input, all.candidates.at(-1)!.index, () => assert.fail('组字未变'), MAX_SLICE), { items: [], next: null });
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
    const part: CandidateSlice = pages.more(input, after, () => assert.fail('组字未变'), MAX_SLICE);
    reads++;
    all.push(...part.items);
    after = part.next;
  }
  assert.deepEqual(all.map(c => c.text), input.words.flat());
  assert.equal(reads, 2);
  assert.equal(new Set(all.map(c => c.index)).size, 225);
  assert.equal(input.page, 0);
  assert.deepEqual(pages.read(input).candidates, first.candidates);
  const resumed = pages.more(input, all[84]!.index, () => assert.fail(), MAX_SLICE);
  assert.equal(resumed.items[0]?.index, all[85]?.index);
  // 不认识的位置：空的一段
  assert.deepEqual(pages.more(input, 5, () => assert.fail(), MAX_SLICE), { items: [], next: null });
  assert.equal(pages.select(input, all[175]!.index).commit, '175');
});

test('续取时输入法上屏了：这一批作废，回空的一段，上屏的文字经新状态交出一次', () => {
  const input = new Input();
  const pages = new CandidatePages(paging);
  const last = pages.read(input).candidates.at(-1)!;
  input.onMove = () => { input.composition = ''; input.commit = '完成'; };
  const commits: string[] = [];
  assert.deepEqual(pages.more(input, last.index, state => commits.push(state.commit), MAX_SLICE), { items: [], next: null });
  assert.deepEqual(commits, ['完成']);
  assert.equal(pages.read(input).commit, '');
});

test('续取：按要的个数读输入法后面的页，下一次从上一段最后一个候选之后继续读取', () => {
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

test('续取候选的参数：个数可以不写，超过上限的按上限；位置或个数无效时拒绝', () => {
  assert.deepEqual(candidateRange(42), { after: 42, limit: 200 });
  assert.deepEqual(candidateRange(42, 800), { after: 42, limit: 200 });
  assert.deepEqual(candidateRange(0, 4), { after: 0, limit: 4 });
  for (const n of [0, -1, 1.5, Infinity, '12', null]) assert.equal(candidateRange(0, n), null);
  for (const after of [-1, 1.5, undefined, null, '1']) assert.equal(candidateRange(after, 1), null);
});

// 系统里的一种输入法
const systemInput = (name: string, locale: string, language: number, service: string, profile: string): SystemInput => ({ name, locale, profile: { language, service, profile } });
const SOGOU = systemInput('搜狗拼音输入法', 'zh-CN', 0x0804, 'E7EA138E-69F8-11D7-A6EA-00065B844310', 'e7ea138f-69f8-11d7-a6ea-00065b844311');
const MS_PINYIN = systemInput('微软拼音', 'zh-CN', 0x0804, '81d4e9c9-1d3b-41bc-9e6c-4b40bf79e35e', 'fa550b04-5ad7-411f-a5ac-ca038ec515d7');
const MS_JA = systemInput('微软输入法', 'ja-JP', 0x0411, '03b5835f-f03c-411b-9ce2-aa23e1171e36', 'a76c93d9-5523-4e90-aafa-4db112f9ac76');
const MS_KO = systemInput('微软输入法', 'ko-KR', 0x0412, 'a028ae76-01b1-46c2-99c4-acd9858ae02f', 'b5fe1f02-d5f2-4445-9c03-c568f23c99a1');
const INPUT_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

test('名单：id 不重复、合语言 id 的写法，档案是 GUID；写了的键位是完整的', () => {
  assert.equal(new Set(VERIFIED.map(v => v.id)).size, VERIFIED.length);
  const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  for (const v of VERIFIED) {
    assert.match(v.id, INPUT_ID);
    assert.match(v.service, guid);
    assert.match(v.profile, guid);
    assert.ok(v.pagesPerBatch === undefined || v.pagesPerBatch >= 1);
    assert.ok(v.selectKeys === undefined || v.selectKeys.length > 0);
  }
  assert.ok(GENERIC.pagesPerBatch === 1 && GENERIC.selectKeys.length === 10 && GENERIC.pageKeys.length === 2);
});

test('系统里的输入法列给键盘：名单里的用名单的 id 和键位，名单外的用通用键位；名字用系统的，语言键上的字取名字的第一个字', () => {
  const methods = resolveMethods([SOGOU, MS_PINYIN, MS_JA], true);
  assert.deepEqual(methods.map(m => [m.verified ? m.id : 'hash', m.name, m.short, m.lang, m.verified, m.pagesPerBatch]), [
    ['sogou', '搜狗拼音输入法', '搜', 'zh-Hans', true, 4],
    ['mspinyin', '微软拼音', '微', 'zh-Hans', true, 1],
    ['hash', '微软输入法', '微', 'ja-JP', false, 1],
  ]);
  const [sogou, pinyin, japanese] = methods;
  assert.ok(sogou && pinyin && japanese);
  // 名单里没写的键位用通用的；档案原样保留(大小写不同也能匹配名单)
  assert.deepEqual([sogou.selectKeys, sogou.pageKeys, pinyin.selectKeys, japanese.selectKeys, japanese.pageKeys],
    [GENERIC.selectKeys, GENERIC.pageKeys, GENERIC.selectKeys, GENERIC.selectKeys, GENERIC.pageKeys]);
  assert.equal(sogou.profile, SOGOU.profile);
  // 名单外的语言 id：合写法，同一种输入法每次一样，不同的输入法不一样
  assert.match(japanese.id, INPUT_ID);
  assert.equal(japanese.id.length, 32);
  assert.equal(resolveMethods([MS_JA], true)[0]?.id, japanese.id);
  assert.notEqual(resolveMethods([MS_KO], true)[0]?.id, japanese.id);
});

test('系统里的输入法列给键盘：设置关掉时只留名单里的；重名的附加区域名，文字语言按区域名定；重复的、无名称的不列出', () => {
  assert.deepEqual(resolveMethods([MS_PINYIN, SOGOU, MS_JA], false).map(m => m.id), ['mspinyin', 'sogou']);
  assert.deepEqual(resolveMethods([MS_KO, MS_JA], false), []);
  assert.deepEqual(resolveMethods([MS_JA, SOGOU, MS_KO], true).map(m => [m.name, m.lang, m.short]), [
    ['微软输入法 (ja-JP)', 'ja-JP', '微'], ['搜狗拼音输入法', 'zh-Hans', '搜'], ['微软输入法 (ko-KR)', 'ko-KR', '微'],
  ]);
  assert.deepEqual(resolveMethods([SOGOU, SOGOU, { ...MS_PINYIN, name: '' }], true).map(m => m.id), ['sogou']);
  assert.deepEqual(['zh-CN', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO', 'ja-JP', 'en-US'].map(langOf), ['zh-Hans', 'zh-Hans', 'zh-Hant', 'zh-Hant', 'zh-Hant', 'ja-JP', 'en-US']);
});

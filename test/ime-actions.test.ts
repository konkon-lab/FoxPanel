import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAction } from '../components/ime/src/actions.ts';
import { NO_WORDS, parseLangsInfo } from '../components/ime/src/channels.ts';

test('操作：格式正确的原样通过，多余字段被舍弃', () => {
  const ok = [
    { kind: 'key', code: 'KeyA', shift: true },
    { kind: 'key', code: 'Enter', shift: false },
    { kind: 'text', text: '♪' },
    { kind: 'select', index: 0 },
    { kind: 'spell', index: 1 },
    { kind: 'predict', text: '好' },
    { kind: 'caret', position: 3 },
    { kind: 'range', start: 1, end: 4 },
    { kind: 'paste' }, { kind: 'copy' }, { kind: 'clear' }, { kind: 'send' }, { kind: 'dictate' }, { kind: 'clearOutputs' },
    { kind: 'output', id: 'yanuo.chatbox', on: false },
    { kind: 'lang', lang: 'yanuo.lang-ja' },
    { kind: 'lang', lang: 'yanuo.lang-ja', mode: 'hiragana' },
    { kind: 'settings', patch: { autoSend: true, modes: { a: 'b' } } },
  ];
  for (const a of ok) assert.deepEqual(parseAction(a), a);
  assert.deepEqual(parseAction({ kind: 'send', extra: 1 }), { kind: 'send' });
  // 按键的 repeat(长按连发)仅在为真时保留
  assert.deepEqual(parseAction({ kind: 'key', code: 'Backspace', shift: false, repeat: true }), { kind: 'key', code: 'Backspace', shift: false, repeat: true });
  for (const repeat of [false, 'yes', 1, null]) assert.deepEqual(parseAction({ kind: 'key', code: 'Backspace', shift: false, repeat }), { kind: 'key', code: 'Backspace', shift: false });
  assert.deepEqual(parseAction({ kind: 'text', text: 'a', code: 'KeyA' }), { kind: 'text', text: 'a' });
});

test('操作：非对象、kind 未知或字段类型错误的操作被舍弃', () => {
  const bad: unknown[] = [
    null, 'send', [], {}, { kind: 'nope' }, { kind: 3 },
    { kind: 'key', code: 'KeyA' }, { kind: 'key', code: 'F1', shift: false }, { kind: 'key', code: 'constructor', shift: false }, { kind: 'key', code: 'KeyA', shift: 1 },
    { kind: 'text' }, { kind: 'text', text: { a: 1 } }, { kind: 'predict' }, { kind: 'predict', text: 0 },
    { kind: 'select', index: -1 }, { kind: 'select', index: 1.5 }, { kind: 'select', index: '1' },
    { kind: 'spell' }, { kind: 'spell', index: -1 }, { kind: 'spell', index: '0' },
    { kind: 'caret' }, { kind: 'caret', position: Number.NaN }, { kind: 'range', start: 0 }, { kind: 'range', start: 0, end: Infinity },
    { kind: 'output', id: 'a' }, { kind: 'output', id: 1, on: true },
    { kind: 'lang' }, { kind: 'lang', lang: 'a', mode: 2 },
    { kind: 'settings' }, { kind: 'settings', patch: 'x' }, { kind: 'settings', patch: [] },
  ];
  for (const a of bad) assert.equal(parseAction(a), null, JSON.stringify(a));
});

test('操作：settings 的补丁仅保留格式正确的项', () => {
  assert.deepEqual(parseAction({ kind: 'settings', patch: { autoSend: 'yes', pinMessage: true, lang: 3, modes: { a: 'b', c: 1 }, nope: 1 } }), {
    kind: 'settings', patch: { pinMessage: true, modes: { a: 'b' } },
  });
});

test('主窗口部分：语言信息格式错误时舍弃', () => {
  const sogou = { words: 12, importing: false, error: null };
  const info = { langs: [{ id: 'yanuo.lang-zh', pinyin: true, modes: [{ id: 'simplified', label: { 'zh-Hans': '简体' } }, { id: 't', label: '繁' }] }], modes: { 'yanuo.lang-zh': 't' }, sogou, words: NO_WORDS };
  assert.deepEqual(parseLangsInfo(info), info);
  assert.deepEqual(parseLangsInfo({ ...info, sogou: { words: 0, importing: true, error: 'x' } })?.sogou, { words: 0, importing: true, error: 'x' });
  assert.deepEqual(parseLangsInfo({ ...info, extra: 1 }), info);
  const bad: unknown[] = [
    null, 'x', {}, { ...info, langs: 'x' }, { ...info, langs: [{ id: 'a' }] }, { ...info, langs: [{ id: 'a', pinyin: false, modes: [{ id: 'm' }] }] },
    { ...info, langs: [{ id: 'a', pinyin: false, modes: [{ id: 'm', label: { en: 1 } }] }] }, { ...info, modes: { a: 1 } }, { ...info, modes: null },
    ...[null, { ...sogou, words: '12' }, { ...sogou, importing: 1 }, { words: 12, importing: false }, { ...sogou, error: 1 }].map(v => ({ ...info, sogou: v })),
    ...[undefined, null, { ...NO_WORDS, busy: 1 }, { ...NO_WORDS, items: [{ text: '你' }] }, { ...NO_WORDS, error: 'x' }].map(v => ({ ...info, words: v })),
  ];
  for (const v of bad) assert.equal(parseLangsInfo(v), null, JSON.stringify(v));
});

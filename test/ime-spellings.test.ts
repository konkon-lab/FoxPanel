import test from 'node:test';
import assert from 'node:assert/strict';
import { NO_SPELLINGS, parseSpellings } from '../components/ime/src/spellings.ts';

// rime 方案写进会话属性 spellings 的内容(components/ime/src/spellings.ts)

test('可选读法：第一行是输入和已固定部分的字数，其后每行一个读法和选用后的输入，带 * 的是输入串正在使用的', () => {
  const property = "mggam\t0\n*ni\tNI'gam\nmi\tMI'gam";
  assert.deepEqual(parseSpellings(property, 'mggam'), {
    options: [{ text: 'ni', input: "NI'gam" }, { text: 'mi', input: "MI'gam" }], current: 0, fixed: 0,
  });
  assert.deepEqual(parseSpellings("MI'gam\t2\nhan\tMI'HAN'\n*hao\tMI'HAO'", "MI'gam"), {
    options: [{ text: 'han', input: "MI'HAN'" }, { text: 'hao', input: "MI'HAO'" }], current: 1, fixed: 2,
  });
  // 只有第一行：没有可选的读法，已固定的字数仍给出
  assert.deepEqual(parseSpellings("MI'\t2", "MI'"), { options: [], current: null, fixed: 2 });
});

test('可选读法：属性为空、对应的不是当前输入、不在输入中、第一行格式不符时没有读法；格式不符的行忽略，最多 64 个', () => {
  for (const [property, input] of [['', 'mg'], ['mg\t0\nni\tNI\'', 'mga'], ['\t0\nni\tNI\'', ''], ['mg', 'mg'], ['mg\tx\nni\tNI\'', 'mg'], ['mg\t-1', 'mg']] as const) {
    assert.deepEqual(parseSpellings(property, input), NO_SPELLINGS, property);
  }
  const lines = ['mg\t0', 'ni', '\tNI', '*\tNI', `${'n'.repeat(17)}\tNI`, 'mi\tMI\''];
  assert.deepEqual(parseSpellings(lines.join('\n'), 'mg'), { options: [{ text: 'mi', input: "MI'" }], current: null, fixed: 0 });
  const many = ['mg\t0', ...Array.from({ length: 70 }, (_, i) => `a${i}\tA${i}`)].join('\n');
  assert.equal(parseSpellings(many, 'mg').options.length, 64);
});

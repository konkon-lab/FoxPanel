// 本地的合成服务(components/tts-local)：模型表、送去合成的文字、WAV。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { RATE } from '../components/tts-local/src/engine.ts';
import { CODEC, DESIGNER, packsOf, SOURCES, SPEAKERS } from '../components/tts-local/src/models.ts';
import { SIZES } from '../components/tts-local/src/state.ts';
import { clean, framesFor, languageOf, languageSetting, pieces, readable } from '../components/tts-local/src/text.ts';
import { audible, fromWav, level, toWav } from '../components/tts-local/src/wav.ts';

test('模型表：每个文件写着字节数和 sha256，文件名互不相同；两组模型都带编解码器；下载源按提交取', () => {
  const all = [CODEC, DESIGNER, ...Object.values(SPEAKERS)];
  assert.equal(new Set(all.map(f => f.name)).size, all.length);
  for (const f of all) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.name);
    assert.ok(Number.isInteger(f.bytes) && f.bytes > 0, f.name);
    assert.equal(path.basename(f.name), f.name);
    assert.deepEqual(f.urls, SOURCES.map(s => `${s}/${f.name}`), f.name);
  }
  assert.deepEqual(packsOf('1.7b').speak, [SPEAKERS['1.7b'], CODEC]);
  assert.deepEqual(packsOf('0.6b').speak, [SPEAKERS['0.6b'], CODEC]);
  for (const size of SIZES) assert.deepEqual(packsOf(size).design, [DESIGNER, CODEC]);
  for (const s of SOURCES) assert.match(s, /^https:\/\/[\w.-]+\/(models\/)?[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}$/);
  assert.equal(new URL(SOURCES[0] ?? '').host, 'modelscope.cn');
});

test('送去合成的文字：去掉表情和引擎的控制记号，中文里五位以上、后面没有单位的整数逐位读', () => {
  assert.equal(clean('好耶😆一起玩<|im_end|>', 'zh'), '好耶 一起玩');
  assert.equal(clean('  1️⃣ 👨‍👩‍👧 🇯🇵 ok  ', 'en'), '1 ok');
  assert.equal(clean('房间号是10086', 'zh'), '房间号是一零零八六');
  assert.equal(clean('一共12345元，1234 个，3.14159', 'zh'), '一共12345元，1234 个，3.14159');
  assert.equal(clean('room 10086', 'en'), 'room 10086');
  assert.deepEqual(['嗯', 'a', '1', '？！', '😆', ' ', '…'].map(readable), [true, true, true, false, false, false, false]);
});

test('语言：有假名是日语，有谚文是韩语，有汉字是汉语，有西里尔字母是俄语，其余按英语；设置里不认识的值算自动', () => {
  assert.deepEqual(['好的', '今日は', 'ありがとう', '안녕', 'Привет', 'hello', 'OK没问题', '123'].map(languageOf), ['zh', 'ja', 'ja', 'ko', 'ru', 'en', 'zh', 'en']);
  assert.deepEqual(['fr', 'auto', 'french', undefined, 3].map(languageSetting), ['fr', null, null, null, null]);
});

test('分段：不太长的不分；太长的在句末断开，还太长的在逗号断开，无标点时按字数分段；每段最多 80 字，且不丢失文字', () => {
  assert.deepEqual(pieces('今天天气真好。我们出去玩吧！'), ['今天天气真好。我们出去玩吧！']);
  const sentence = '这一句话不长也不短正好二十个字左右吧。';
  const many = pieces(sentence.repeat(9));
  assert.ok(many.length > 1);
  assert.equal(many.join(''), sentence.repeat(9));
  for (const p of many) assert.ok([...p].length <= 80 && p.endsWith('。'), p);
  const commas = '前半句话说到这里停一下，'.repeat(12);
  for (const p of pieces(commas)) assert.ok([...p].length <= 80 && p.endsWith('，'), p);
  const bare = '字'.repeat(200);
  assert.deepEqual(pieces(bare).map(p => [...p].length), [80, 80, 40]);
  // 拼音文字的句子并在一起时中间留空格
  const english = pieces('I will be right back in a minute. '.repeat(6).trim());
  assert.equal(english.join(' '), 'I will be right back in a minute. '.repeat(6).trim());
});

test('一段最多出多少帧：短文本至少 40 帧，随字数增加，最多 600 帧', () => {
  assert.deepEqual([framesFor('嗯'), framesFor('字'.repeat(20)), framesFor('字'.repeat(80)), framesFor('字'.repeat(500))], [40, 125, 425, 600]);
});

test('WAV：写入的数据可读回，超出范围的值限定在范围边界；别的格式不读；有没有声音看响度', () => {
  const back = fromWav(toWav(Float32Array.of(0, 0.5, -1, 2)));
  assert.deepEqual([...back].map(v => Math.round(v * 1000) / 1000), [0, 0.5, -1, 1]);
  const wav = toWav(new Float32Array(RATE));
  assert.equal(wav.length, 44 + RATE * 2);
  assert.throws(() => fromWav(wav.slice(0, 20)), /not a 24000 Hz mono 16-bit WAV/);
  const stereo = wav.slice();
  new DataView(stereo.buffer).setUint16(22, 2, true);
  assert.throws(() => fromWav(stereo), /not a 24000 Hz mono 16-bit WAV/);
  assert.deepEqual([new Float32Array(0), new Float32Array(100), Float32Array.from({ length: 100 }, (_, i) => Math.sin(i) / 10)].map(audible), [false, false, true]);
});

test('参考音频的响度：调到一样响，停顿不算在内；放大后的峰值不超过 0.95；没声音的不动', () => {
  const tone = (n: number, amp: number): number[] => Array.from({ length: n }, (_, i) => amp * Math.sin(i / 3));
  const loudness = (s: Float32Array): number => Math.sqrt(s.reduce((sum, v) => sum + v * v, 0) / s.length);
  const near = (a: number, b: number): void => { assert.ok(Math.abs(a - b) < 0.002, `${a} ${b}`); };
  near(loudness(level(Float32Array.from(tone(RATE, 0.02)))), 0.1);
  near(loudness(level(Float32Array.from(tone(RATE, 0.9)))), 0.1);
  // 一半是停顿：出声的那一半调到 0.1
  near(loudness(level(Float32Array.from([...tone(RATE, 0.02), ...tone(RATE, 0)])).subarray(0, RATE)), 0.1);
  // 中间有一下很响：放大到峰值 0.95 为止
  const spiky = Float32Array.from(tone(RATE, 0.06));
  spiky[RATE / 2] = 0.5;
  near(level(spiky).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0.95);
  assert.deepEqual(level(new Float32Array(100)), new Float32Array(100));
});

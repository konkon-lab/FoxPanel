// 本地的识别服务(components/asr-local)：模型表、最近音频的保留、一次识别的流程。引擎用假的，不加载原生库。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Engine } from '../components/asr-local/src/engine.ts';
import { samplesOf, startFlow } from '../components/asr-local/src/flow.ts';
import { History } from '../components/asr-local/src/history.ts';
import { allFiles, filesOf, LARGE, LARGE_TOKENIZER, missingFiles, STREAMING, threadsOf, tierOf, VAD, vendorPath, WHOLE } from '../components/asr-local/src/models.ts';

// 假音频的一帧：第一个采样是字的编号(0 = 静音)
const frame = (code: number): Float32Array => Float32Array.of(code);
const WORDS = ['', '你', '好', '吗', '在'];
const SILENT_FRAMES = 2;   // 假引擎中连续静音达到此帧数视为一句结束

// 假引擎：流式识别把每帧的字接起来；断句将相邻的非静音帧合并为一句，其后静音时长足够时才切分；整句识别给每个字加上尖括号、句末加句号。
// unheard 是断句不当成人声的那几个字的编号
function fakeEngine(accurate: boolean, transcribe?: (samples: Float32Array) => string, unheard: readonly number[] = []) {
  const calls: string[] = [];
  let text = '';
  let quiet = 0;
  let pending: number[] = [];
  let ready: Float32Array[] = [];
  let lull = 0;
  const cut = (): void => {
    if (pending.length) ready.push(Float32Array.from(pending));
    pending = [];
    lull = 0;
  };
  const engine: Engine = {
    streamer: {
      accept(samples) {
        const code = samples[0] ?? 0;
        text += WORDS[code] ?? '';
        quiet = code ? 0 : quiet + 1;
      },
      text: () => text,
      endpoint: () => text !== '' && quiet >= SILENT_FRAMES,
      finish: () => { calls.push('finish'); },
      reset() {
        calls.push('reset');
        text = '';
        quiet = 0;
      },
    },
    whole: accurate ? {
      segmenter: {
        accept(samples) {
          const code = samples[0] ?? 0;
          if (code && !unheard.includes(code)) {
            pending.push(code);
            lull = 0;
          } else if (pending.length && ++lull >= SILENT_FRAMES) cut();
        },
        take: () => ready.splice(0),
        speaking: () => pending.length > 0,
        flush: cut,
        reset() {
          pending = [];
          ready = [];
          lull = 0;
        },
      },
      transcriber: { transcribe: transcribe ?? (samples => `${[...samples].map(c => `<${WORDS[c] ?? ''}>`).join('')}。`) },
    } : null,
  };
  return { engine, calls };
}

// 跑一次识别：codes 是各帧的字的编号，返回发出的结果
function run(accurate: boolean, codes: number[], finish: 'end' | 'cancel' | 'none' = 'end', transcribe?: (samples: Float32Array) => string, unheard: readonly number[] = []): [string, boolean][] {
  const out: [string, boolean][] = [];
  const flow = startFlow(fakeEngine(accurate, transcribe, unheard).engine, (text, final) => { out.push([text, final]); });
  for (const c of codes) flow.audio(frame(c));
  if (finish === 'end') flow.end();
  if (finish === 'cancel') flow.cancel();
  return out;
}

test('模型表：即时档只要流式模型，高精度档再加整句模型和断句模型，最高精度档加的是大的整句模型和断句模型；路径互不相同，sha256 和字节数都写着', () => {
  assert.deepEqual(filesOf('instant'), Object.values(STREAMING));
  assert.deepEqual(filesOf('accurate'), [...Object.values(STREAMING), ...Object.values(WHOLE), ...Object.values(VAD)]);
  assert.deepEqual(filesOf('best'), [...Object.values(STREAMING), ...Object.values(LARGE), ...Object.values(VAD)]);
  const all = allFiles();
  assert.equal(all.length, Object.keys(STREAMING).length + Object.keys(WHOLE).length + Object.keys(LARGE).length + Object.keys(VAD).length);
  assert.equal(new Set(all.map(f => f.path)).size, all.length);
  // 分词器的三个文件都在交给原生库的那个文件夹里
  for (const f of [LARGE.merges, LARGE.tokenizer, LARGE.vocab]) assert.equal(path.posix.dirname(f.path), LARGE_TOKENIZER);
  for (const f of all) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.path);
    assert.match(f.revision, /^[0-9a-f]{40}$/, f.path);
    assert.ok(Number.isInteger(f.bytes) && f.bytes > 0, f.path);
    assert.ok(!f.path.includes('..') && !path.isAbsolute(f.path), f.path);
  }
});

test('缺失的模型文件：不存在或字节数不符的均视为缺失', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-asr-local-'));
  assert.deepEqual(missingFiles(dir, 'instant'), filesOf('instant'));
  const tokens = STREAMING.tokens;
  fs.mkdirSync(path.dirname(vendorPath(dir, tokens)), { recursive: true });
  fs.writeFileSync(vendorPath(dir, tokens), Buffer.alloc(tokens.bytes - 1));
  assert.ok(missingFiles(dir, 'instant').includes(tokens));
  fs.writeFileSync(vendorPath(dir, tokens), Buffer.alloc(tokens.bytes));
  assert.deepEqual(missingFiles(dir, 'instant'), filesOf('instant').filter(f => f !== tokens));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('设置的收窄：档位不认识的按即时，线程数不是 1–4 的整数时按 2', () => {
  assert.deepEqual([tierOf('accurate'), tierOf('best'), tierOf('instant'), tierOf('x'), tierOf(undefined)], ['accurate', 'best', 'instant', 'instant', 'instant']);
  assert.deepEqual([1, 4, 0, 5, 2.5, '3', undefined].map(threadsOf), [1, 4, 2, 2, 2, 2, 2]);
});

test('PCM 转浮点采样：16 位小端，末尾不足一个采样的字节舍弃；仅读取视图自身覆盖的区段', () => {
  const bytes = Uint8Array.of(9, 9, 0x00, 0x40, 0x00, 0x80, 0xff, 0x7f, 7);
  assert.deepEqual([...samplesOf(bytes.subarray(2))], [0.5, -1, 32767 / 32768]);
  assert.equal(samplesOf(new Uint8Array(0)).length, 0);
});

test('最近的音频：按自开始起的位置取一段；仅保留最近的数据，整段均在保留范围内时才能取得，否则为 null；重置后重新计数', () => {
  const h = new History(5);
  h.push(Float32Array.of(1, 2, 3));
  assert.deepEqual([...(h.slice(1, 3) ?? [])], [2, 3]);
  assert.deepEqual([...(h.slice(0, 2) ?? [])], [1, 2]);
  assert.equal(h.slice(-4, 2), null);
  assert.equal(h.slice(1, 4), null);
  assert.equal(h.slice(2, 2), null);
  h.push(Float32Array.of(4, 5, 6, 7));
  // 留着的是第 2 个到第 6 个
  assert.deepEqual([...(h.slice(2, 7) ?? [])], [3, 4, 5, 6, 7]);
  assert.deepEqual([...(h.slice(4, 6) ?? [])], [5, 6]);
  assert.equal(h.slice(1, 7), null);
  assert.equal(h.slice(0, 2), null);
  // 比容量长的一段只留末尾
  h.push(Float32Array.of(10, 11, 12, 13, 14, 15, 16));
  assert.deepEqual([...(h.slice(9, 14) ?? [])], [12, 13, 14, 15, 16]);
  h.reset();
  assert.equal(h.slice(0, 1), null);
  h.push(Float32Array.of(8));
  assert.deepEqual([...(h.slice(0, 1) ?? [])], [8]);
});

test('即时档：文字变化时才发出半句，静音足够时发出整句并开始下一句；结束时将剩余内容作为整句', () => {
  assert.deepEqual(run(false, [1, 2, 0, 0, 3]), [['你', false], ['你好', false], ['你好', true], ['吗', false], ['吗', true]]);
  // 静音不发结果；什么都没说时说完也不发
  assert.deepEqual(run(false, [0, 0, 0]), []);
  // 没说完的一句只有半句
  assert.deepEqual(run(false, [4], 'none'), [['在', false]]);
  // 取消之后不发
  assert.deepEqual(run(false, [4], 'cancel'), [['在', false]]);
});

test('高精度档：半句来自流式识别，断句切出一句后整句识别的结果作为整句；流式识别自己不断句', () => {
  assert.deepEqual(run(true, [1, 2, 0, 0, 3]), [
    ['你', false], ['你好', false], ['<你><好>。', true],
    ['吗', false], ['<吗>。', true],
  ]);
  // 断句处于一句人声中时，流式识别检测到足够静音也不发出整句，等待断句切分
  const out: [string, boolean][] = [];
  const { engine } = fakeEngine(true);
  if (engine.whole) Object.assign(engine.whole.segmenter, { accept: () => undefined, speaking: () => true });
  const flow = startFlow(engine, (text, final) => { out.push([text, final]); });
  for (const c of [1, 0, 0, 0]) flow.audio(frame(c));
  assert.deepEqual(out, [['你', false]]);
});

test('高精度档：流式识别有文字而断句未判定为人声的片段，静音足够时以流式识别的文字作为整句，其后的句子正常处理', () => {
  assert.deepEqual(run(true, [2, 0, 0, 3, 0, 0], 'none', undefined, [2]), [
    ['好', false], ['好', true],
    ['吗', false], ['<吗>。', true],
  ]);
  // 静音不足时继续说话：该片段与后续内容合并为流式识别的一句，断句仅切分出后一句，整句中不含该片段
  assert.deepEqual(run(true, [2, 0, 3, 0, 0], 'none', undefined, [2]), [
    ['好', false], ['好吗', false], ['<吗>。', true],
  ]);
});

test('高精度档：整句识别出的是空的时用流式识别到的文字；说完时断句没切出句子而流式识别有文字，也用它', () => {
  assert.deepEqual(run(true, [1, 2, 0, 0], 'none', () => '  '), [['你', false], ['你好', false], ['你好', true]]);
  // 断句认为没有人声(假的断句只在 flush 时切；这里让它一句都切不出来)
  const out: [string, boolean][] = [];
  const { engine } = fakeEngine(true);
  if (engine.whole) engine.whole.segmenter.flush = () => undefined;
  const flow = startFlow(engine, (text, final) => { out.push([text, final]); });
  flow.audio(frame(4));
  flow.end();
  assert.deepEqual(out, [['在', false], ['在', true]]);
});

test('每次识别开始时重置引擎：流式识别和断句均重置；结束时由流式识别完成剩余解码', () => {
  const { engine, calls } = fakeEngine(false);
  const flow = startFlow(engine, () => undefined);
  assert.deepEqual(calls, ['reset']);
  flow.audio(frame(1));
  flow.end();
  assert.deepEqual(calls, ['reset', 'finish', 'reset']);
});

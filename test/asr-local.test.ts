// 本地的识别服务(components/asr-local)：模型表、一次识别的流程、工作线程中的消息接收端、调用端、主进程部分。
// 引擎和工作线程都用假的，不加载原生库。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPreinstalled } from '../src/main/components/settings.ts';
import { HOST_LIBS } from '../src/shared/libs.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { NOT_LISTENING, type Hearing } from '../components/_shared/recognition.ts';
import { connect, type Link } from '../components/asr-local/src/client.ts';
import type { Engine } from '../components/asr-local/src/engine.ts';
import { samplesOf, startFlow } from '../components/asr-local/src/flow.ts';
import { History } from '../components/asr-local/src/history.ts';
import { localRecognizer } from '../components/asr-local/src/main.ts';
import { allFiles, filesOf, LARGE, LARGE_TOKENIZER, missingFiles, STREAMING, threadsOf, tierOf, TIERS, VAD, vendorPath, WHOLE } from '../components/asr-local/src/models.ts';
import type { FromWorker, Setup, ToWorker } from '../components/asr-local/src/protocol.ts';
import { runsOf } from '../components/asr-local/src/runs.ts';
import { APP_DIR, mountRecognizer } from './recognizer-helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'components', 'asr-local');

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

test('清单：提供 recognizer、自己一个进程、只有主进程入口、装上时关着；设置是档位和线程数；在预装列表里；原生库是程序的依赖(锁定版本)、由宿主交给组件', () => {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8')));
  assert.ok(r.ok);
  const m = r.manifest;
  assert.deepEqual([m.id, m.provides, m.process, m.enabled, m.main, m.window], ['yanuo.asr-local', ['recognizer'], 'own', false, 'main.js', undefined]);
  assert.deepEqual(m.settings.map(d => d.key), ['tier', 'threads']);
  // 清单中可选的档位与代码支持的档位一致
  const tier = m.settings.find(d => d.key === 'tier');
  assert.deepEqual(tier?.type === 'select' ? tier.options.map(o => o.value) : null, [...TIERS]);
  assert.ok(readPreinstalled(path.join(ROOT, 'components')).ids.includes(m.id));
  // 预装组件装进组件项目时不装依赖：包自己不写 dependencies
  const pkg = JSON.parse(fs.readFileSync(path.join(DIR, 'package.json'), 'utf8')) as { dependencies?: unknown };
  assert.equal(pkg.dependencies, undefined);
  const root = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; scripts: Record<string, string> };
  assert.match(root.dependencies['sherpa-onnx-node'] ?? '', /^\d+\.\d+\.\d+$/);
  assert.equal(root.scripts['vendor:asr'], 'node scripts/vendor-asr.ts');
  assert.ok((HOST_LIBS as readonly string[]).includes('sherpa-onnx-node'));
  // 清单里线程数的范围和收窄一样
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8')) as { config: { dict: { threads: { meta: { default: number; min: number; max: number } } } } };
  const { default: normal, min, max } = raw.config.dict.threads.meta;
  assert.deepEqual([threadsOf(min), threadsOf(max), threadsOf(undefined), threadsOf(min - 1), threadsOf(max + 1)], [min, max, normal, normal, normal]);
});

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

test('工作线程接收消息：结果附带本次识别的编号；结束、取消处理完成后返回 done；编号非当前识别的消息予以忽略；新的开始视为取消前一次', () => {
  const posted: FromWorker[] = [];
  let closed = 0;
  const handle = runsOf(fakeEngine(false).engine, m => { posted.push(m); }, () => { closed++; });
  const pcm = (code: number): Uint8Array => new Uint8Array(Int16Array.of(code).buffer);
  // 假引擎把采样值当编号：1/32768 不是整数，此处仅检查消息流转，用静音以外的值即可
  handle({ kind: 'audio', run: 1, pcm: pcm(1) });
  assert.deepEqual(posted, []);
  handle({ kind: 'begin', run: 1 });
  handle({ kind: 'audio', run: 2, pcm: pcm(1) });
  handle({ kind: 'end', run: 2 });
  assert.deepEqual(posted, []);
  handle({ kind: 'end', run: 1 });
  assert.deepEqual(posted, [{ kind: 'done', run: 1 }]);
  handle({ kind: 'end', run: 1 });
  assert.equal(posted.length, 1);
  handle({ kind: 'begin', run: 2 });
  handle({ kind: 'begin', run: 3 });
  assert.deepEqual(posted.slice(1), [{ kind: 'done', run: 2 }]);
  handle({ kind: 'cancel', run: 3 });
  assert.deepEqual(posted.slice(2), [{ kind: 'done', run: 3 }]);
  handle({ kind: 'close' });
  assert.deepEqual([closed, posted.length], [1, 3]);
});

// 假的连接：发给线程的消息记在 sent 里，reply 像线程那样回消息，down 像线程出错
function fakeLink() {
  let onMessage: (m: FromWorker) => void = () => undefined;
  let onDown: (error: string | null) => void = () => undefined;
  const l = {
    sent: [] as ToWorker[],
    closed: 0,
    reply: (m: FromWorker): void => onMessage(m),
    down: (error: string | null): void => onDown(error),
    link: {
      post: m => { l.sent.push(m); },
      onMessage: fn => { onMessage = fn; },
      onDown: fn => { onDown = fn; },
      close: async () => { l.closed++; },
    } satisfies Link,
  };
  return l;
}

// 记下交回来的结果和失败的 hearing
function fakeHearing() {
  const h = { texts: [] as [string, boolean][], failed: 0 };
  const hearing: Hearing = { text: (text, final) => { h.texts.push([text, final]); }, failed: () => { h.failed++; } };
  return { h, hearing };
}

test('调用端：停止时请求线程关闭并等待其退出，模型仍在加载时同样不终止线程；线程已不可用或超过时限时终止', async () => {
  const l = fakeLink();
  const port = connect(l.link, () => undefined);
  let done = false;
  const ending = port.stop().then(() => { done = true; });
  assert.equal(port.stop(), port.stop());
  await new Promise(resolve => { setImmediate(resolve); });
  assert.deepEqual([l.sent, l.closed, done], [[{ kind: 'close' }], 0, false]);
  // 加载完成后线程处理关闭请求并退出
  l.reply({ kind: 'ready', ms: 3000 });
  l.down(null);
  await ending;
  assert.deepEqual([l.closed, done], [0, true]);

  const broken = fakeLink();
  const dead = connect(broken.link, () => undefined);
  broken.reply({ kind: 'broken', error: 'no file' });
  await dead.stop();
  assert.deepEqual([broken.sent, broken.closed], [[], 1]);

  const stuck = fakeLink();
  const logs: string[] = [];
  await connect(stuck.link, (text, level = 'info') => { logs.push(`${level} ${text}`); }, 20).stop();
  assert.equal(stuck.closed, 1);
  assert.deepEqual(logs, ['warn the recognition thread did not exit in 20 ms, terminating it']);
});

test('调用端：每次识别分配一个编号，音频、结束、取消附带该编号发往线程；线程返回的结果交付对应的识别，结束后到达的结果同样交付', () => {
  const l = fakeLink();
  const logs: string[] = [];
  const port = connect(l.link, (text, level = 'info') => { logs.push(`${level} ${text}`); });
  l.reply({ kind: 'ready', ms: 1200 });
  assert.deepEqual(logs, ['info models loaded in 1200 ms']);
  const a = fakeHearing();
  const first = port.listen(a.hearing);
  const pcm = new Uint8Array(4);
  first.audio(pcm);
  first.end();
  const b = fakeHearing();
  const second = port.listen(b.hearing);
  assert.deepEqual(l.sent, [{ kind: 'begin', run: 1 }, { kind: 'audio', run: 1, pcm }, { kind: 'end', run: 1 }, { kind: 'begin', run: 2 }]);
  // 第一次的结果在第二次开始之后才到
  l.reply({ kind: 'text', run: 1, text: '你好。', final: true });
  l.reply({ kind: 'done', run: 1 });
  l.reply({ kind: 'text', run: 1, text: '多的', final: true });
  l.reply({ kind: 'text', run: 2, text: '在', final: false });
  assert.deepEqual(a.h.texts, [['你好。', true]]);
  assert.deepEqual(b.h.texts, [['在', false]]);
  // 取消后到达的结果不再交付
  second.cancel();
  l.reply({ kind: 'text', run: 2, text: '在吗', final: true });
  assert.deepEqual(b.h.texts, [['在', false]]);
  assert.deepEqual(l.sent.at(-1), { kind: 'cancel', run: 2 });
});

test('调用端：模型无法加载或线程出错时，尚未输出完结果的各次识别以失败返回并记录一条错误，此后开始的识别同样以失败返回且不再发送消息；主动关闭不视为出错', () => {
  for (const breakIt of [(l: ReturnType<typeof fakeLink>) => l.reply({ kind: 'broken', error: 'no file' }), (l: ReturnType<typeof fakeLink>) => l.down('boom')]) {
    const l = fakeLink();
    const logs: string[] = [];
    const port = connect(l.link, (text, level = 'info') => { logs.push(`${level} ${text}`); });
    const a = fakeHearing();
    const first = port.listen(a.hearing);
    first.end();
    const b = fakeHearing();
    const second = port.listen(b.hearing);
    breakIt(l);
    assert.deepEqual([a.h.failed, b.h.failed], [1, 1]);
    assert.equal(logs.length, 1);
    assert.match(logs[0] ?? '', /^error (cannot load models: no file|recognition thread stopped: boom)$/);
    // 线程随后退出：不重复报告
    l.down(null);
    assert.equal(logs.length, 1);
    const sent = l.sent.length;
    second.audio(new Uint8Array(2));
    second.end();
    const c = fakeHearing();
    assert.equal(port.listen(c.hearing), NOT_LISTENING);
    assert.equal(c.h.failed, 1);
    assert.equal(l.sent.length, sent);
  }
  const l = fakeLink();
  const logs: string[] = [];
  const port = connect(l.link, text => { logs.push(text); });
  const a = fakeHearing();
  port.listen(a.hearing);
  void port.stop();
  l.down(null);
  assert.deepEqual([logs, a.h.failed], [[], 0]);
});

test('主进程部分：模型齐全时启动工作线程(模型文件夹是程序目录的 vendor/asr，原生库的地址、档位、线程数一并交给线程)，识别结果按约定发布；卸载时关闭线程', () => {
  const l = fakeLink();
  const setups: Setup[] = [];
  const asked: [string, string][] = [];
  const m = mountRecognizer(localRecognizer({
    missing: (dir, tier) => { asked.push([dir, tier]); return []; },
    open: setup => { setups.push(setup); return l.link; },
    runtime: () => 'file:///app/sherpa.js',
  }), { tier: 'accurate', threads: 3 });
  const dir = path.join(APP_DIR, 'vendor', 'asr');
  assert.deepEqual(asked, [[dir, 'accurate']]);
  assert.deepEqual(setups, [{ runtime: 'file:///app/sherpa.js', dir, tier: 'accurate', threads: 3 }]);
  assert.equal(m.states.at(-1)?.audio, true);
  m.begin(7);
  m.audio(7);
  m.end(7);
  assert.deepEqual(l.sent.map(s => s.kind), ['begin', 'audio', 'end']);
  l.reply({ kind: 'text', run: 1, text: '你好', final: false });
  l.reply({ kind: 'text', run: 1, text: '你好。', final: true });
  assert.deepEqual(m.results(), [[1, 7, '你好', false], [2, 7, '你好。', true]]);
  m.dispose();
  assert.deepEqual(l.sent.at(-1), { kind: 'close' });
  l.down(null);
});

test('主进程部分：该档位的模型文件不全时不启动工作线程并记录一条错误；每次识别均返回失败', () => {
  const m = mountRecognizer(localRecognizer({
    missing: (_dir, tier) => filesOf(tier).slice(0, 2),
    open: () => assert.fail('模型不全时不起工作线程'),
    runtime: () => assert.fail('模型不全时不找原生库'),
  }));
  assert.deepEqual(m.logs, ['error missing 2 model file(s) in vendor/asr, run npm run vendor:asr']);
  m.begin(3);
  assert.equal(m.failed(), 3);
  assert.deepEqual(m.results(), []);
  m.dispose();
});


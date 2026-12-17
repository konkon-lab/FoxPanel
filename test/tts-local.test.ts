// 本地的合成服务(components/tts-local)：清单、模型表、送去合成的文字、WAV、音色和候选的存取、设计音色、合成的调度。
// 引擎、显卡、下载都用假的，不加载原生库、不联网。主进程部分的接线在 tts-local-main.test.ts。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readPreinstalled } from '../src/main/components/settings.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { Design } from '../components/tts-local/src/design.ts';
import { RATE, type Line, type Model, type Timbre } from '../components/tts-local/src/engine.ts';
import type { Memory } from '../components/tts-local/src/gpu.ts';
import { CODEC, DESIGNER, packsOf, SOURCES, SPEAKERS } from '../components/tts-local/src/models.ts';
import { LowMemory, Stage, type StageDeps } from '../components/tts-local/src/stage.ts';
import { SIZES } from '../components/tts-local/src/state.ts';
import { clean, framesFor, languageOf, LANGUAGES, languageSetting, pieces, readable } from '../components/tts-local/src/text.ts';
import { nameOf, Voices } from '../components/tts-local/src/voices.ts';
import { audible, fromWav, level, loudness, TARGET, toWav } from '../components/tts-local/src/wav.ts';
import { sayUntilStopped, tempDir } from './tts-local-helpers.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIR = path.join(ROOT, 'components', 'tts-local');
const GB = 1024 ** 3;

test('清单：提供 synthesizer、独立进程、安装后默认停用，有媒体页和主窗口部分；设置里能选的值和代码认的一样；在预装列表里', () => {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(DIR, 'component.json'), 'utf8')));
  if (!r.ok) assert.fail(r.errors.join('；'));
  const m = r.manifest;
  assert.deepEqual([m.id, m.provides, m.process, m.enabled, m.main, m.media, m.window], ['yanuo.tts-local', ['synthesizer'], 'own', false, 'main.js', 'media.js', 'window.js']);
  assert.deepEqual(m.settings.map(d => d.key), ['size', 'language', 'idle', 'folder']);
  const options = (key: string): string[] => {
    const d = m.settings.find(x => x.key === key);
    return d?.type === 'select' ? d.options.map(o => o.value) : [];
  };
  assert.deepEqual(options('size'), [...SIZES]);
  assert.deepEqual(options('language'), ['auto', ...LANGUAGES]);
  assert.ok(readPreinstalled(path.join(ROOT, 'components')).ids.includes(m.id));
  const pkg = JSON.parse(fs.readFileSync(path.join(DIR, 'package.json'), 'utf8')) as { dependencies?: unknown };
  assert.equal(pkg.dependencies, undefined);
});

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

test('参考音频的响度：BS.1770 的积分响度，997 Hz 满幅正弦约为 -3.01 LUFS，K 加权使高频比低频响', () => {
  const sine = (hz: number, amp: number, seconds = 2): Float32Array => Float32Array.from({ length: RATE * seconds }, (_, i) => amp * Math.sin(2 * Math.PI * hz * i / RATE));
  const near = (a: number | null, b: number, within: number): void => { assert.ok(a !== null && Math.abs(a - b) < within, `${a} ${b}`); };
  near(loudness(sine(997, 1)), -3.01, 0.1);
  near(loudness(sine(997, 0.1)), -23.01, 0.1);
  assert.ok((loudness(sine(4000, 0.1)) ?? 0) > (loudness(sine(100, 0.1)) ?? 0) + 3);
  // 太短、没有声音时测不出
  assert.equal(loudness(new Float32Array(RATE / 4)), null);
  assert.equal(loudness(new Float32Array(RATE)), null);
});

test('参考音频的响度：调到一样响，停顿不算在内；放大后的峰值不超过 0.95；测不出的不动', () => {
  const tone = (n: number, amp: number): number[] => Array.from({ length: n }, (_, i) => amp * Math.sin(i / 3));
  const near = (a: number | null, b: number, within = 0.01): void => { assert.ok(a !== null && Math.abs(a - b) < within, `${a} ${b}`); };
  near(loudness(level(Float32Array.from(tone(RATE, 0.02)))), TARGET);
  near(loudness(level(Float32Array.from(tone(RATE, 0.9)))), TARGET);
  // 一半是停顿：出声的那一半调到目标响度(交界处的块只计入一部分)
  const paused = level(Float32Array.from([...tone(2 * RATE, 0.02), ...tone(2 * RATE, 0)]));
  near(loudness(paused.subarray(0, 2 * RATE)), TARGET, 0.5);
  // 中间有一下很响：放大到峰值 0.95 为止
  const spiky = Float32Array.from(tone(RATE, 0.02));
  spiky[RATE / 2] = 0.5;
  near(level(spiky).reduce((m, v) => Math.max(m, Math.abs(v)), 0), 0.95, 0.002);
  assert.deepEqual(level(new Float32Array(100)), new Float32Array(100));
});

// 在临时文件夹中放置一个预置音色
function presetIn(dir: string, id: string, name: unknown = { 'zh-Hans': '预置', en: 'Preset' }): void {
  fs.mkdirSync(path.join(dir, id), { recursive: true });
  fs.writeFileSync(path.join(dir, id, 'voice.json'), JSON.stringify({ name, description: '描述', text: '你好。' }));
  fs.writeFileSync(path.join(dir, id, 'sample.wav'), toWav(Float32Array.of(0.1, 0.2)));
}

test('音色：预置音色在前，自定义音色在后；可保存、改名、删除；预置音色不可修改、删除；文件损坏或不完整的不列出', t => {
  const dir = tempDir(t);
  const presets = path.join(dir, 'presets');
  presetIn(presets, 'a');
  presetIn(presets, 'broken', 3);
  fs.mkdirSync(path.join(presets, 'empty'));
  const voices = new Voices(presets, path.join(dir, 'data'));
  assert.deepEqual(voices.list(), [{ id: 'a', name: { 'zh-Hans': '预置', en: 'Preset' }, description: '描述', preset: true }]);
  const id = voices.add({ name: '小狐', description: '清亮的女声', text: '大家好。', samples: Float32Array.of(0.5, -0.5) });
  assert.deepEqual(voices.list().at(-1), { id, name: '小狐', description: '清亮的女声', preset: false });
  assert.equal(voices.sample(id).text, '大家好。');
  assert.deepEqual([...fromWav(voices.sample(id).wav)].map(v => Math.round(v * 10) / 10), [0.5, -0.5]);
  voices.rename(id, '大狐');
  voices.rename('a', '改不了');
  voices.rename('../presets/a', '改不了');
  assert.deepEqual(voices.list().map(v => v.name), [{ 'zh-Hans': '预置', en: 'Preset' }, '大狐']);
  voices.keepTimbre(voices.sample(id), '0.6b', { speaker: Float32Array.of(1), codes: Int32Array.of(1), frames: 1, codebooks: 1, text: '大家好。' });
  // 文件损坏的音色无法改名，但可以删除
  const broken = voices.add({ name: '坏的', description: '', text: '一', samples: Float32Array.of(0.5) });
  fs.writeFileSync(path.join(dir, 'data', 'voices', broken, 'voice.json'), '{"name":3}');
  voices.rename(broken, '改不了');
  assert.equal(fs.readFileSync(path.join(dir, 'data', 'voices', broken, 'voice.json'), 'utf8'), '{"name":3}');
  voices.remove(broken);
  voices.remove('a');
  voices.remove('..');
  voices.remove(id);
  assert.deepEqual(voices.list().map(v => v.id), ['a']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data', 'timbres')), []);
  assert.throws(() => voices.sample(id), /no voice/);
  assert.throws(() => voices.sample('../a'), /no voice/);
});

test('音色的名字：去除首尾空白，最长 40 字，空名称无效', () => {
  assert.deepEqual([nameOf(' 小狐 '), nameOf('  '), nameOf(3), [...nameOf('字'.repeat(50)) ?? ''].length], ['小狐', null, null, 40]);
});

test('从参考音频取出的数据：按音频内容和模型大小各存一份，读得回来；文件损坏或编码个数与帧数不一致时视为不存在', t => {
  const dir = tempDir(t);
  const voices = new Voices(path.join(dir, 'none'), dir);
  const one = { wav: toWav(Float32Array.of(0.1)), text: '一' };
  const two = { wav: toWav(Float32Array.of(0.2)), text: '二' };
  const timbre: Timbre = { speaker: Float32Array.of(0.25, -1), codes: Int32Array.of(7, 2047, 0, 1, 2, 3), frames: 3, codebooks: 2, text: '一' };
  assert.equal(voices.timbre(one, '1.7b'), null);
  voices.keepTimbre(one, '1.7b', timbre);
  assert.deepEqual(voices.timbre(one, '1.7b'), timbre);
  assert.equal(voices.timbre(one, '0.6b'), null);
  assert.equal(voices.timbre(two, '1.7b'), null);
  const [file] = fs.readdirSync(path.join(dir, 'timbres')).map(f => path.join(dir, 'timbres', f));
  assert.ok(file);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  for (const bad of [{ frames: 4 }, { frames: 0 }, { frames: 1.5 }, { codebooks: 3 }, { codebooks: undefined }, { speaker: '' }, { codes: 'AAAA' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...stored, ...bad }));
    assert.equal(voices.timbre(one, '1.7b'), null, JSON.stringify(bad));
  }
  fs.writeFileSync(file, '{"frames":3}');
  assert.equal(voices.timbre(one, '1.7b'), null);
});

test('候选音色：保存的候选可读回，再次保存时覆盖旧候选；不存在或文件损坏时为空', t => {
  const dir = tempDir(t);
  const voices = new Voices(path.join(dir, 'none'), dir);
  assert.equal(voices.takes(), null);
  voices.keepTakes({ description: '清亮的女声', text: '大家好。', samples: [Float32Array.of(0.5, -0.5), Float32Array.of(0.25)] });
  const back = voices.takes();
  // 存成 16 位的 WAV，读回来差在最后一位以内
  assert.deepEqual([back?.description, back?.text, back?.samples.map(s => [...s].map(v => Math.round(v * 1000) / 1000))], ['清亮的女声', '大家好。', [[0.5, -0.5], [0.25]]]);
  voices.keepTakes({ description: '低沉', text: '你好。', samples: [Float32Array.of(0.5)] });
  assert.deepEqual([voices.takes()?.description, voices.takes()?.samples.length], ['低沉', 1]);
  fs.rmSync(path.join(dir, 'takes', '0.wav'));
  assert.equal(voices.takes(), null);
  voices.keepTakes({ description: '低沉', text: '你好。', samples: [] });
  assert.equal(fs.existsSync(path.join(dir, 'takes')), false);
});

test('设计音色：清掉旧候选、存候选时磁盘出错，设计照样结束，候选还能保存，之后能再设计', async t => {
  const dir = tempDir(t);
  const voices = new Voices(path.join(dir, 'none'), dir);
  let broken: 'drop' | 'keep' | null = 'keep';
  const drop = voices.dropTakes.bind(voices);
  const keep = voices.keepTakes.bind(voices);
  voices.dropTakes = () => (broken === 'drop' ? assert.fail('EBUSY') : drop());
  voices.keepTakes = takes => (broken === 'keep' ? assert.fail('ENOSPC') : keep(takes));
  const failures: string[] = [];
  let changes = 0;
  let gate = Promise.resolve();   // 生成候选时等待该 promise
  const design = new Design({
    voices,
    make: async (_description, _text, each) => {
      each(Float32Array.of(0.5));
      await gate;
    },
    failed: what => { failures.push(what); },
    changed: () => { changes++; },
  });
  await design.start('男声', '你好。');
  assert.deepEqual([design.designing, design.count, design.error, failures], [false, 1, null, ['cannot keep the candidates']]);
  // 候选在内存里，存得成音色
  assert.equal(typeof design.keep(0, '甲'), 'string');
  assert.deepEqual([design.count, voices.list().map(v => v.name)], [0, ['甲']]);
  assert.equal(design.keep(0, '乙'), null);
  broken = 'drop';
  await design.start('女声', '你好。');
  assert.deepEqual([design.designing, design.count, design.error?.message], [false, 0, 'EBUSY']);
  broken = null;
  await design.start('女声', '你好。');
  assert.deepEqual([design.designing, design.count, design.error, voices.takes()?.description], [false, 1, null, '女声']);
  assert.ok(changes >= 6);
  // 设计进行中的重复请求被忽略，已生成的候选须待本批生成完成后才能保存为音色
  let open = (): void => undefined;
  gate = new Promise(resolve => { open = resolve; });
  const running = design.start('一', '你好。');
  await design.start('二', '你好。');
  assert.deepEqual([design.designing, design.count, design.keep(0, '丙')], [true, 1, null]);
  open();
  await running;
  assert.deepEqual([voices.takes()?.description, design.count], ['一', 1]);
});

const SOUND = Float32Array.from({ length: 2400 }, (_, i) => Math.sin(i / 5) / 4);
const LINE = { text: '你好', language: 'zh', voice: '描述', frames: 40, seed: 1 } as const;
const tick = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 调度连接模拟引擎和显卡。events 依次记录加载、释放、合成和是否降低优先级；say、timbre 为合成一句、提取音色时的行为(未提供 say 时直接输出音频)
function stageWith(over: Partial<StageDeps> & { memory?: () => Memory | null; say?: (line: Line) => Promise<Float32Array>; timbre?: () => Promise<Timbre> } = {}) {
  const events: string[] = [];
  const logs: string[] = [];
  const { memory, say, timbre, ...deps } = over;
  const stage = new Stage({
    load: async talker => {
      events.push(`load ${talker}`);
      const model: Model = {
        say: line => {
          events.push(`say ${line.text}`);
          return say ? say(line) : Promise.resolve(SOUND);
        },
        timbre: timbre ?? (() => assert.fail('这里不取音色')),
        close: async () => { events.push(`close ${talker}`); },
      };
      return model;
    },
    gpu: { yield: on => { events.push(on ? 'yield' : 'push'); return true; }, memory: memory ?? (() => ({ total: 16 * GB, used: 4 * GB })) },
    plan: pack => ({ talker: pack, codec: 'codec', memory: 3 * GB }),
    warm: async (_pack, speaker) => { await speaker.say({ ...LINE, text: '热身' }); },
    log: text => { logs.push(text.replace(/in [\d.]+s$/, 'in Ns')); },
    changed: () => undefined,
    idleMs: () => 0,
    ...deps,
  });
  return { stage, events, logs };
}

test('调度：按需加载所需模型组并释放另一组；加载和预热期间不降低显卡优先级，之后降低；同一组不重复加载', async () => {
  const s = stageWith();
  await s.stage.run('speak', speaker => speaker.say(LINE));
  assert.deepEqual(s.events, ['push', 'load speak', 'say 热身', 'yield', 'say 你好']);
  assert.deepEqual(s.stage.state, { pack: 'speak', loading: false, error: null, failed: null });
  await s.stage.run('speak', speaker => speaker.say(LINE));
  await s.stage.run('design', speaker => speaker.say(LINE));
  assert.deepEqual(s.events.slice(5), ['say 你好', 'close speak', 'push', 'load design', 'say 热身', 'yield', 'say 你好']);
  assert.deepEqual(s.logs, ['speak model ready in Ns', 'design model ready in Ns']);
  await s.stage.release();
  assert.deepEqual([s.events.at(-1), s.stage.state.pack], ['close design', null]);
  await s.stage.close();
});

test('调度：任务依次执行，单个任务失败不影响后续任务', async () => {
  const s = stageWith();
  const order: number[] = [];
  const jobs = [1, 2, 3].map(n => s.stage.run('speak', async () => {
    order.push(n);
    await tick();
    order.push(-n);
    if (n === 2) throw new Error('坏了');
    return n;
  }));
  const results = await Promise.allSettled(jobs);
  assert.deepEqual(order, [1, -1, 2, -2, 3, -3]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  await s.stage.close();
});

test('调度：显存不够、文件不全时不加载，原因留在状态里；读不到显存时照常加载；预热失败时释放模型', async () => {
  let used = 13 * GB;
  const s = stageWith({ memory: () => ({ total: 16 * GB, used }) });
  await assert.rejects(s.stage.run('speak', async () => undefined), LowMemory);
  assert.deepEqual(s.events, ['yield']);
  const { error } = s.stage.state;
  assert.ok(error instanceof LowMemory && error.free === 3 * GB && error.need === 3.5 * GB);
  used = 4 * GB;
  await s.stage.run('speak', async () => undefined);
  assert.equal(s.stage.state.error, null);
  await s.stage.close();

  const blind = stageWith({ memory: () => null });
  await blind.stage.run('speak', async () => undefined);
  await blind.stage.close();

  const missing = stageWith({ plan: () => { throw new Error('没下载'); } });
  await assert.rejects(missing.stage.run('speak', async () => undefined), /没下载/);
  assert.deepEqual([missing.stage.state.error?.message, missing.stage.state.failed], ['没下载', 'speak']);

  const silent = stageWith({ warm: () => Promise.reject(new Error('没声音')) });
  await assert.rejects(silent.stage.run('speak', async () => undefined), /没声音/);
  assert.deepEqual(silent.events, ['push', 'load speak', 'close speak', 'yield']);
  assert.equal(silent.stage.state.pack, null);
});

test('调度：合成时 1 秒内无新音频则恢复显卡优先级，合成结束后再次降低；持续输出时保持不变', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  let finish = (): void => undefined;
  let sounded = (): void => undefined;
  const s = stageWith({
    say: line => new Promise(resolve => {
      sounded = () => { line.onAudio(); };
      finish = () => resolve(SOUND);
      if (line.text === '热身') resolve(SOUND);
    }),
  });
  const speaking = s.stage.run('speak', speaker => speaker.say(LINE));
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(s.events, ['push', 'load speak', 'say 热身', 'yield', 'say 你好']);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(900);
    sounded();
  }
  assert.equal(s.events.length, 5);
  t.mock.timers.tick(1000);
  assert.deepEqual(s.events.slice(5), ['push']);
  t.mock.timers.tick(5000);
  finish();
  await speaking;
  assert.deepEqual(s.events.slice(5), ['push', 'yield']);
  await s.stage.close();
});

test('调度：提取音色 1 秒内未完成时恢复显卡优先级，完成后再次降低', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const timbre: Timbre = { speaker: Float32Array.of(1), codes: Int32Array.of(1), frames: 1, codebooks: 1, text: '一' };
  let finish = (): void => undefined;
  const s = stageWith({ timbre: () => new Promise(resolve => { finish = () => resolve(timbre); }) });
  const taking = s.stage.run('speak', speaker => speaker.timbre(SOUND, '一'));
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(s.events, ['push', 'load speak', 'say 热身', 'yield']);
  t.mock.timers.tick(1000);
  assert.deepEqual(s.events.slice(4), ['push']);
  finish();
  assert.equal(await taking, timbre);
  assert.deepEqual(s.events.slice(4), ['push', 'yield']);
  await s.stage.close();
});

test('调度：闲置达到时限时释放模型，时限由模型组决定，有新任务时重新加载；显存即将耗尽时也释放；有任务时均不释放', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  let used = 4 * GB;
  const s = stageWith({ idleMs: pack => (pack === 'speak' ? 60_000 : 20_000), memory: () => ({ total: 16 * GB, used }) });
  await s.stage.run('speak', async () => {
    t.mock.timers.tick(120_000);
    await tick();
  });
  assert.equal(s.stage.state.pack, 'speak');
  t.mock.timers.tick(50_000);
  await tick();
  assert.equal(s.stage.state.pack, 'speak');
  t.mock.timers.tick(10_000);
  await tick();
  assert.deepEqual([s.stage.state.pack, s.events.at(-1)], [null, 'close speak']);
  await s.stage.run('design', async () => undefined);
  t.mock.timers.tick(20_000);
  await tick();
  assert.equal(s.stage.state.pack, null);
  await s.stage.run('speak', async () => undefined);
  used = 15.9 * GB;
  t.mock.timers.tick(10_000);
  await tick();
  assert.equal(s.stage.state.pack, null);
  assert.deepEqual(s.logs.filter(l => l.includes('unloaded')), ['speak model unloaded: idle', 'design model unloaded: idle', 'speak model unloaded: GPU memory is running out']);
  await s.stage.close();
});

// 合成时持续输出直至 onAudio 要求停止；预热语句直接输出音频。spoken 为正在合成的语句
function untilStopped() {
  const spoken: Line[] = [];
  const say = (l: Line): Promise<Float32Array> => {
    if (l.text === '热身') return Promise.resolve(SOUND);
    spoken.push(l);
    return sayUntilStopped(l);
  };
  return { say, spoken };
}

test('调度：停用时正在进行的合成中止、排队任务取消，模型释放完毕后 close 才返回；之后的任务均被拒绝', async () => {
  const engine = untilStopped();
  const s = stageWith({ say: engine.say });
  const speaking = s.stage.run('speak', speaker => speaker.say(LINE));
  const queued = s.stage.run('speak', speaker => speaker.say(LINE));
  while (!engine.spoken.length) await tick();
  const closing = s.stage.close();
  await assert.rejects(speaking, /closing/);
  await assert.rejects(queued, /closing/);
  assert.notEqual(s.events.at(-1), 'close speak');
  await closing;
  assert.deepEqual([s.events.at(-1), engine.spoken.length], ['close speak', 1]);
  await assert.rejects(s.stage.run('speak', async () => undefined), /closing/);
});

test('调度：任务超时立即失败，正在进行的合成中止、排队任务轮到时跳过，后续任务正常执行；释放模型组与其后续操作在同一任务中执行', async () => {
  const engine = untilStopped();
  const s = stageWith({ say: engine.say });
  const late = new AbortController();
  const speaking = s.stage.run('speak', async speaker => {
    await speaker.say(LINE);
    return speaker.say(LINE);
  }, late.signal);
  const expired = new AbortController();
  const queued = s.stage.run('design', speaker => speaker.say(LINE), expired.signal);
  while (!engine.spoken.length) await tick();
  expired.abort(new Error('too late'));
  await assert.rejects(queued, /too late/);
  late.abort(new Error('timed out'));
  await assert.rejects(speaking, /timed out/);
  const order: string[] = [];
  const emptied = s.stage.vacate('speak', async () => { order.push(`${s.events.at(-1)}`); });
  const other = s.stage.vacate('design', async () => { order.push(`${s.events.at(-1)}`); });
  await Promise.all([emptied, other]);
  // 两个超时任务：进行中的仅合成一句即中止，排队任务的模型组未加载
  assert.deepEqual([engine.spoken.length, s.events.includes('load design'), order], [1, false, ['close speak', 'close speak']]);
  assert.equal(await s.stage.run('speak', async () => 'next'), 'next');
  await s.stage.close();
});

test('预置音色：均有五种语言的名称和描述，参考音频为 4–12 秒、有声、响度一致，并记录示例文本', t => {
  const presets = new Voices(path.join(DIR, 'voices'), tempDir(t));
  const voices = presets.list();
  assert.ok(voices.length >= 4);
  assert.equal(voices.length, fs.readdirSync(path.join(DIR, 'voices')).length);
  for (const v of voices) {
    for (const text of [v.name, v.description]) assert.deepEqual(Object.keys(text).sort(), ['en', 'ja', 'ko', 'zh-Hans', 'zh-Hant'], v.id);
    const sample = presets.sample(v.id);
    const samples = fromWav(sample.wav);
    assert.ok(samples.length > 4 * RATE && samples.length < 12 * RATE, `${v.id} ${samples.length / RATE} 秒`);
    assert.ok(audible(samples) && sample.text.length > 10, v.id);
    // 已经调好响度的再调一次不变
    const at = samples.findIndex(s => Math.abs(s) > 0.1);
    assert.ok(Math.abs((level(samples)[at] ?? 0) / (samples[at] ?? 1) - 1) < 0.01, v.id);
  }
  assert.equal(new Set(voices.map(v => JSON.stringify(v.name))).size, voices.length);
});

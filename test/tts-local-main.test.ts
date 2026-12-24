// 本地的合成服务的主进程部分：登记、合成、提前加载、模型文件、音色的设计和选用、停用。引擎、显卡、下载都用假的；音色使用组件自带的预置音色。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Caller, MainContext, Serving, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import { AUDIO, DESIGN, KEEP, MODELS, PLAY, PLAYED, VOICE } from '../components/tts-local/src/channels.ts';
import { RATE, type Line, type Timbre } from '../components/tts-local/src/engine.ts';
import { localSynthesizer, readSettings } from '../components/tts-local/src/main.ts';
import { packsOf } from '../components/tts-local/src/models.ts';
import { readState, samePlaying, type LocalState, type Pack } from '../components/tts-local/src/state.ts';
import { fromWav } from '../components/tts-local/src/wav.ts';
import { Owned } from '../src/component-host/owned.ts';
import { ServedTable } from '../src/component-host/served.ts';
import type { AppInfo } from '../src/shared/public/main.ts';
import { configOf } from './component-config.ts';
import { placeholder, sayUntilStopped, tempDir } from './tts-local-helpers.ts';

const PRESETS = path.join(import.meta.dirname, '..', 'components', 'tts-local', 'voices');
const APP_DIR = path.join(os.tmpdir(), 'foxpanel-test-app');
const GB = 1024 ** 3;
const TTS: Caller = { component: 'yanuo.tts', where: 'process' };
const NAME = { 'zh-Hans': '组件名', en: 'Component' };   // 应用信息里本组件的名字
const SOUND = Float32Array.from({ length: RATE / 10 }, (_, i) => Math.sin(i / 5) / 10);
const SILENCE = new Float32Array(RATE / 10);
const timbreOf = (text: string): Timbre => ({ speaker: Float32Array.of(1, 2), codes: Int32Array.of(3, 4), frames: 2, codebooks: 1, text });

// 等待 ready 为真；超过两秒则失败
async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 2000) assert.fail(`没等到 ${ready.toString()}`);
    await new Promise(resolve => setTimeout(resolve, 1));
  }
}
const pause = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

interface Options {
  dir?: string;                          // 数据文件夹；不给时新建一个临时的
  config?: Record<string, unknown>;      // 组件的设置里与清单的默认值不同的项
  stored?: string;                       // 组件数据里存着的选用的音色
  have?: readonly Pack[];                // 已下载完整的模型组，默认全部完整
  active?: boolean;                      // 登记一开始就生效
  used?: boolean;                        // 有开着的组件用合成服务，默认有
  vram?: number;                         // 显卡用掉了多少显存(GB)，默认 4，一共 16
  say?: (line: Line) => Float32Array | Promise<Float32Array>;
  deadline?: () => AbortSignal;          // 一句合成的时限；不给时永不到
}

const NEVER = new AbortController().signal;

// 组件的主进程部分运行在模拟上下文上，等待其读取组件数据；记录已加载的模型、合成的语句、提取的音色、总线消息和日志
async function mount(t: TestContext, o: Options = {}) {
  const dir = o.dir ?? tempDir(t);
  const models = path.join(dir, 'tts-local', 'models');
  fs.mkdirSync(models, { recursive: true });
  const config = configOf('components/tts-local', o.config);
  for (const pack of o.have ?? ['speak', 'design'] as const) {
    for (const f of packsOf(config['size'] === '0.6b' ? '0.6b' : '1.7b')[pack]) placeholder(models, f.name, f.bytes);
  }
  const disposers: (() => unknown)[] = [];
  const handlers = new Map<string, (data?: unknown) => void>();
  const stored = new Map<string, unknown>(o.stored === undefined ? [] : [['voice', o.stored]]);
  const user = (on: boolean) => ({ id: 'yanuo.tts', active: on, manifest: { requires: { synthesizer: { optional: true } } } });
  const own = { id: 'yanuo.tts-local', name: NAME, active: true, manifest: { requires: {} } };
  const info = { locale: 'zh-Hans', components: [user(o.used !== false), own] };
  // 组件进程里的登记表：生效没有、被用着没有由它按应用信息算
  const served = new ServedTable(() => info as unknown as AppInfo, (_id, _what, fn) => { fn(); });
  let following = false;   // 组件订阅了被用着没有的变化(读完组件数据之后)
  let synthesize: (caller: Caller, text: unknown) => unknown = () => assert.fail('没登记');
  const m = {
    dir, models, stored, info,
    loads: [] as string[],
    closes: [] as string[],
    lines: [] as Line[],
    timbres: [] as string[],
    sent: [] as [string, unknown][],
    states: [] as unknown[],             // 经 ctx.state 发布的状态
    logs: [] as string[],
    status: undefined as { led: string; label: unknown; value?: string } | null | undefined,
    asked: 0,                            // 请求过几次下载
    synth: async (text: unknown): Promise<SynthesizedAudio> => await (synthesize(TTS, text) as Promise<SynthesizedAudio>),
    tell: (channel: string, data?: unknown): void => { (handlers.get(channel) ?? assert.fail(`没人听 ${channel}`))(data); },
    activate(on: boolean): void {
      served.setActive('synthesizer', 'yanuo.tts-local', on);
    },
    use(on: boolean): void {
      info.components = [user(on), own];
      served.infoChanged();
    },
    // 最近发布的状态；经宿主复制和界面侧收窄后内容不变
    state(): LocalState {
      const last = m.states.at(-1);
      const read = readState(structuredClone(last)) ?? assert.fail('没发过状态');
      assert.deepEqual(read, last);
      return read;
    },
    said: (): Line[] => m.lines.filter(l => l.seed !== 1),   // 热身之外说过的话
    audio: (): unknown[] => m.sent.flatMap(([c, d]) => (c === AUDIO ? [d] : [])),
    // 像宿主那样卸载：等清理做完
    dispose: async (): Promise<void> => { await Promise.all(disposers.splice(0).map(d => d())); },
  };
  const ctx = {
    id: 'yanuo.tts-local',
    config,
    dataDir: dir,
    appDir: APP_DIR,
    log: (text: string, level = 'info') => { m.logs.push(level === 'info' ? text.replace(/in [\d.]+s$/, 'in Ns') : `${level} ${text}`); },
    bus: {
      send: (channel: string, data?: unknown) => { m.sent.push([channel, data]); },
      on: (channel: string, fn: (data?: unknown) => void) => { handlers.set(channel, fn); return () => undefined; },
    },
    state: { set: (data: unknown) => { m.states.push(data); } },
    storage: {
      get: async (key: string) => stored.get(key) ?? null,
      set: async (key: string, value: unknown) => { stored.set(key, value); },
      delete: async (key: string) => { stored.delete(key); },
    },
    status: { set: (item: typeof m.status) => { m.status = item; } },
    app: { info, watch: () => () => undefined },
    relay: {
      serve: (name: string, impl: { synthesize: typeof synthesize }): Serving<unknown> => {
        assert.equal(name, 'synthesizer');
        synthesize = impl.synthesize.bind(impl);
        const serving = served.serve(name, 'yanuo.tts-local', impl, new Owned(), { open: () => undefined, publish: () => undefined, close: () => undefined });
        return {
          get active() { return serving.active; },
          get used() { return serving.used; },
          watch: fn => serving.watch(fn),
          watchUsed(fn) {
            following = true;
            return serving.watchUsed(fn);
          },
          publish: state => { serving.publish(state); },
          close: () => { serving.close(); },
        };
      },
    },
    effect: (make: () => () => unknown) => { disposers.push(make()); },
  };
  t.after(m.dispose);
  localSynthesizer({
    engine: dll => {
      assert.equal(dll, path.join(APP_DIR, 'vendor', 'tts', 'qwen.dll'));
      return async (talker, codec) => {
        assert.deepEqual([path.dirname(talker), path.dirname(codec)], [models, models]);
        const name = /base|voicedesign/.exec(talker)?.[0] ?? assert.fail(talker);
        m.loads.push(name);
        return {
          say: async line => {
            m.lines.push(line);
            return await (o.say?.(line) ?? SOUND);
          },
          timbre: async (_samples, text) => {
            m.timbres.push(text);
            return timbreOf(text);
          },
          close: async () => { m.closes.push(name); },
        };
      };
    },
    gpu: () => ({ yield: () => undefined, memory: () => ({ total: 16 * GB, used: (o.vram ?? 4) * GB }) }),
    fetch: async () => {
      m.asked++;
      return new Response(null, { status: 503 });
    },
    space: async () => 100 * GB,
    presets: PRESETS,
    deadline: o.deadline ?? (() => NEVER),
  }).apply(ctx as unknown as MainContext);
  if (o.active === true) m.activate(true);
  await until(() => following);
  return m;
}

test('合成：照着选用的音色说，语言按文字判断，交回 WAV；音色数据仅从参考音频提取一次，并缓存供后续使用', async t => {
  const m = await mount(t);
  const res = await m.synth(' 你好😆 ');
  assert.equal(res.mime, 'audio/wav');
  assert.equal(fromWav(res.audio).length, SOUND.length);
  await m.synth('ありがとう');
  assert.deepEqual(m.loads, ['base']);
  assert.deepEqual(m.said().map(l => [l.text, l.language]), [['你好', 'zh'], ['ありがとう', 'ja']]);
  const [text] = m.timbres;
  assert.ok(text && m.timbres.length === 1);
  assert.deepEqual(m.said()[0]?.voice, timbreOf(text));
  await m.dispose();
  const again = await mount(t, { dir: m.dir });
  await again.synth('你好');
  assert.deepEqual(again.timbres, []);
  assert.deepEqual(again.said()[0]?.voice, timbreOf(text));
});

test('合成：长文本分段合成后拼接；设置中指定语言时统一使用该语言；无声时更换种子重试一次，仍无声则失败', async t => {
  let quiet = 0;
  const m = await mount(t, { config: { language: 'de' }, say: line => (line.seed !== 1 && quiet-- > 0 ? SILENCE : SOUND) });
  const res = await m.synth('Das ist ein ganz normaler Satz mit einigen Wörtern. '.repeat(4));
  const pieces = m.said().length;
  assert.ok(pieces > 1);
  assert.equal(fromWav(res.audio).length, SOUND.length * pieces);
  assert.deepEqual([...new Set(m.said().map(l => l.language))], ['de']);
  quiet = 1;
  await m.synth('Hallo');
  assert.equal(m.said().length, pieces + 2);
  assert.notEqual(m.said().at(-1)?.seed, m.said().at(-2)?.seed);
  quiet = 2;
  await assert.rejects(m.synth('Hallo'), /no sound was produced/);
});

test('合成：太长的、没有能读的、模型没下载时失败，不加载模型；显存不够时失败，原因在状态里', async t => {
  const m = await mount(t, { have: [] });
  await assert.rejects(m.synth('字'.repeat(501)), /at most 500/);
  await assert.rejects(m.synth('😆…'), /nothing to read/);
  await assert.rejects(m.synth('你好'), /speak models not downloaded/);
  assert.deepEqual([m.loads, m.state().engineFault], [[], null]);
  const full = await mount(t, { vram: 14 });
  await assert.rejects(full.synth('你好'), /not enough GPU memory/);
  assert.deepEqual(full.state().engineFault, { pack: 'speak', fault: { kind: 'memory', free: 2 * GB, need: 2.9 * GB + GB / 2 } });
  assert.deepEqual(full.loads, []);
});

test('合成：单句超时返回失败，正在进行的合成中止，后续语句正常处理', async t => {
  // 每一句各有一个时限，由测试到点
  const limits: AbortController[] = [];
  let stuck = true;
  const m = await mount(t, {
    say: line => (line.seed !== 1 && stuck ? sayUntilStopped(line) : SOUND),
    deadline: () => {
      const limit = new AbortController();
      limits.push(limit);
      return limit.signal;
    },
  });
  const late = m.synth('你好');
  await until(() => m.said().length === 1);
  limits[0]?.abort(new Error('too slow'));
  await assert.rejects(late, /too slow/);
  stuck = false;
  assert.equal((await m.synth('再见')).mime, 'audio/wav');
  assert.deepEqual([m.loads, m.said().map(l => l.text), limits.length], [['base'], ['你好', '再见'], 2]);
});

test('提前加载：选中了它、并且有开着的组件用合成服务时才加载；由无使用方变为有使用方时加载，变为无使用方时释放；没下载时不加载', async t => {
  const m = await mount(t, { used: false });
  m.activate(true);
  await pause();
  assert.deepEqual([m.loads, m.status], [[], null]);
  m.use(true);
  await until(() => m.status?.led === 'ok');
  assert.deepEqual([m.loads, m.state().loading], [['base'], false]);
  assert.ok(m.states.some(s => (s as LocalState).loading),'加载的时候状态里写着正在加载');
  // 仍在使用时，其他变化不产生影响
  m.use(true);
  m.activate(true);
  await pause();
  assert.deepEqual([m.loads, m.lines.length], [['base'], 1]);
  m.activate(false);
  assert.equal(m.status, null);
  await until(() => m.closes.length === 1);
  m.activate(true);
  await until(() => m.loads.length === 2);
  const bare = await mount(t, { active: true, have: ['design'] });
  await pause();
  assert.deepEqual([bare.loads, bare.logs], [[], []]);
});

test('模型文件：下载的进度和失败的原因在状态里，状态栏显示组件的名字和百分比；删除前释放已加载的模型组，其他模型组不受影响', async t => {
  const m = await mount(t, { have: ['design'] });
  assert.deepEqual(m.state().library.packs.map(p => [p.pack, p.ready]), [['speak', false], ['design', true]]);
  m.tell(MODELS, { action: 'download', pack: 'speak' });
  await until(() => m.state().library.downloading === 'speak');
  assert.match(m.status?.value ?? '', /^\d+%$/);
  assert.deepEqual(m.status?.label, NAME);
  await until(() => m.state().library.downloading === null);
  assert.equal(m.state().library.downloadFault?.kind, 'other');
  const { asked } = m;
  assert.ok(asked > 0);
  for (const bad of [null, { action: 'download' }, { action: 'download', pack: 'x' }, { action: 'x', pack: 'speak' }]) m.tell(MODELS, bad);
  await pause();
  assert.equal(m.asked, asked);

  const full = await mount(t);
  await full.synth('你好');
  full.tell(MODELS, { action: 'remove', pack: 'design' });
  await until(() => full.state().library.packs[1]?.ready === false);
  assert.deepEqual(full.closes, []);
  full.tell(MODELS, { action: 'remove', pack: 'speak' });
  await until(() => full.state().library.packs[0]?.ready === false);
  assert.deepEqual([full.closes, fs.readdirSync(full.models)], [['base'], []]);
});

test('模型文件：删除一组后清除它加载失败的原因，删除另一组时保留；排队期间文件被删除的句子按未下载失败，不显示为加载失败', async t => {
  const full = await mount(t, { vram: 14 });
  await assert.rejects(full.synth('你好'), /not enough GPU memory/);
  full.tell(MODELS, { action: 'remove', pack: 'design' });
  await until(() => full.state().library.packs[1]?.ready === false);
  assert.equal(full.state().engineFault?.pack, 'speak');
  full.tell(MODELS, { action: 'remove', pack: 'speak' });
  await until(() => full.state().library.packs[0]?.ready === false);
  assert.equal(full.state().engineFault, null);

  let finish = (): void => undefined;
  const m = await mount(t, { say: line => (line.seed === 1 ? SOUND : new Promise(resolve => { finish = () => resolve(SOUND); })) });
  const speaking = m.synth('你好');
  await until(() => m.said().length === 1);
  m.tell(MODELS, { action: 'remove', pack: 'speak' });
  await pause();
  const queued = m.synth('再见');
  finish();
  await speaking;
  await assert.rejects(queued, /speak models not downloaded/);
  assert.deepEqual([m.loads, m.closes, m.state().engineFault], [['base'], ['base'], null]);
});

test('设计音色：按描述造三个候选，每个种子不同；候选存着，组件重新加载后还在', async t => {
  const m = await mount(t);
  m.tell(DESIGN, { description: '  清亮的女声  ' });
  await until(() => m.state().takes === 3 && !m.state().designing);
  const takes = m.said();
  assert.deepEqual([m.loads, takes.length], [['voicedesign'], 3]);
  assert.deepEqual([...new Set(takes.map(l => `${String(l.voice)} ${l.language}`))], ['清亮的女声 zh']);
  assert.equal(new Set(takes.map(l => l.seed)).size, 3);

  // 重新加载(设置变更)后候选仍保留，保存时使用生成候选时的描述
  await m.dispose();
  const reloaded = await mount(t, { dir: m.dir });
  assert.equal(reloaded.state().takes, 3);
  reloaded.tell(KEEP, { take: 2, name: '另一个' });
  await until(() => reloaded.state().takes === 0);
  assert.deepEqual(reloaded.state().voices.filter(v => !v.preset).map(v => [v.name, v.description]), [['另一个', '清亮的女声']]);
  assert.equal(fs.existsSync(path.join(m.dir, 'tts-local', 'takes')), false);
});

test('设计音色：保存的音色使用所给名称和描述并立即选用；候选保存后清除', async t => {
  const m = await mount(t);
  m.tell(DESIGN, { description: '清亮的女声' });
  await until(() => m.state().takes === 3 && !m.state().designing);
  const takes = m.said();

  // 设计后界面语言变更：保存的仍是候选中的示例文本
  m.info.locale = 'en';
  // 没有的候选、空的名字不存
  m.tell(KEEP, { take: 3, name: '小狐' });
  m.tell(KEEP, { take: 0, name: '  ' });
  m.tell(KEEP, { take: 1, name: ' 小狐 ' });
  await until(() => m.state().takes === 0);
  const own = m.state().voices.filter(v => !v.preset);
  const id = own[0]?.id ?? '';
  assert.deepEqual(own.map(v => [v.name, v.description]), [['小狐', '清亮的女声']]);
  await until(() => m.stored.get('voice') === id);
  assert.equal(m.state().voice, id);

  // 使用新音色合成：切换回合成模型，依据保存的参考音频
  await m.synth('你好');
  assert.deepEqual([m.loads, m.closes], [['voicedesign', 'base'], ['voicedesign']]);
  assert.deepEqual(m.said().at(-1)?.voice, timbreOf(takes[0]?.text ?? ''));
  await m.dispose();
  // 重新加载后还是它
  const again = await mount(t, { dir: m.dir, stored: id });
  assert.equal(again.state().voice, id);
});

test('设计音色：忽略无描述的请求，设计进行中不重复开始；生成失败或模型未下载时原因写入状态', async t => {
  const m = await mount(t, { have: ['speak'] });
  m.tell(DESIGN, { description: '   ' });
  m.tell(DESIGN, { description: 3 });
  m.tell(DESIGN, { description: '男声' });
  m.tell(DESIGN, { description: '又一个' });
  await until(() => m.state().designFault !== null && !m.state().designing);
  assert.deepEqual([m.state().designFault, m.loads], [{ kind: 'other', text: 'design models not downloaded' }, []]);
  assert.equal(m.logs.filter(l => l.startsWith('error voice design failed')).length, 1);
  const silent = await mount(t, { say: line => (line.seed === 1 ? SOUND : SILENCE) });
  silent.tell(DESIGN, { description: '男声' });
  await until(() => silent.state().designFault !== null);
  assert.deepEqual([silent.state().designFault, silent.state().takes], [{ kind: 'other', text: 'no sound was produced' }, 0]);
});

test('音色：选用、改名、删除；选用的音色被删除时改用第一个；预置音色不可修改', async t => {
  const m = await mount(t);
  const [first, second] = m.state().voices;
  assert.ok(first && second && m.state().voice === first.id);
  m.tell(VOICE, { action: 'use', id: second.id });
  await until(() => m.state().voice === second.id);
  m.tell(DESIGN, { description: '男声' });
  await until(() => m.state().takes === 3 && !m.state().designing);
  m.tell(KEEP, { take: 0, name: '甲' });
  await until(() => m.state().voices.some(v => v.name === '甲' && v.id === m.state().voice));
  const id = m.state().voice;
  m.tell(VOICE, { action: 'rename', id, name: '乙' });
  await until(() => m.state().voices.some(v => v.name === '乙'));
  m.tell(VOICE, { action: 'rename', id: first.id, name: '乙' });
  m.tell(VOICE, { action: 'remove', id });
  await until(() => !m.state().voices.some(v => v.id === id));
  assert.deepEqual([m.state().voice, m.state().voices[0]?.name], [first.id, first.name]);
});

test('试听：把参考音频或候选连同序号交给媒体页放，状态里写着在放哪个；当前片段播放完毕或被停止时清除；音色或候选不存在时不播放', async t => {
  const m = await mount(t);
  const id = m.state().voices[0]?.id ?? '';
  const other = m.state().voices[1]?.id ?? '';
  const sent = (): { serial: number; wav: Uint8Array } => m.audio().at(-1) as { serial: number; wav: Uint8Array };
  m.tell(PLAY, { voice: id });
  await until(() => samePlaying(m.state().playing, { voice: id }));
  const first = sent();
  assert.ok(fromWav(first.wav).length > RATE);
  // 前一片段的播放完毕通知晚于后一片段的请求到达：后一片段仍视为播放中
  m.tell(PLAY, { voice: other });
  await until(() => samePlaying(m.state().playing, { voice: other }));
  assert.ok(sent().serial > first.serial);
  m.tell(PLAYED, first.serial);
  assert.deepEqual(m.state().playing, { voice: other });
  m.tell(PLAYED, sent().serial);
  assert.equal(m.state().playing, null);
  m.tell(DESIGN, { description: '男声' });
  await until(() => m.state().takes === 3 && !m.state().designing);
  m.tell(PLAY, { take: 2 });
  await until(() => samePlaying(m.state().playing, { take: 2 }));
  // 媒体页重新加载了：什么都没在放
  m.tell(PLAYED, null);
  assert.equal(m.state().playing, null);
  m.tell(PLAY, { take: 1 });
  await until(() => samePlaying(m.state().playing, { take: 1 }));
  m.tell(PLAY, null);
  await until(() => m.state().playing === null);
  assert.equal(m.audio().at(-1), null);
  m.tell(PLAY, { take: 7 });
  await pause();
  assert.deepEqual([m.state().playing, m.audio().at(-1)], [null, null]);
  const before = m.audio().length;
  m.tell(PLAY, { voice: '../x' });
  await until(() => m.logs.some(l => l.startsWith('error playing failed')));
  assert.equal(m.audio().length, before);
});

test('停用：正在进行的合成中止、排队任务取消，均不记为错误；模型释放完毕后清理才完成', async t => {
  const m = await mount(t, { say: line => (line.seed === 1 ? SOUND : sayUntilStopped(line)) });
  const speaking = m.synth('你好');
  await until(() => m.said().length === 1);
  m.tell(DESIGN, { description: '男声' });
  await until(() => m.state().designing);
  const done = m.dispose();
  await assert.rejects(speaking, /closing/);
  assert.deepEqual(m.closes, []);
  await done;
  assert.deepEqual([m.closes, m.loads], [['base'], ['base']]);
  assert.deepEqual(m.logs.filter(l => l.startsWith('error')), []);
});

test('设置和状态的收窄：语言为自动时按文字判断，闲置时长由分钟换算，模型文件夹未填写时使用数据文件夹；大小不认识、模型文件夹不是完整路径时加载失败', async t => {
  const read = (over: Record<string, unknown> = {}) => readSettings(configOf('components/tts-local', over));
  assert.deepEqual(read(), { size: '1.7b', language: null, idleMs: 600_000, folder: null });
  assert.deepEqual([read({ language: 'fr' }).language, read({ idle: 0 }).idleMs, read({ size: '0.6b' }).size], ['fr', 0, '0.6b']);
  const data = tempDir(t);
  assert.deepEqual([read({ folder: '  ' }).folder, read({ folder: ` ${data} ` }).folder], [null, data]);
  await assert.rejects(mount(t, { config: { size: '3b' } }), /setting "size" is not one of 1\.7b, 0\.6b: "3b"/);
  await assert.rejects(mount(t, { config: { folder: 'models' } }), /the model folder has to be a full path: models/);
  const m = await mount(t, { config: { size: '0.6b' } });
  assert.deepEqual([m.state().size, m.state().library.packs.map(p => p.ready)], ['0.6b', [true, true]]);
  assert.deepEqual([readState({ ...m.state(), library: null }), readState({ ...m.state(), size: '3b' }), readState(null)], [null, null, null]);
  // 完整路径的文件夹：模型从那里找
  const elsewhere = await mount(t, { config: { folder: tempDir(t) } });
  assert.deepEqual(elsewhere.state().library.packs.map(p => p.have), [0, 0]);
});

// 本地的合成服务的主进程部分：登记、合成、提前加载、模型文件、音色的选用、停用。引擎、显卡、下载都用假的；音色使用组件自带的预置音色。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Caller, MainContext, SynthesizedAudio } from '@konkon-lab/foxpanel-sdk';
import { GET, MODELS, STATE, VOICE } from '../components/tts-local/src/channels.ts';
import { RATE, type Line, type Timbre } from '../components/tts-local/src/engine.ts';
import { folderSetting, idleSetting, localSynthesizer, memoryFault, sizeSetting } from '../components/tts-local/src/main.ts';
import { packsOf } from '../components/tts-local/src/models.ts';
import { LowMemory } from '../components/tts-local/src/stage.ts';
import { readState, type LocalState, type Pack } from '../components/tts-local/src/state.ts';
import { Voices } from '../components/tts-local/src/voices.ts';
import { fromWav } from '../components/tts-local/src/wav.ts';
import { placeholder, sayUntilStopped, tempDir } from './tts-local-helpers.ts';

const PRESETS = path.join(import.meta.dirname, '..', 'components', 'tts-local', 'voices');
const APP_DIR = path.join(os.tmpdir(), 'foxpanel-test-app');
const GB = 1024 ** 3;
const TTS: Caller = { component: 'yanuo.tts', where: 'process' };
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
  config?: Record<string, unknown>;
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
  for (const pack of o.have ?? ['speak', 'design'] as const) {
    for (const f of packsOf(sizeSetting(o.config?.['size']))[pack]) placeholder(models, f.name, f.bytes);
  }
  const disposers: (() => unknown)[] = [];
  const handlers = new Map<string, (data?: unknown) => void>();
  const watchers: { serving: ((on: boolean) => void)[]; app: (() => void)[] } = { serving: [], app: [] };
  const stored = new Map<string, unknown>(o.stored === undefined ? [] : [['voice', o.stored]]);
  const components = [{ active: o.used !== false, manifest: { uses: ['synthesizer'] } }];
  const info = { locale: 'zh-Hans', components };
  const serving = {
    active: o.active === true,
    watch: (fn: (on: boolean) => void) => { watchers.serving.push(fn); return () => undefined; },
    publish: () => undefined,
    close: () => undefined,
  };
  let synthesize: (caller: Caller, text: unknown) => unknown = () => assert.fail('没登记');
  const m = {
    dir, models, stored, info,
    loads: [] as string[],
    closes: [] as string[],
    lines: [] as Line[],
    timbres: [] as string[],
    sent: [] as [string, unknown][],
    logs: [] as string[],
    status: undefined as { led: string; value?: string } | null | undefined,
    asked: 0,                            // 请求过几次下载
    synth: async (text: unknown): Promise<SynthesizedAudio> => await (synthesize(TTS, text) as Promise<SynthesizedAudio>),
    tell: (channel: string, data?: unknown): void => { (handlers.get(channel) ?? assert.fail(`没人听 ${channel}`))(data); },
    activate(on: boolean): void {
      serving.active = on;
      for (const fn of watchers.serving) fn(on);
    },
    use(on: boolean): void {
      components[0] = { active: on, manifest: { uses: ['synthesizer'] } };
      for (const fn of watchers.app) fn();
    },
    // 最近发布的状态；经总线复制和界面侧收窄后内容不变
    state(): LocalState {
      const last = m.sent.findLast(([c]) => c === STATE)?.[1];
      const read = readState(structuredClone(last)) ?? assert.fail('没发过状态');
      assert.deepEqual(read, last);
      return read;
    },
    said: (): Line[] => m.lines.filter(l => l.seed !== 1),   // 热身之外说过的话
    // 像宿主那样卸载：等清理做完
    dispose: async (): Promise<void> => { await Promise.all(disposers.splice(0).map(d => d())); },
  };
  const ctx = {
    id: 'yanuo.tts-local',
    config: o.config ?? {},
    dataDir: dir,
    appDir: APP_DIR,
    log: (text: string, level = 'info') => { m.logs.push(level === 'info' ? text.replace(/in [\d.]+s$/, 'in Ns') : `${level} ${text}`); },
    bus: {
      send: (channel: string, data?: unknown) => { m.sent.push([channel, data]); },
      on: (channel: string, fn: (data?: unknown) => void) => { handlers.set(channel, fn); return () => undefined; },
    },
    storage: {
      get: async (key: string) => stored.get(key) ?? null,
      set: async (key: string, value: unknown) => { stored.set(key, value); },
      delete: async (key: string) => { stored.delete(key); },
    },
    status: { set: (item: typeof m.status) => { m.status = item; } },
    app: { info, watch: (fn: () => void) => { watchers.app.push(fn); return () => undefined; } },
    relay: {
      serve: (name: string, impl: { synthesize: typeof synthesize }) => {
        assert.equal(name, 'synthesizer');
        synthesize = impl.synthesize.bind(impl);
        return serving;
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
    gpu: () => ({ yield: () => true, memory: () => ({ total: 16 * GB, used: (o.vram ?? 4) * GB }) }),
    fetch: async () => {
      m.asked++;
      return new Response(null, { status: 503 });
    },
    space: async () => 100 * GB,
    presets: PRESETS,
    deadline: o.deadline ?? (() => NEVER),
  }).apply(ctx as unknown as MainContext);
  await until(() => watchers.app.length > 0);
  m.tell(GET);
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
  await assert.rejects(m.synth('你好'), /the speak models are not downloaded/);
  assert.deepEqual([m.loads, m.state().engineFault], [[], null]);
  const full = await mount(t, { vram: 14 });
  await assert.rejects(full.synth('你好'), /not enough GPU memory/);
  assert.deepEqual(full.state().engineFault, { kind: 'memory', free: 2 * GB, need: 2.9 * GB + GB / 2 });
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
  assert.ok(m.sent.some(([c, s]) => c === STATE && (s as LocalState).loading), '加载的时候状态里写着正在加载');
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

test('模型文件：下载的进度和失败的原因在状态里，状态栏显示百分比；删除前释放已加载的模型组，其他模型组不受影响', async t => {
  const m = await mount(t, { have: ['design'] });
  assert.deepEqual(m.state().packs.map(p => [p.pack, p.ready]), [['speak', false], ['design', true]]);
  m.tell(MODELS, { action: 'download', pack: 'speak' });
  await until(() => m.state().downloading === 'speak');
  assert.match(m.status?.value ?? '', /^\d+%$/);
  await until(() => m.state().downloading === null);
  assert.equal(m.state().downloadFault?.kind, 'other');
  const { asked } = m;
  assert.ok(asked > 0);
  for (const bad of [null, { action: 'download' }, { action: 'download', pack: 'x' }, { action: 'x', pack: 'speak' }]) m.tell(MODELS, bad);
  await pause();
  assert.equal(m.asked, asked);

  const full = await mount(t);
  await full.synth('你好');
  full.tell(MODELS, { action: 'remove', pack: 'design' });
  await until(() => full.state().packs[1]?.ready === false);
  assert.deepEqual(full.closes, []);
  full.tell(MODELS, { action: 'remove', pack: 'speak' });
  await until(() => full.state().packs[0]?.ready === false);
  assert.deepEqual([full.closes, fs.readdirSync(full.models)], [['base'], []]);
});

test('音色：选用、改名、删除；选用的音色存着，重新加载后还是它；选用的音色被删除时改用第一个；预置音色不可修改', async t => {
  const dir = tempDir(t);
  const id = new Voices(PRESETS, path.join(dir, 'tts-local')).add({ name: '甲', description: '男声', text: '大家好。', samples: SOUND });
  const m = await mount(t, { dir });
  const [first] = m.state().voices;
  assert.ok(first && m.state().voice === first.id);
  m.tell(VOICE, { action: 'use', id });
  await until(() => m.stored.get('voice') === id);
  assert.equal(m.state().voice, id);
  await m.synth('你好');
  assert.deepEqual(m.said().at(-1)?.voice, timbreOf('大家好。'));
  await m.dispose();

  const again = await mount(t, { dir, stored: id });
  assert.equal(again.state().voice, id);
  again.tell(VOICE, { action: 'rename', id, name: '乙' });
  await until(() => again.state().voices.some(v => v.name === '乙'));
  again.tell(VOICE, { action: 'rename', id: first.id, name: '乙' });
  again.tell(VOICE, { action: 'remove', id });
  await until(() => !again.state().voices.some(v => v.id === id));
  assert.deepEqual([again.state().voice, again.state().voices[0]?.name], [first.id, first.name]);
});

test('停用：正在进行的合成中止、排队任务取消，均不记为错误；模型释放完毕后清理才完成', async t => {
  const m = await mount(t, { say: line => (line.seed === 1 ? SOUND : sayUntilStopped(line)) });
  const speaking = m.synth('你好');
  await until(() => m.said().length === 1);
  const queued = m.synth('再见');
  const done = m.dispose();
  await assert.rejects(speaking, /closing/);
  await assert.rejects(queued, /closing/);
  assert.deepEqual(m.closes, []);
  await done;
  assert.deepEqual([m.closes, m.loads], [['base'], ['base']]);
  assert.deepEqual(m.logs.filter(l => l.startsWith('error')), []);
});

test('设置和出错原因的收窄：不认识的大小按标准，闲置时间不对时按 10 分钟；模型文件夹未填写时使用数据文件夹，非完整路径时加载失败', async t => {
  assert.deepEqual(['0.6b', '1.7b', 'x', undefined].map(sizeSetting), ['0.6b', '1.7b', '1.7b', '1.7b']);
  assert.deepEqual([0, 5, 120, 121, -1, '5'].map(idleSetting), [0, 300_000, 7_200_000, 600_000, 600_000, 600_000]);
  assert.deepEqual([null, new LowMemory(1, 2), new Error('x')].map(memoryFault), [null, { kind: 'memory', free: 1, need: 2 }, { kind: 'other', text: 'x' }]);
  const data = tempDir(t);
  assert.deepEqual([undefined, '  ', ` ${data} `].map(raw => folderSetting(raw, data)), [path.join(data, 'models'), path.join(data, 'models'), data]);
  assert.throws(() => folderSetting('models', data), /the model folder has to be a full path: models/);
  await assert.rejects(mount(t, { config: { folder: 'models' } }), /full path/);
  const m = await mount(t, { config: { size: '0.6b' } });
  assert.deepEqual([m.state().size, m.state().packs.map(p => p.ready)], ['0.6b', [true, true]]);
  assert.deepEqual([readState({ ...m.state(), packs: 3 }), readState({ ...m.state(), size: '3b' }), readState(null)], [null, null, null]);
  // 完整路径的文件夹：模型从那里找
  const elsewhere = await mount(t, { config: { folder: tempDir(t) } });
  assert.deepEqual(elsewhere.state().packs.map(p => p.have), [0, 0]);
});

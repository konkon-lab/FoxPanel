import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AppInfo, Caller, DictationCalls, DictationState, KeyboardCalls, KeyboardEngineCalls, KeyboardEngineState, KeyboardState, Manifest, OutputCalls, OutputState,
  Served, TranslationCalls, TranslationState,
} from '@konkon-lab/foxpanel-sdk';
import { MODE, NO_WORDS, parseLangsInfo, SOGOU, WORDS, type LangsInfo } from '../components/ime/src/channels.ts';
import ime from '../components/ime/src/main.ts';
import { parseManifest, providesOf } from '../src/shared/manifest.ts';
import { appInfo, loadMain, type LoadedComponent } from './component-context.ts';
import { fakeEvery, fakeRemote } from './remote-helpers.ts';
import { until } from './wait.ts';

// 一个已安装的语言组件
interface Lang {
  dir: string;
  manifest: Manifest;
}

// 调用者：主进程组件、键盘面板的页面
const from = (component: string): Caller => ({ component, where: 'process' });
const PAGE: Caller = { component: 'yanuo.shell-classic', where: 'panel' };

// 等待队列中的操作全部完成：此处的操作仅依赖 promise 链，不等待文件和定时器
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 清单按最少的字段校验出来
function manifestOf(raw: Record<string, unknown>): Manifest {
  const r = parseManifest({ version: '1.0.0', author: 'test', license: 'MIT', ...raw });
  if (!r.ok) assert.fail(`${String(raw['id'])}：${r.errors.join('；')}`);
  return r.manifest;
}

// 清单的 provides 或 requires：names 各是提供的服务或必需的服务
const named = (names: readonly string[]): Record<string, object> => Object.fromEntries(names.map(name => [name, {}]));

// 应用信息里一个不是语言的组件：发送目标(provides 里有 output)、语音输入(provides 里有 dictation)或主窗口页面
function other(id: string, what: 'output' | 'dictation' | 'window', on = true): AppInfo['components'][number] {
  const manifest = manifestOf(what === 'window' ? { id, name: id, window: 'window.js' } : { id, name: id, main: 'main.js', provides: { [what]: {} } });
  return { id, name: manifest.name, dir: `/components/${id}`, manifest, on, active: on, serves: on ? providesOf(manifest) : [] };
}

// 一个启用(或停用)的布局组件：provides 是其提供的布局名，serves 是其中生效的部分(未指定时启用的均生效)
function layout(id: string, provides: string[], active = true, serves = active ? provides : []): AppInfo['components'][number] {
  const manifest = manifestOf({ id, slot: 'layout', name: id, provides: named(provides), page: 'page.js' });
  return { id, name: manifest.name, dir: `/components/${id}`, manifest, on: active, active, serves };
}
const KEYS = layout('test.keys', ['full-keys']);   // 语言默认依赖的全键盘布局

// 一个外接输入引擎的组件：requires 是它清单里必需的服务
function engineOf(id: string, requires: string[]): AppInfo['components'][number] {
  const manifest = manifestOf({ id, name: id, main: 'main.js', provides: { 'keyboard-engine': {} }, requires: named(requires) });
  return { id, name: manifest.name, dir: `/components/${id}`, manifest, on: true, active: true, serves: providesOf(manifest) };
}

// 假的宿主：程序目录里只有三个空的内置方案、没有 rime.dll；数据、总线、应用信息都记在内存里
class Host {
  readonly root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-ime-main-'));
  readonly store = new Map<string, unknown>();
  readonly logs: string[] = [];
  readonly sent: { channel: string; data: unknown }[] = [];   // 组件发到总线上的
  readonly langsSent: LangsInfo[] = [];       // 经 ctx.state 发布给主窗口部分的语言信息
  readonly states: KeyboardState[] = [];      // 经远程服务 keyboard 发布的状态
  readonly servedNames: string[] = [];        // 组件登记成提供方的远程服务名
  readonly done: string[] = [];               // 组件经远程服务 output、dictation、translation 和 ctx.app 做的事
  appInfo = appInfo();                        // 组件读到的应用信息
  clipboard: () => Promise<string> = () => Promise.resolve('');
  // 远程服务 translation 的提供方对一次调用的处理(返回值不一定是文字)
  translate: (text: string) => unknown = text => {
    this.done.push(`translate ${text}`);
    return `<${text}>`;
  };
  engineReply: unknown = null;                // 外接输入引擎提供方的返回值
  // 组件取得的各个远程服务的把手；translation 在构造时即有提供方
  private readonly outputRemote = fakeEvery<OutputState, OutputCalls>({
    tell: (component, method, p?) => {
      this.done.push(typeof p === 'object' ? `send ${component} ${p.text}|${p.spoken}|${p.notify}` : `${method} ${component}${p === undefined ? '' : ` ${p}`}`);
    },
  });
  private readonly dictationRemote = fakeRemote<DictationState, DictationCalls>({
    tell: (method, hold?) => { this.done.push(`dictation ${method}${hold ? ' hold' : ''}`); },
  });
  private readonly translationRemote = fakeRemote<TranslationState, TranslationCalls>({ call: (_method, text) => this.translate(text) });
  private readonly engineRemote = fakeRemote<KeyboardEngineState, KeyboardEngineCalls>({ call: () => this.engineReply });
  private calls: Served<KeyboardCalls> | null = null;
  private readonly watchers = new Set<(info: AppInfo) => void>();
  private readonly handlers = new Map<string, ((data: unknown) => void)[]>();
  private readonly t: TestContext;
  private component: LoadedComponent | null = null;

  constructor(t: TestContext) {
    this.t = t;
    this.translationRemote.set('a.mt', {});
    const shared = path.join(this.root, 'app', 'vendor', 'rime', 'data');
    fs.mkdirSync(shared, { recursive: true });
    for (const s of ['clover', 'easy_en', 'jaroomaji']) fs.writeFileSync(path.join(shared, `${s}.schema.yaml`), `schema:\n  schema_id: ${s}\ntranslator:\n  dictionary: ${s}\n`);
    t.after(async () => {
      await this.unload();
      fs.rmSync(this.root, { recursive: true, force: true });
    });
  }

  // 启动组件
  async start(): Promise<void> {
    const current = (): AppInfo => this.appInfo;
    this.component = await loadMain(this.t, ime, {
      appDir: path.join(this.root, 'app'),
      dataDir: path.join(this.root, 'data'),
      log: text => { this.logs.push(text); },
      storage: {
        get: key => Promise.resolve(this.store.get(key) ?? null),
        set: (key, value) => {
          this.store.set(key, value);
          return Promise.resolve();
        },
        delete: key => {
          this.store.delete(key);
          return Promise.resolve();
        },
      },
      bus: {
        send: (channel, data) => { this.sent.push({ channel, data }); },
        on: (channel, fn) => {
          this.handlers.set(channel, [...this.handlers.get(channel) ?? [], fn]);
          return () => undefined;
        },
      },
      state: { set: value => { this.langsSent.push(parseLangsInfo(value) ?? assert.fail('语言信息格式不对')); } },
      relay: {
        // 被测组件仅提供 keyboard：实现和状态按其约定接收
        serve: (name, impl) => {
          this.servedNames.push(name);
          this.calls = impl as Served<KeyboardCalls>;
          return { publish: s => { this.states.push(s as KeyboardState); } };
        },
        every: name => (name === 'output' ? this.outputRemote.remote : assert.fail(`every ${name}`)),
        use: name => {
          switch (name) {
            case 'dictation': return this.dictationRemote.remote;
            case 'translation': return this.translationRemote.remote;
            case 'keyboard-engine': return this.engineRemote.remote;
            default: return assert.fail(`use ${name}`);
          }
        },
      },
      app: {
        get info() { return current(); },
        watch: fn => {
          this.watchers.add(fn);
          return () => { this.watchers.delete(fn); };
        },
        setOn: (id, on) => { this.done.push(`setOn ${id} ${on}`); },
        clipboard: { read: () => this.clipboard(), write: text => { this.done.push(`copy ${text}`); } },
      },
    });
    // 源码旁没有构建出的 worker.js，工作线程无法启动：等待初始化以失败结束
    await until(() => this.logs.some(line => line.startsWith('ime init failed')), '初始化结束');
    await settle();
  }

  // 一个语言组件：files = 它 rime/ 里的文件，requires = 清单里除 keyboard 外必需的服务(默认是全键盘布局)
  lang(id: string, imeField: object, files: Record<string, string> = {}, requires: string[] = ['full-keys']): Lang {
    const dir = path.join(this.root, 'langs', id);
    fs.mkdirSync(path.join(dir, 'rime'), { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'rime', name), text);
    return { dir, manifest: manifestOf({ id, name: id, contributes: { keyboard: imeField }, requires: named([...requires, 'keyboard']) }) };
  }

  // 一份应用信息：installed = 已装的语言(按组件顺序)，active = 其中开着的(默认全开)；more 里的 components 是别的组件，排在语言后面，
  // 其中无布局组件时附加全键盘布局 KEYS
  make(installed: Lang[], active = installed.map(l => l.manifest.id), more: Partial<AppInfo> = {}): AppInfo {
    const row = (l: Lang): AppInfo['components'][number] => {
      const on = active.includes(l.manifest.id);
      return { id: l.manifest.id, name: l.manifest.name, dir: l.dir, manifest: l.manifest, on, active: on, serves: [] };
    };
    const others = more.components ?? [];
    const layouts = others.some(c => c.manifest.slot === 'layout') ? [] : [KEYS];
    return appInfo({ ...more, components: [...installed.map(row), ...others, ...layouts] });
  }

  // 应用信息变化：替换为新的应用信息并通知组件
  async info(installed: Lang[], active?: string[], more: Partial<AppInfo> = {}): Promise<void> {
    this.appInfo = this.make(installed, active, more);
    for (const fn of [...this.watchers]) fn(this.appInfo);
    await settle();
  }

  // 远程服务 output 登记了的提供方变了：每项是组件 id 和它能做的事(没写的都不能)
  async outputs(list: [string, Partial<OutputState>][]): Promise<void> {
    await this.rawOutputs(list.map(([component, can]) => [component, { live: false, typing: false, clear: false, ...can }]));
  }

  // 同上，状态按原样放入名单：其他组件发布的状态不一定符合约定
  async rawOutputs(list: [string, unknown][]): Promise<void> {
    this.outputRemote.set(list.map(([component, state]) => ({ component, state })));
    await settle();
  }

  // 宿主发来远程服务 dictation 的状态和生效的提供方：provider = 它的组件 id(null = 没有)，published = 它发布过状态，state 是状态里与默认不同的项
  async dictation(provider: string | null, published = true, state: Partial<DictationState> = {}): Promise<void> {
    this.dictationRemote.set(provider, provider !== null && published ? { waits: false, level: null, ending: null, ...state } : null);
    await settle();
  }

  // 远程服务 translation 没有生效的提供方
  async noTranslation(): Promise<void> {
    this.translationRemote.set(null);
    await settle();
  }

  // 宿主发来远程服务 keyboard-engine 的状态(别的组件发布的，不一定合约定)和生效的提供方(null = 没有)
  async engine(provider: string | null, state: unknown = null): Promise<void> {
    this.engineRemote.set(provider, state);
    await settle();
  }

  // 交给外接输入引擎的调用：提供方、方法名和参数
  get engineCalls(): readonly unknown[][] {
    return this.engineRemote.calls;
  }

  // 卸载组件；未启动时不作处理
  async unload(): Promise<void> {
    await this.component?.unload();
  }

  // 组件给远程服务 keyboard 登记的实现
  remote(): Served<KeyboardCalls> {
    return this.calls ?? assert.fail('组件没有登记远程服务 keyboard');
  }

  // 键盘面板的页面发一个操作
  act(a: unknown): unknown {
    return this.remote().act(PAGE, a);
  }

  // 往总线的一个频道发数据(主窗口部分发来的)
  async emit(channel: string, data?: unknown): Promise<void> {
    for (const fn of this.handlers.get(channel) ?? []) fn(data);
    await settle();
  }

  get last(): KeyboardState {
    return this.states.at(-1) ?? assert.fail('没有发布过状态');
  }

  // rime 用户目录里的文件名
  get userFiles(): string[] {
    return fs.readdirSync(path.join(this.root, 'data', 'rime', 'data')).sort();
  }

  get schemaList(): string {
    return fs.readFileSync(path.join(this.root, 'data', 'rime', 'data', 'default.custom.yaml'), 'utf8');
  }
}

const schemaList = (...ids: string[]): string => `patch:\n  schema_list:\n${ids.map(id => `    - schema: ${id}\n`).join('')}`;

// 四种语言，加一种自带方案文件的
function langs(h: Host): Record<'zh' | 'en' | 'ja' | 'ko' | 'own', Lang> {
  return {
    zh: h.lang('test.zh', { schema: 'clover', modes: [{ id: 'simplified', label: '简体' }, { id: 'traditional', label: '繁体' }] }),
    en: h.lang('test.en', { schema: 'easy_en', latin: true, modes: [{ id: 'word', label: 'Words' }, { id: 'letter', label: 'Letters', direct: true }] }),
    ja: h.lang('test.ja', { schema: 'jaroomaji', enter: 'rime', modes: [{ id: 'kanji', label: '漢字' }, { id: 'hiragana', label: 'ひらがな', output: 'composition' }] }),
    ko: h.lang('test.ko', { engine: 'hangul' }),
    // 自带方案，词库与拼音相同
    own: h.lang('test.own', { schema: 'own' }, { 'own.schema.yaml': 'schema:\n  schema_id: own\n\ntranslator:\n  # 拼写不同，词库相同\n  dictionary: clover\n  prism: own\n', 'own.dict.yaml': 'words\n' }),
  };
}

test('输入法组件：启动时把内置方案的补丁和日文词典表写入用户目录，发布部署期间和部署结束后的状态各一次；未安装语言时直接打字母，状态为就绪', async t => {
  const h = new Host(t);
  await h.start();
  assert.deepEqual(h.userFiles, ['clover.custom.yaml', 'default.custom.yaml', 'easy_en.custom.yaml', 'jaroomaji.custom.yaml', 'jaroomaji.dict.yaml']);
  assert.equal(h.schemaList, schemaList());
  assert.deepEqual(h.servedNames, ['keyboard']);
  assert.deepEqual([h.states.length, h.last.status, h.last.packs, h.last.uiLang], [2, 'ready', [], 'zh-Hans']);
  assert.deepEqual(h.langsSent, [{ langs: [], modes: {}, sogou: { words: 0, importing: false, error: null }, words: NO_WORDS }]);
});

test('输入法组件：rime 无法启动时，用 rime 的语言先为部署中、再为无法使用', async t => {
  const h = new Host(t);
  h.appInfo = h.make([langs(h).zh]);
  await h.start();
  assert.deepEqual([h.states[0], h.last].map(s => [s?.lang, s?.status]), [['test.zh', 'deploying'], ['test.zh', 'failed']]);
});

test('内置方案不带翻页键：四叶草没有按键绑定，日语仅有两条回车，小鹤双拼的方案文件不写按键绑定', async t => {
  const h = new Host(t);
  await h.start();
  await settle();
  const patch = (file: string): string => fs.readFileSync(path.join(h.root, 'data', 'rime', 'data', file), 'utf8');
  assert.match(patch('clover.custom.yaml'), /\n {2}key_binder: \{\}\n/);
  assert.deepEqual([...patch('jaroomaji.custom.yaml').matchAll(/accept: (\S+), send: (\S+) /g)].map(m => [m[1], m[2]]), [['Return', 'Shift+Return'], ['Shift+Return', 'Return']]);
  assert.doesNotMatch(fs.readFileSync(path.join(import.meta.dirname, '../components/lang-xiaohe/rime/xiaohe.schema.yaml'), 'utf8'), /key_binder/);
});

test('预装语言自带的方案只声明清单里输入模式所用的开关：rime 的开关只能由输入模式设置', () => {
  const rows = [['lang-xiaohe', 'xiaohe'], ['lang-t9', 't9_pinyin']] as const;
  for (const [folder, schema] of rows) {
    const dir = path.join(import.meta.dirname, '../components', folder);
    const { contributes } = JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')) as { contributes: { keyboard: { modes: { switches: Record<string, boolean> }[] } } };
    const used = new Set(contributes.keyboard.modes.flatMap(m => Object.keys(m.switches)));
    const block = /\nswitches:\n((?: .*\n)+)/.exec(fs.readFileSync(path.join(dir, 'rime', `${schema}.schema.yaml`), 'utf8'))?.[1] ?? '';
    assert.deepEqual([...block.matchAll(/^ {2}- name: (\S+)$/gm)].map(m => m[1]), [...used], folder);
  }
});

test('输入法组件：启动时即按当前应用信息和远程服务状态确定语言、界面语言、发送目标和语音输入，无需等待其变化', async t => {
  const h = new Host(t);
  const l = langs(h);
  h.appInfo = h.make([l.zh, l.en], ['test.en'], { locale: 'ko', components: [other('a.out', 'output', false)] });
  await h.dictation('a.asr');
  await h.start();
  await settle();
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.en']);
  assert.deepEqual([h.last.lang, h.last.uiLang, h.last.canDictate], ['test.en', 'ko', true]);
  assert.equal(h.last.settings.lang, '');
  assert.deepEqual(h.last.outputs, [{ id: 'a.out', name: 'a.out', on: false }]);
  assert.equal(h.schemaList, schemaList('clover', 'easy_en'));
  assert.deepEqual(h.langsSent.map(x => x.langs.map(p => p.id)), [['test.zh', 'test.en']]);
});

test('输入法组件：已装的语言同步进用户目录并通知主窗口；启用与停用仅更新键盘上的语言列表，顺序与组件顺序一致', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  const told0 = h.langsSent.length;

  await h.dictation('a.asr');
  await h.info([l.zh, l.en, l.ja, l.ko, l.own], undefined, { locale: 'ja', components: [other('a.out', 'output')] });
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh', 'test.en', 'test.ja', 'test.ko', 'test.own']);
  assert.equal(h.last.lang, 'test.zh');
  assert.equal(h.last.status, 'failed');
  assert.equal(h.last.uiLang, 'ja');
  assert.equal(h.last.canDictate, true);
  assert.deepEqual(h.last.outputs, [{ id: 'a.out', name: 'a.out', on: true }]);
  assert.equal(h.schemaList, schemaList('clover', 'easy_en', 'jaroomaji', 'own'));
  assert.deepEqual(h.userFiles, ['clover.custom.yaml', 'default.custom.yaml', 'easy_en.custom.yaml', 'jaroomaji.custom.yaml', 'jaroomaji.dict.yaml', 'own.dict.yaml', 'own.schema.yaml']);
  assert.deepEqual(h.langsSent.slice(told0), [{
    langs: [
      { id: 'test.zh', pinyin: true, modes: [{ id: 'simplified', label: '简体' }, { id: 'traditional', label: '繁体' }] },
      { id: 'test.en', pinyin: false, modes: [{ id: 'word', label: 'Words' }, { id: 'letter', label: 'Letters' }] },
      { id: 'test.ja', pinyin: false, modes: [{ id: 'kanji', label: '漢字' }, { id: 'hiragana', label: 'ひらがな' }] },
      { id: 'test.ko', pinyin: false, modes: [{ id: 'default', label: 'test.ko' }] },
      { id: 'test.own', pinyin: true, modes: [{ id: 'default', label: 'test.own' }] },
    ],
    modes: {},
    sogou: { words: 0, importing: false, error: null },
    words: NO_WORDS,
  }]);

  // 界面语言、发送目标、语音输入变了，语言没变：发布新状态，不重新通知主窗口
  const pushed = h.states.length;
  await h.dictation(null);
  await h.info([l.zh, l.en, l.ja, l.ko, l.own]);
  assert.ok(h.states.length > pushed);
  assert.deepEqual([h.last.uiLang, h.last.canDictate, h.last.outputs], ['zh-Hans', false, []]);
  assert.equal(h.langsSent.length, told0 + 1);

  // 仅改变启用状态：列表随之更新，设置中的语言仍启用时保持不变，已停用时改用第一个启用的语言；不重新通知主窗口
  await h.act({ kind: 'lang', lang: 'test.zh' });
  const told = h.langsSent.length;
  await h.info([l.zh, l.en, l.ja, l.ko, l.own], ['test.ko', 'test.zh']);
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh', 'test.ko']);
  assert.equal(h.last.lang, 'test.zh');
  await h.info([l.zh, l.en, l.ja, l.ko, l.own], ['test.ko', 'test.en']);
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.en', 'test.ko']);
  assert.equal(h.last.lang, 'test.en');
  assert.equal(h.langsSent.length, told);
  assert.equal(h.schemaList, schemaList('clover', 'easy_en', 'jaroomaji', 'own'));
  // 组件顺序变化：键盘上的语言列表随之更新
  await h.info([l.ko, l.own, l.zh, l.en, l.ja], ['test.ko', 'test.en']);
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.ko', 'test.en']);
  await h.info([l.zh, l.en, l.ja, l.ko, l.own], ['test.ko', 'test.en']);
  const retold = h.langsSent.length;

  // 卸载两种语言：方案表中不再包含其方案，删除其自带文件并重新通知主窗口
  await h.info([l.zh, l.en, l.ko]);
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh', 'test.en', 'test.ko']);
  assert.equal(h.schemaList, schemaList('clover', 'easy_en'));
  assert.deepEqual(h.userFiles, ['clover.custom.yaml', 'default.custom.yaml', 'easy_en.custom.yaml', 'jaroomaji.custom.yaml', 'jaroomaji.dict.yaml']);
  assert.equal(h.langsSent.length, retold + 1);
  assert.deepEqual(h.langsSent.at(-1)?.langs.map(x => x.id), ['test.zh', 'test.en', 'test.ko']);
});

test('输入法组件：应用信息里和键盘无关的变化(别的组件装卸、开关)不发布新状态；发送目标的组件开关变了才发布', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  const asr = other('a.asr', 'dictation');
  await h.info([l.zh, l.en], undefined, { components: [asr] });
  const pushed = h.states.length;
  const told = h.langsSent.length;
  // 再次提供相同内容
  await h.info([l.zh, l.en], undefined, { components: [asr] });
  // 新增一个主窗口页面组件，随后将其停用
  await h.info([l.zh, l.en], undefined, { components: [asr, other('a.win', 'window')] });
  await h.info([l.zh, l.en], undefined, { components: [asr, other('a.win', 'window', false)] });
  // 语音输入组件关了：有没有语音输入、谁生效从远程服务 dictation 读，不看应用信息
  await h.info([l.zh, l.en], undefined, { components: [other('a.asr', 'dictation', false)] });
  assert.deepEqual([h.states.length, h.langsSent.length], [pushed, told]);
  // 多了一个关着的发送目标：发布
  await h.info([l.zh, l.en], undefined, { components: [asr, other('a.out', 'output', false)] });
  assert.ok(h.states.length > pushed);
  assert.deepEqual(h.last.outputs, [{ id: 'a.out', name: 'a.out', on: false }]);
  // 发送目标登记了、能做的事变了：发布
  const before = h.states.length;
  await h.outputs([['a.out', { live: true }]]);
  assert.ok(h.states.length > before);
});

test('输入法组件：方案文件不在的语言跳过并记日志', async t => {
  const h = new Host(t);
  const l = langs(h);
  const broken = h.lang('test.broken', { schema: 'nowhere' });
  await h.start();
  await h.info([l.zh, broken]);
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh']);
  assert.deepEqual(h.langsSent.at(-1)?.langs.map(x => x.id), ['test.zh']);
  assert.equal(h.schemaList, schemaList('clover'));
  assert.ok(h.logs.includes('test.broken skipped: 没有 nowhere.schema.yaml'));
});

test('输入法组件：每种语言用清单 requires 里写的键盘布局——同名时取组件顺序最前且启用的布局；布局启停或顺序变化时随之更新', async t => {
  const h = new Host(t);
  const l = langs(h);
  const nine = h.lang('test.nine', { schema: 'clover' }, {}, ['osc', 't9-keys']);
  const layouts = (): [string, string][] => h.last.packs.map(p => [p.id, p.layout]);
  h.appInfo = h.make([l.zh, nine, l.ko], undefined, { components: [other('a.osc', 'output'), KEYS, layout('test.nine-keys', ['t9-keys']), layout('test.wide', ['full-keys'])] });
  await h.start();
  await settle();
  assert.deepEqual(layouts(), [['test.zh', 'test.keys'], ['test.nine', 'test.nine-keys'], ['test.ko', 'test.keys']]);
  assert.equal(h.last.pack.layout, 'test.keys');
  await h.act({ kind: 'lang', lang: 'test.nine' });
  assert.deepEqual([h.last.pack.id, h.last.pack.layout], ['test.nine', 'test.nine-keys']);
  // 语言包带着布局名：语言在清单里写的、由该布局提供的名字
  const names = (): string[] => h.last.packs.map(p => p.layoutName);
  assert.deepEqual([names(), h.last.pack.layoutName], [['full-keys', 't9-keys', 'full-keys'], 't9-keys']);
  // 另一个全键盘布局排在前面：依赖全键盘的语言改用该布局，布局名不变
  await h.info([l.zh, nine, l.ko], undefined, { components: [layout('test.wide', ['full-keys']), KEYS, layout('test.nine-keys', ['t9-keys'])] });
  assert.deepEqual(layouts(), [['test.zh', 'test.wide'], ['test.nine', 'test.nine-keys'], ['test.ko', 'test.wide']]);
  assert.deepEqual(names(), ['full-keys', 't9-keys', 'full-keys']);
  // 排在前面的布局停用：改用后面的布局
  await h.info([l.zh, nine, l.ko], undefined, { components: [layout('test.wide', ['full-keys'], false), KEYS, layout('test.nine-keys', ['t9-keys'])] });
  assert.deepEqual(layouts(), [['test.zh', 'test.keys'], ['test.nine', 'test.nine-keys'], ['test.ko', 'test.keys']]);
  // 布局组件 = 清单 slot 是 layout 的：提供同一个布局名、挂进别的插槽的部件不算，带主进程入口、挂进 layout 插槽的算
  const elsewhere = { ...layout('test.wide', ['full-keys']), manifest: manifestOf({ id: 'test.wide', slot: 'widgets', name: 'test.wide', provides: { 'full-keys': {} }, page: 'page.js' }) };
  const drawn = manifestOf({ id: 'test.drawn', slot: 'layout', name: 'test.drawn', provides: { 't9-keys': {} }, page: 'page.js', main: 'main.js' });
  await h.info([l.zh, nine, l.ko], undefined, { components: [elsewhere, KEYS, { ...layout('test.drawn', ['t9-keys']), manifest: drawn }] });
  assert.deepEqual(layouts(), [['test.zh', 'test.keys'], ['test.nine', 'test.drawn'], ['test.ko', 'test.keys']]);
  assert.deepEqual(h.logs.filter(line => line.includes('skipped')), []);
});

test('输入法组件：清单 requires 里没有在用的键盘布局的语言不加载，记一行错误(同一种语言只记一次)；布局恢复后语言随之恢复', async t => {
  const h = new Host(t);
  const l = langs(h);
  const bare = h.lang('test.bare', { schema: 'clover' }, {}, []);
  const other9 = h.lang('test.nine', { schema: 'clover' }, {}, ['t9-keys']);
  const skipped = (): string[] => h.logs.filter(line => line.includes('no keyboard layout'));
  h.appInfo = h.make([l.zh, bare, other9]);
  await h.start();
  await settle();
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh']);
  assert.deepEqual(skipped(), ['test.bare skipped: no keyboard layout in requires', 'test.nine skipped: no keyboard layout in requires']);
  // 未加载语言的方案仍写入用户目录并通知主窗口，仅不在键盘上显示
  assert.deepEqual(h.langsSent.at(-1)?.langs.map(x => x.id), ['test.zh', 'test.bare', 'test.nine']);
  // 别的应用信息变了：不重复记
  await h.info([l.zh, bare, other9], undefined, { locale: 'ja' });
  assert.equal(skipped().length, 2);
  // 九宫格布局启用后依赖它的语言恢复；全键盘布局均不可用时依赖它的语言移除
  await h.info([l.zh, bare, other9], undefined, { components: [KEYS, layout('test.nine-keys', ['t9-keys'])] });
  assert.deepEqual(h.last.packs.map(p => [p.id, p.layout]), [['test.zh', 'test.keys'], ['test.nine', 'test.nine-keys']]);
  await h.info([l.zh, bare, other9], undefined, { components: [layout('test.keys', ['full-keys'], false), layout('test.nine-keys', ['t9-keys'])] });
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.nine']);
  assert.deepEqual(skipped().slice(2), ['test.zh skipped: no keyboard layout in requires']);
});

test('输入法组件：外接输入引擎生效的提供方给的语言排在语言组件的后面，键盘布局按其清单 requires 中的布局名确定；按键和续取附带其语言 id 转交给它，其自身产生的变化直接采用', async t => {
  const h = new Host(t);
  const l = langs(h);
  const inputs = [{ id: 'pinyin', name: '外接拼音', short: '外', lang: 'zh-Hans' }];
  h.appInfo = h.make([l.zh], undefined, { components: [engineOf('a.engine', ['osc', 'full-keys']), KEYS] });
  await h.start();
  await settle();
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh']);
  // 舍弃格式错误或 id 重复的语言
  await h.engine('a.engine', { inputs: [...inputs, { id: 'Bad Id', name: 'x', short: 'x', lang: 'en' }, 5, { ...inputs[0], name: '重复' }], update: null });
  assert.deepEqual(h.last.packs.map(p => [p.id, p.engine, p.layout]), [['test.zh', 'rime', 'test.keys'], ['a.engine:pinyin', 'external', 'test.keys']]);
  assert.deepEqual(h.last.packs[1], {
    id: 'a.engine:pinyin', engine: 'external', name: '外接拼音', short: '外', lang: 'zh-Hans', layout: 'test.keys', layoutName: 'full-keys',
    modes: [{ id: 'default', label: '外接拼音', key: '外', lang: 'zh-Hans' }],
  });
  // 同一份语言再发布：不推新状态
  const count = h.states.length;
  await h.engine('a.engine', { inputs, update: null });
  assert.equal(h.states.length, count);

  await h.act({ kind: 'lang', lang: 'a.engine:pinyin' });
  h.engineReply = { revision: 1, handled: true, composition: 'n', compositionCaret: 1, candidates: [{ index: 4, text: '你' }], next: 4, commit: '' };
  await h.act({ kind: 'key', code: 'KeyN', shift: false });
  assert.deepEqual(h.engineCalls.at(-1), ['a.engine', 'key', 'pinyin', 'KeyN']);
  assert.deepEqual([h.last.status, h.last.composition, h.last.candidates, h.last.candidatesNext], ['ready', 'n', [{ index: 4, text: '你' }], 4]);
  h.engineReply = { items: [{ index: 5, text: '泥' }], next: null };
  assert.deepEqual(await h.remote().candidateSlice(PAGE, 4, 30), { items: [{ index: 5, text: '泥' }], next: null });
  assert.deepEqual(h.engineCalls.at(-1), ['a.engine', 'candidateSlice', 'pinyin', 4, 30]);
  assert.throws(() => h.remote().candidateSlice(PAGE, -1, 30), /参数无效/);
  // 其自身产生的变化：仅采用当前语言的，忽略其他语言或格式错误的变化
  const update = { revision: 2, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '你' };
  await h.engine('a.engine', { inputs, update: { ...update, input: 'other', revision: 3 } });
  await h.engine('a.engine', { inputs, update: { ...update, revision: 'x', input: 'pinyin' } });
  assert.equal(h.last.text, '');
  await h.engine('a.engine', { inputs, update: { ...update, input: 'pinyin' } });
  assert.deepEqual([h.last.text, h.last.composition], ['你', '']);
  // 面板收起、换语言：让它结束会话
  h.engineReply = { ...update, revision: 9, commit: '' };
  await h.act({ kind: 'hidden' });
  assert.deepEqual(h.engineCalls.at(-1), ['a.engine', 'reset']);
  const calls = h.engineCalls.length;
  await h.act({ kind: 'lang', lang: 'test.zh' });
  assert.deepEqual(h.engineCalls.slice(calls), [['a.engine', 'reset']]);
  assert.deepEqual([h.last.lang, h.last.text], ['test.zh', '你']);
});

test('输入法组件：外接输入引擎的组件清单 requires 里没有在用的键盘布局时它的语言不列出，记一行错误；提供方不可用时其语言随之移除，当前语言切换为第一个启用的语言', async t => {
  const h = new Host(t);
  const l = langs(h);
  const inputs = [{ id: 'pinyin', name: '外接拼音', short: '外', lang: 'zh-Hans' }, { id: 'kana', name: '外接假名', short: 'あ', lang: 'ja' }];
  const skipped = (): string[] => h.logs.filter(line => line.includes('no keyboard layout'));
  h.appInfo = h.make([l.zh], undefined, { components: [engineOf('a.engine', ['t9-keys']), KEYS] });
  await h.engine('a.engine', { inputs, update: null });
  await h.start();
  await settle();
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh']);
  await h.engine('a.engine', { inputs, update: null });
  assert.deepEqual(skipped(), ['a.engine skipped: no keyboard layout in requires']);
  // 其所需布局启用后：两种语言均列出，并使用该布局
  await h.info([l.zh], undefined, { components: [engineOf('a.engine', ['t9-keys']), KEYS, layout('test.nine-keys', ['t9-keys'])] });
  assert.deepEqual(h.last.packs.map(p => [p.id, p.layout]), [['test.zh', 'test.keys'], ['a.engine:pinyin', 'test.nine-keys'], ['a.engine:kana', 'test.nine-keys']]);
  await h.act({ kind: 'lang', lang: 'a.engine:kana' });
  assert.equal(h.last.lang, 'a.engine:kana');
  // 提供方不可用
  const calls = h.engineCalls.length;
  await h.engine(null);
  assert.deepEqual([h.last.packs.map(p => p.id), h.last.lang, h.last.status], [['test.zh'], 'test.zh', 'failed']);
  assert.equal(h.engineCalls.length, calls);
  // 状态不是对象的提供方：没有语言，也不报布局的错
  await h.engine('a.engine', 'nonsense');
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh']);
  assert.equal(skipped().length, 1);
});

test('输入法组件：外接输入引擎没有布局时的错误同一个提供方只记一次，其发布的语言反复变化时同样只记录一次；清单 requires 是空的同样不列出', async t => {
  const h = new Host(t);
  const l = langs(h);
  const inputs = [{ id: 'pinyin', name: '外接拼音', short: '外', lang: 'zh-Hans' }];
  const skipped = (): string[] => h.logs.filter(line => line.includes('no keyboard layout'));
  h.appInfo = h.make([l.zh], undefined, { components: [engineOf('a.engine', []), KEYS] });
  await h.start();
  await settle();
  await h.engine('a.engine', { inputs, update: null });
  await h.engine('a.engine', { inputs: [], update: null });
  await h.engine('a.engine', { inputs, update: null });
  assert.deepEqual(h.last.packs.map(p => p.id), ['test.zh']);
  assert.deepEqual(skipped(), ['a.engine skipped: no keyboard layout in requires']);
  // 清单写明布局名后列出；所用布局停用后语言随之移除，并再次记录
  await h.info([l.zh], undefined, { components: [engineOf('a.engine', ['full-keys']), KEYS] });
  assert.deepEqual(h.last.packs.map(p => [p.id, p.layout]), [['test.zh', 'test.keys'], ['a.engine:pinyin', 'test.keys']]);
  await h.info([l.zh], undefined, { components: [engineOf('a.engine', ['full-keys']), layout('test.keys', ['full-keys'], false), layout('test.wide', ['full-keys'])] });
  assert.deepEqual(h.last.packs.map(p => [p.id, p.layout]), [['test.zh', 'test.wide'], ['a.engine:pinyin', 'test.wide']]);
  await h.info([l.zh], undefined, { components: [engineOf('a.engine', ['full-keys']), layout('test.keys', ['t9-keys'])] });
  assert.deepEqual(h.last.packs.map(p => p.id), []);
  assert.equal(skipped().filter(line => line.startsWith('a.engine')).length, 2);
});

test('输入法组件：首次读取外接输入引擎的提供方时，其状态中已有的变化不予采用；提供方重新登记后结果序号重新计数', async t => {
  const h = new Host(t);
  const l = langs(h);
  const inputs = [{ id: 'pinyin', name: '外接拼音', short: '外', lang: 'zh-Hans' }];
  const result = (revision: number, patch: object = {}): object => (
    { revision, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '', ...patch });
  h.appInfo = h.make([l.zh], undefined, { components: [engineOf('a.engine', ['full-keys']), KEYS] });
  await h.start();
  await settle();
  await h.engine('a.engine', { inputs, update: null });
  await h.act({ kind: 'lang', lang: 'a.engine:pinyin' });
  h.engineReply = result(500, { composition: 'ni', compositionCaret: 2 });
  await h.act({ kind: 'key', code: 'KeyN', shift: false });
  assert.equal(h.last.composition, 'ni');
  // 提供方不可用后恢复，状态中包含先前的变化：当前语言切回该提供方的语言，该变化不予采用
  await h.engine(null);
  assert.equal(h.last.lang, 'test.zh');
  await h.engine('a.engine', { inputs, update: { ...result(3, { commit: '旧' }), input: 'pinyin' } });
  assert.deepEqual([h.last.lang, h.last.text], ['a.engine:pinyin', '']);
  // 序号重新计数：小于 500 的结果正常采用，新于首次读取的变化正常采用
  h.engineReply = result(4, { composition: 'n', compositionCaret: 1 });
  await h.act({ kind: 'key', code: 'KeyN', shift: false });
  assert.equal(h.last.composition, 'n');
  await h.engine('a.engine', { inputs, update: { ...result(5, { commit: '新' }), input: 'pinyin' } });
  assert.deepEqual([h.last.text, h.last.composition], ['新', '']);
});

test('输入法组件：启动时已有外接输入引擎的提供方：状态中已有的变化不予采用，之后的第一次变化正常采用', async t => {
  const h = new Host(t);
  const inputs = [{ id: 'pinyin', name: '外接拼音', short: '外', lang: 'zh-Hans' }];
  const update = (revision: number, commit: string): object => (
    { input: 'pinyin', revision, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit });
  h.appInfo = h.make([], undefined, { components: [engineOf('a.engine', ['full-keys']), KEYS] });
  await h.engine('a.engine', { inputs, update: update(3, '旧') });
  await h.start();
  assert.deepEqual([h.last.lang, h.last.text], ['a.engine:pinyin', '']);
  await h.engine('a.engine', { inputs, update: update(4, '新') });
  assert.equal(h.last.text, '新');
});

test('输入法组件：外接输入引擎的语言因布局停用而移除时，提供方仍在用：结束它的会话，未完成的输入被丢弃', async t => {
  const h = new Host(t);
  const l = langs(h);
  const nine = h.lang('test.nine', { schema: 'clover' }, {}, ['t9-keys']);
  const inputs = [{ id: 'pinyin', name: '外接拼音', short: '外', lang: 'zh-Hans' }];
  // 两个全键盘布局，选用的是 test.keys：停用它之后 test.wide 仍开着，但不提供 full-keys
  const using = (on: boolean): Partial<AppInfo> => ({
    components: [engineOf('a.engine', ['full-keys']), layout('test.keys', ['full-keys'], on), layout('test.wide', ['full-keys'], true, []), layout('test.nine-keys', ['t9-keys'])],
  });
  h.appInfo = h.make([l.zh, nine], undefined, using(true));
  await h.start();
  await h.engine('a.engine', { inputs, update: null });
  await h.act({ kind: 'lang', lang: 'a.engine:pinyin' });
  h.engineReply = { revision: 1, handled: true, composition: 'ni', compositionCaret: 2, candidates: [], next: null, commit: '' };
  await h.act({ kind: 'key', code: 'KeyN', shift: false });
  assert.equal(h.last.composition, 'ni');
  h.engineReply = { revision: 2, handled: true, composition: '', compositionCaret: 0, candidates: [], next: null, commit: '' };
  const calls = h.engineCalls.length;
  await h.info([l.zh, nine], undefined, using(false));
  assert.deepEqual(h.engineCalls.slice(calls), [['a.engine', 'reset']]);
  assert.deepEqual([h.last.packs.map(p => p.id), h.last.lang, h.last.composition], [['test.nine'], 'test.nine', '']);
});

test('输入法组件：主窗口发来的个人词库操作交给个人词库的管理，结果随语言信息发布；rime 无法使用时原因为尚未就绪', async t => {
  const h = new Host(t);
  await h.start();
  await settle();
  const told = h.langsSent.length;
  await h.emit(WORDS, { op: 'load' });
  await until(() => h.langsSent.at(-1)?.words.error === 'notReady', '个人词库的操作结束');
  assert.deepEqual(h.langsSent.slice(told).map(x => x.words), [{ ...NO_WORDS, busy: true }, { ...NO_WORDS, error: 'notReady' }]);
  await h.emit(WORDS, { op: 'nope' });
  await h.emit(WORDS, 'load');
  assert.equal(h.langsSent.length, told + 2);
});

test('输入法组件：读取已保存的设置和搜狗词条数，加载时发布语言信息；主窗口修改模式、导入搜狗词库', async t => {
  const h = new Host(t);
  const l = langs(h);
  h.store.set('settings', { lang: 'test.ja', modes: { 'test.en': 'letter' }, autoSend: true, showTyping: 'no' });
  h.store.set('sogouWords', 12);
  h.appInfo = h.make([l.zh, l.en, l.ja]);
  await h.start();
  await settle();
  assert.equal(h.last.lang, 'test.ja');
  assert.deepEqual([h.last.settings.autoSend, h.last.settings.showTyping], [true, true]);
  assert.deepEqual(h.langsSent.map(x => [x.modes, x.sogou]), [[{ 'test.en': 'letter' }, { words: 12, importing: false, error: null }]]);

  await h.emit(MODE, { id: 'test.ja', mode: 'hiragana' });
  assert.equal(h.last.mode.id, 'hiragana');
  assert.deepEqual(h.last.settings.modes, { 'test.en': 'letter', 'test.ja': 'hiragana' });
  assert.deepEqual(h.store.get('settings'), h.last.settings);
  assert.deepEqual(h.langsSent.at(-1)?.modes, { 'test.en': 'letter', 'test.ja': 'hiragana' });

  // 格式不对的不处理
  const told = h.langsSent.length;
  await h.emit(MODE, { id: 'test.ja' });
  await h.emit(MODE, { id: 1, mode: 'kanji' });
  await h.emit(MODE, 'kanji');
  assert.equal(h.langsSent.length, told);
  assert.equal(h.last.mode.id, 'hiragana');

  // 导入开始和结束时各发布一次，条数不变；进行中再次请求的不处理
  void h.emit(SOGOU);
  await h.emit(SOGOU);
  const failed = { words: 12, importing: false, error: '输入法尚未就绪' };
  assert.deepEqual(h.langsSent.slice(told).map(x => x.sogou), [{ words: 12, importing: true, error: null }, failed]);
  // 结束后能再次导入，失败的原因在开始时清除
  await h.emit(SOGOU);
  assert.deepEqual(h.langsSent.slice(told + 2).map(x => x.sogou), [{ words: 12, importing: true, error: null }, failed]);
});

test('输入法组件：前序操作未完成时连续修改两种语言的模式，两项均被保存', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.zh, l.en, l.ja]);
  let paste = (_text: string): void => undefined;
  h.clipboard = () => new Promise(resolve => { paste = resolve; });
  const pasted = h.act({ kind: 'paste' });
  await settle();
  await h.emit(MODE, { id: 'test.zh', mode: 'traditional' });
  await h.emit(MODE, { id: 'test.ja', mode: 'hiragana' });
  assert.deepEqual(h.last.settings.modes, {});
  paste('x');
  await pasted;
  await settle();
  assert.equal(h.last.text, 'x');
  assert.equal(h.last.mode.id, 'traditional');
  assert.deepEqual(h.last.settings.modes, { 'test.zh': 'traditional', 'test.ja': 'hiragana' });
  assert.deepEqual(h.store.get('settings'), h.last.settings);
  assert.deepEqual(h.langsSent.at(-1)?.modes, { 'test.zh': 'traditional', 'test.ja': 'hiragana' });
});

test('输入法组件：登记成远程服务 keyboard 的提供方，每次的状态经它发布', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  assert.deepEqual(h.servedNames, ['keyboard']);
  await h.info([l.zh, l.en], undefined, { locale: 'en' });
  const pushed = h.states.length;
  await h.act({ kind: 'text', text: 'a' });
  assert.equal(h.states.length, pushed + 1);
  assert.equal(h.last.text, 'a');
  assert.equal(h.last.uiLang, 'en');
});

test('输入法组件：输入框为空时按下的退格、方向键写入发布状态的 idleKey，不向总线发送', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.zh, l.en]);
  assert.equal(h.last.idleKey, null);
  const sent = h.sent.length;
  await h.act({ kind: 'key', code: 'Backspace', shift: false });
  assert.deepEqual(h.last.idleKey, { seq: 1, key: 'Backspace', repeat: false });
  await h.act({ kind: 'key', code: 'ArrowLeft', shift: false, repeat: true });
  assert.deepEqual(h.last.idleKey, { seq: 2, key: 'ArrowLeft', repeat: true });
  await h.act({ kind: 'text', text: 'a' });
  await h.act({ kind: 'key', code: 'ArrowLeft', shift: false });
  assert.deepEqual([h.last.caret, h.last.idleKey], [0, { seq: 2, key: 'ArrowLeft', repeat: true }]);
  assert.equal(h.sent.length, sent);
});

test('输入法组件：发送、「正在输入」、清除发给远程服务 output 中支持该操作的提供方，翻译和语音输入的开关经由 translation、dictation；发送目标的开关、剪贴板经由 ctx.app', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.en], undefined, { components: [other('a.out', 'output'), other('b.out', 'output'), other('a.asr', 'dictation'), other('a.win', 'window')] });
  await h.outputs([['a.out', { live: true, typing: true, clear: true }], ['b.out', {}]]);
  await h.dictation('a.asr');
  await h.act({ kind: 'lang', lang: 'test.en', mode: 'letter' });
  h.done.length = 0;

  // 打字：让能显示的发送目标显示「正在输入」；发送：译文由翻译提供，所有发送目标均接收
  await h.act({ kind: 'key', code: 'KeyH', shift: false });
  await h.act({ kind: 'send' });
  await settle();
  assert.deepEqual(h.done, ['typing a.out true', 'translate h', 'send a.out h|<h>|true', 'send b.out h|<h>|true']);
  assert.equal(h.last.text, '');

  // 清除只发给能清除的；语音输入按钮交给语音输入的提供方
  h.done.length = 0;
  await h.act({ kind: 'clearOutputs' });
  await h.act({ kind: 'dictate' });
  await h.act({ kind: 'dictate' });
  assert.deepEqual(h.done, ['clear a.out', 'dictation start', 'dictation stop']);

  // 无翻译提供方时：译文与原文相同
  h.done.length = 0;
  await h.noTranslation();
  await h.act({ kind: 'key', code: 'KeyI', shift: false });
  await h.act({ kind: 'send' });
  await settle();
  assert.deepEqual(h.done.filter(d => d.startsWith('send')), ['send a.out i|i|true', 'send b.out i|i|true']);

  // 开关发送目标：仅对应用信息中已安装的发送目标执行，忽略其他组件和未安装的 id
  h.done.length = 0;
  await h.act({ kind: 'output', id: 'a.out', on: false });
  await h.act({ kind: 'output', id: 'a.asr', on: false });
  await h.act({ kind: 'output', id: 'a.win', on: false });
  await h.act({ kind: 'output', id: 'test.en', on: false });
  await h.act({ kind: 'output', id: 'x.none', on: true });
  assert.deepEqual(h.done, ['setOn a.out false']);

  // 复制写进系统剪贴板，粘贴从它读
  h.done.length = 0;
  await h.act({ kind: 'text', text: 'hi' });
  await h.act({ kind: 'copy' });
  h.clipboard = () => Promise.resolve(' there');
  await h.act({ kind: 'paste' });
  assert.deepEqual(h.done.filter(d => d.startsWith('copy')), ['copy hi']);
  assert.equal(h.last.text, 'hi there');
});

test('输入法组件：远程服务的 act 和 insert 收窄后交给键盘流程，格式错误的舍弃', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.zh, l.ko], ['test.ko']);
  await h.act({ kind: 'key', code: 'KeyR', shift: false });
  assert.equal(h.last.composition, 'ㄱ');
  await h.remote().insert(from('a.other'), '1');
  assert.equal(h.last.text, 'ㄱ1');
  const pushed = h.states.length;
  assert.equal(h.act({ kind: 'key', code: 'F1', shift: false }), undefined);
  assert.equal(h.act('send'), undefined);
  assert.equal(h.remote().act(PAGE), undefined);
  assert.equal(h.remote().insert(PAGE, { text: 'x' }), undefined);
  assert.equal(h.remote().insert(PAGE), undefined);
  await settle();
  assert.equal(h.states.length, pushed);
});

test('输入法组件：远程服务的识别结果和语音输入结束仅接受生效的语音输入提供方(由 dictation 指定)发出的；提供方不可用时视为语音输入已结束', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  // 应用信息里排在前面的是 b.asr，通道说生效的是 a.asr：以通道说的为准
  await h.info([l.en], undefined, { components: [other('b.asr', 'dictation'), other('a.asr', 'dictation')] });
  await h.dictation('a.asr');
  await h.act({ kind: 'lang', lang: 'test.en', mode: 'letter' });
  await h.act({ kind: 'dictate' });
  assert.equal(h.last.dictating, true);

  // 其他组件、未生效的提供者、键盘面板页面、媒体页面发出的均不接受
  const pushed = h.states.length;
  h.remote().dictated(from('a.other'), 'no', true);
  h.remote().dictated(from('b.asr'), 'no', true);
  h.remote().dictationEnded(from('b.asr'));
  h.remote().dictated(PAGE, 'no', true);
  h.remote().dictated({ component: 'a.asr', where: 'media' }, 'no', true);
  h.remote().dictationEnded(from('a.other'));
  h.remote().dictationEnded(PAGE);
  await settle();
  assert.equal(h.states.length, pushed);
  assert.equal(h.last.dictating, true);

  // 生效的提供方发的：没说完的只显示，说完的插入；文字非字符串的舍弃，final 不为 true 的视为未完成的句子
  h.remote().dictated(from('a.asr'), 'hel', false);
  await settle();
  assert.deepEqual([h.last.dictation, h.last.text], ['hel', '']);
  h.remote().dictated(from('a.asr'), 'hello', 'yes');
  await settle();
  assert.deepEqual([h.last.dictation, h.last.text], ['hello', '']);
  const before = h.states.length;
  h.remote().dictated(from('a.asr'), 5, true);
  await settle();
  assert.equal(h.states.length, before);
  h.remote().dictated(from('a.asr'), 'hello', true);
  await settle();
  assert.deepEqual([h.last.dictation, h.last.text], ['', 'hello']);

  // 其发出的语音输入结束：接受
  h.remote().dictationEnded(from('a.asr'));
  await settle();
  assert.equal(h.last.dictating, false);

  // 语音输入提供方不可用：视为语音输入已结束，键盘上不再提供语音输入；此后其发出的调用不再接受
  await h.act({ kind: 'dictate' });
  assert.equal(h.last.dictating, true);
  await h.dictation(null);
  assert.deepEqual([h.last.dictating, h.last.canDictate], [false, false]);
  const after = h.states.length;
  h.remote().dictated(from('a.asr'), 'late', true);
  h.remote().dictated({ component: '', where: 'media' }, 'late', true);
  await settle();
  assert.equal(h.states.length, after);
});

test('输入法组件：生效的语音输入提供方变更时才视为语音输入结束，同一提供方再次发布状态不视为结束；变更后仅接受新提供方的调用', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.en]);
  await h.dictation('a.asr');
  await h.act({ kind: 'lang', lang: 'test.en', mode: 'letter' });
  await h.act({ kind: 'dictate' });
  assert.equal(h.last.dictating, true);

  // 同一提供方再次发布：语音输入继续，其结果正常接受
  await h.dictation('a.asr');
  await h.dictation('a.asr');
  assert.deepEqual([h.last.dictating, h.last.canDictate], [true, true]);
  h.remote().dictated(from('a.asr'), 'one', true);
  await settle();
  assert.equal(h.last.text, 'one');

  // 切换为另一提供方(双方状态均非 null)：视为结束；不接受原提供方的调用，接受新提供方的调用
  await h.dictation('b.asr');
  assert.deepEqual([h.last.dictating, h.last.canDictate], [false, true]);
  await h.act({ kind: 'dictate' });
  h.remote().dictated(from('a.asr'), 'no', true);
  h.remote().dictationEnded(from('a.asr'));
  await settle();
  assert.deepEqual([h.last.dictating, h.last.text], [true, 'one']);
  h.remote().dictated(from('b.asr'), 'two', true);
  await settle();
  assert.equal(h.last.text, 'onetwo');

  // 新提供方已登记但尚未发布(状态为 null，提供方已变更)：视为结束，键盘上不再提供语音输入；其随后发布状态不视为结束
  await h.dictation('c.asr', false);
  assert.deepEqual([h.last.dictating, h.last.canDictate], [false, false]);
  await h.dictation('c.asr');
  await h.act({ kind: 'dictate' });
  await h.dictation('c.asr');
  assert.deepEqual([h.last.dictating, h.last.canDictate], [true, true]);
});

test('输入法组件：按住说话把 hold 交给提供方；提供方写明会告知结果到齐时，停止后保留这一次到 dictationSettled，仅接受该提供方发出的；收音期间它每帧发布的状态不推键盘状态', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.en]);
  await h.dictation('a.asr', true, { waits: true });
  await h.act({ kind: 'lang', lang: 'test.en', mode: 'letter' });
  h.done.length = 0;
  await h.act({ kind: 'dictateHold', on: true });
  assert.deepEqual([h.last.dictating, h.last.dictationRun], [true, { hold: true, said: '', waiting: false }]);

  // 同一提供方发布音量：键盘状态不重新发布
  const pushed = h.states.length;
  await h.dictation('a.asr', true, { waits: true, level: 0.5 });
  await h.dictation('a.asr', true, { waits: true, level: 0.1, ending: { left: 800, span: 1500 } });
  assert.equal(h.states.length, pushed);

  h.remote().dictated(from('a.asr'), 'one', true);
  await settle();
  await h.act({ kind: 'dictateHold', on: false });
  assert.deepEqual(h.done, ['dictation start hold', 'dictation stop']);
  assert.deepEqual([h.last.dictating, h.last.dictationRun], [false, { hold: true, said: 'one', waiting: true }]);
  h.remote().dictationSettled(from('b.asr'));
  h.remote().dictationSettled(PAGE);
  await settle();
  assert.equal(h.last.dictationRun?.waiting, true);
  h.remote().dictated(from('a.asr'), ' two', true);
  h.remote().dictationSettled(from('a.asr'));
  await settle();
  assert.deepEqual([h.last.dictationRun, h.last.text], [null, 'one two']);

  // 等待结果期间提供方不再可用：这一次随即结束
  await h.act({ kind: 'dictate' });
  await h.act({ kind: 'dictate' });
  assert.deepEqual(h.last.dictationRun, { hold: false, said: '', waiting: true });
  await h.dictation(null);
  assert.deepEqual([h.last.dictationRun, h.last.canDictate], [null, false]);
});

test('输入法组件：卸载时正在语音输入就让它的提供方停下', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.en]);
  await h.dictation('a.asr');
  await h.act({ kind: 'dictate' });
  h.done.length = 0;
  await h.unload();
  assert.deepEqual(h.done, ['dictation stop']);

  const idle = new Host(t);
  await idle.start();
  await idle.dictation('a.asr');
  idle.done.length = 0;
  await idle.unload();
  assert.deepEqual(idle.done, []);
});

test('输入法组件：发送目标发布的状态收窄后才用——未发布或非对象的状态不视为可用，三项仅接受 true；打字、发送、清除都不出错', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.en]);
  await h.act({ kind: 'lang', lang: 'test.en', mode: 'letter' });
  // 登记了还没发布(null)、发布了 undefined、数字、字符串、数组；值不是 true 的项；只有 clear 是 true 的
  await h.rawOutputs([
    ['a.null', null], ['a.undef', undefined], ['a.num', 5], ['a.text', 'live'], ['a.list', [true]],
    ['b.loose', { live: 'yes', typing: 1, clear: {} }],
    ['c.clear', { clear: true }],
  ]);
  h.done.length = 0;
  h.logs.length = 0;
  await h.act({ kind: 'key', code: 'KeyH', shift: false });
  await h.act({ kind: 'send' });
  await settle();
  await h.act({ kind: 'clearOutputs' });
  // 状态是对象的两个收到发送；「正在输入」谁都不显示；清除只发给 clear 是 true 的
  assert.deepEqual(h.done, ['translate h', 'send b.loose h|<h>|true', 'send c.clear h|<h>|true', 'clear c.clear']);
  assert.deepEqual(h.logs.filter(line => /fail|error/i.test(line)), []);

  // 无可用的发送目标：发送不投递到任何目标，输入框照常清空
  await h.rawOutputs([['a.null', null], ['a.undef', undefined]]);
  h.done.length = 0;
  await h.act({ kind: 'key', code: 'KeyI', shift: false });
  await h.act({ kind: 'send' });
  await settle();
  assert.deepEqual(h.done, ['translate i']);
  assert.equal(h.last.text, '');
});

test('输入法组件：自动送出和 PIN 的实时内容只发给收实时内容(live)的发送目标；一个都没有时不发', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.en]);
  await h.act({ kind: 'lang', lang: 'test.en', mode: 'letter' });
  await h.outputs([['a.out', { live: true }], ['b.out', {}], ['c.out', { live: true }]]);
  await h.act({ kind: 'settings', patch: { showTyping: false, autoSend: true } });
  h.done.length = 0;

  // 自动送出：文字停下 1.5 秒后只发给 a.out、c.out
  await h.act({ kind: 'key', code: 'KeyH', shift: false });
  t.mock.timers.tick(1500);
  await settle();
  assert.deepEqual(h.done, ['translate h', 'send a.out h|<h>|true', 'send c.out h|<h>|true']);

  // PIN：开启时立即发送一次，同样仅发给接收实时内容的发送目标
  h.done.length = 0;
  await h.act({ kind: 'settings', patch: { autoSend: false, pinMessage: true } });
  await settle();
  assert.deepEqual(h.done, ['translate h', 'send a.out h|<h>|false', 'send c.out h|<h>|false']);

  // 手动发送：三个发送目标均接收
  h.done.length = 0;
  await h.act({ kind: 'send' });
  await settle();
  assert.deepEqual(h.done.filter(d => d.startsWith('send')), ['send a.out h|<h>|true', 'send b.out h|<h>|true', 'send c.out h|<h>|true']);

  // 没有收实时内容的发送目标：到了时间也不发
  await h.outputs([['b.out', {}]]);
  h.done.length = 0;
  t.mock.timers.tick(2000);
  await settle();
  await h.act({ kind: 'settings', patch: { autoSend: true } });
  await h.act({ kind: 'key', code: 'KeyI', shift: false });
  t.mock.timers.tick(4000);
  await settle();
  assert.deepEqual(h.done, []);
});

test('输入法组件：翻译提供方返回非文字或调用失败时用原文发送，并记录一条警告', async t => {
  const h = new Host(t);
  const l = langs(h);
  await h.start();
  await h.info([l.en]);
  await h.act({ kind: 'lang', lang: 'test.en', mode: 'letter' });
  await h.outputs([['a.out', {}]]);
  const sends = (): string[] => h.done.filter(d => d.startsWith('send'));
  const failures = (): string[] => h.logs.filter(line => line.startsWith('translate failed'));
  const send = async (code: 'KeyA' | 'KeyB' | 'KeyC' | 'KeyD'): Promise<void> => {
    await h.act({ kind: 'key', code, shift: false });
    await h.act({ kind: 'send' });
    await settle();
  };

  h.translate = () => undefined;
  await send('KeyA');
  h.translate = () => ({ translation: 'A' });
  await send('KeyB');
  h.translate = () => 5;
  await send('KeyC');
  h.translate = () => Promise.reject(new Error('调用 translation.translate 超时'));
  await send('KeyD');
  assert.deepEqual(sends(), ['send a.out a|a|true', 'send a.out b|b|true', 'send a.out c|c|true', 'send a.out d|d|true']);
  assert.deepEqual(failures(), [
    'translate failed: translation returned something other than text',
    'translate failed: translation returned something other than text',
    'translate failed: translation returned something other than text',
    'translate failed: 调用 translation.translate 超时',
  ]);
});

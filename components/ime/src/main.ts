// 输入法组件(独立进程)：键盘引擎——rime(工作线程)、韩文、搜狗词库、语言文件同步，加上输入框、候选、发送、自动送出、PIN、
// 翻译、语音输入这条流程。状态经远程服务 keyboard 发布，并经由它接收键盘面板部件和其他组件发来的操作及识别结果(收窄在 served.ts)。
// 发送目标、语音输入、翻译、外接输入引擎是本组件规定的四个远程服务(output、dictation、translation、keyboard-engine，约定在 SDK 的 keyboard.ts)，
// 由别的组件实现：output 的全部提供方都用(ctx.relay.every)，其余三个仅使用生效的提供方。外接输入引擎给的语言和语言组件的排在同一个语言列表里。
// 界面语言、语言组件、装着哪些发送目标读应用信息(ctx.app)，开关发送目标的组件和剪贴板走 ctx.app。
// rime 用户目录是数据文件夹的 rime/；引擎和内置词库在程序目录的 vendor/rime。键盘设置、搜狗导入的条数存在本组件的数据里。
// 主窗口部分(window.ts)读 ctx.state 发布的语言信息，经总线改模式、导入搜狗词库。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppInfo, KeyboardSettings, MainContext, OutputState } from '@konkon-lab/foxpanel-sdk';
import { errorText, isObject } from '../../_shared/util.ts';
import type { KoffiSetup } from '../../_shared/worker-koffi.ts';
import { workerLink } from '../../_shared/worker-link.ts';
import { MODE, NO_WORDS, SOGOU, WORDS, WORDS_DIR, type LangsInfo, type SogouState } from './channels.ts';
import { ImeClient } from './client.ts';
import { readEngineState } from './external.ts';
import { isProviderOf, PINYIN_SCHEMA, requiredOf, type LayoutOffer } from './imepack.ts';
import { KeyboardService } from './keyboard.ts';
import { LangList } from './lang-list.ts';
import { LangFiles, writeIfChanged } from './langs.ts';
import { Predictor } from './predict.ts';
import { RIME_FILES } from './rime-files.ts';
import { keyboardCalls } from './served.ts';
import { normalizeKeyboard } from './settings.ts';
import { WordBook } from './word-book.ts';

// 本组件数据里的键
const SETTINGS = 'settings';        // 键盘设置
const SOGOU_WORDS = 'sogouWords';   // 已导入的搜狗词条数

// 一个发送目标发布的状态收窄：不是对象的(还没发布、发布的不合约定)为 null，三项仅在值为 true 时视为支持
function readOutputState(raw: unknown): OutputState | null {
  if (!isObject(raw)) return null;
  return { live: raw['live'] === true, typing: raw['typing'] === true, clear: raw['clear'] === true };
}

// 应用信息里装着的发送目标：清单 provides 里有 output 的组件，按组件顺序
const outputsIn = (components: AppInfo['components']): AppInfo['components'] => components.filter(c => isProviderOf(c.manifest, 'output'));

export default {
  name: 'yanuo.ime',
  async apply(ctx: MainContext) {
    const log: MainContext['log'] = (text, level) => ctx.log(text, level);
    const vendor = path.join(ctx.appDir, 'vendor', 'rime');
    const rimeRoot = path.join(ctx.dataDir, 'rime');
    const rimePaths = {
      dll: path.join(vendor, 'rime.dll'), shared: `${path.join(vendor, 'data')}${path.sep}`, user: path.join(rimeRoot, 'data'),
      prebuilt: path.join(rimeRoot, 'prebuilt'), staging: path.join(rimeRoot, 'build'),
    };
    for (const p of [rimePaths.user, rimePaths.prebuilt, rimePaths.staging]) fs.mkdirSync(p, { recursive: true });
    for (const [file, text] of Object.entries(RIME_FILES)) writeIfChanged(path.join(rimePaths.user, file), text);
    const files = new LangFiles({ user: rimePaths.user, shared: rimePaths.shared, record: path.join(rimeRoot, 'lang-files.json') }, Object.keys(RIME_FILES));

    // 键盘设置和搜狗词条数：存在本组件的数据里
    let settings: KeyboardSettings = normalizeKeyboard(await ctx.storage.get(SETTINGS));
    const storedWords = await ctx.storage.get(SOGOU_WORDS);
    let sogou: SogouState = { words: typeof storedWords === 'number' && Number.isFinite(storedWords) ? storedWords : 0, importing: false, error: null };
    const save = (patch: Partial<KeyboardSettings>): void => {
      settings = normalizeKeyboard(patch, settings);
      void ctx.storage.set(SETTINGS, settings);
      announce();
    };

    // 应用信息里键盘用到的几项：界面语言、已安装的组件(从中识别发送目标)；语言组件和键盘布局交给 langs
    let info: Pick<AppInfo, 'locale' | 'components'> = ctx.app.info;
    const outputs = ctx.relay.every('output');
    const dictation = ctx.relay.use('dictation');
    const translation = ctx.relay.use('translation');
    const engine = ctx.relay.use('keyboard-engine');
    // 登记了的发送目标里状态满足 want 的组件 id；状态是别的组件发布的，收窄后才看
    const outputsWith = (want: (state: OutputState) => boolean): string[] => outputs.list.flatMap(o => {
      const state = readOutputState(o.state);
      return state && want(state) ? [o.component] : [];
    });
    const langs = new LangList(text => log(text, 'error'));
    const predictor = new Predictor(file => fs.promises.readFile(path.join(vendor, 'predict', file)), log);

    // 发布给主窗口部分：全部语言的方案和模式、当前各语言的模式、搜狗词库的导入情况
    function announce(): void {
      ctx.state.set({
        langs: langs.installed.map(p => ({ id: p.id, pinyin: files.dictionary(p.schema) === PINYIN_SCHEMA, modes: p.modes.map(m => ({ id: m.id, label: m.label })) })),
        modes: settings.modes,
        sogou,
        words,
      } satisfies LangsInfo);
    }

    // 个人词库：拼音的 rime 用户词库，导出、导入的文件在数据文件夹的 rime/words
    let words = NO_WORDS;
    const book = new WordBook({
      exportTo: file => kb.exportWords(file),
      importFrom: file => kb.importWords(file),
      staging: rimePaths.staging,
      dir: path.join(ctx.dataDir, ...WORDS_DIR.split('/')),
      dictFile: path.join(vendor, 'data', 'clover.base.dict.yaml'),
      now: () => new Date(),
      publish: state => {
        words = state;
        announce();
      },
      log,
    });
    ctx.effect(() => ctx.bus.on(WORDS, op => book.act(op)));

    // 导入搜狗词库：开始和结束时各发布一次；进行中的不重复导入
    async function importSogou(): Promise<void> {
      if (sogou.importing) return;
      sogou = { ...sogou, importing: true, error: null };
      announce();
      const result = await kb.importSogou().catch((e: unknown) => ({ ok: false as const, error: errorText(e) }));
      if (result.ok) void ctx.storage.set(SOGOU_WORDS, result.count);
      sogou = result.ok ? { words: result.count, importing: false, error: null } : { ...sogou, importing: false, error: result.error };
      announce();
    }
    ctx.effect(() => ctx.bus.on(MODE, v => {
      if (isObject(v) && typeof v['id'] === 'string' && typeof v['mode'] === 'string') kb.setMode(v['id'], v['mode']);
    }));
    ctx.effect(() => ctx.bus.on(SOGOU, () => void importSogou()));
    const kb = new KeyboardService({
      settings: () => settings,
      save,
      output: (p, live) => { for (const id of outputsWith(state => !live || state.live)) outputs.tell(id, 'send', p); },
      hasLive: () => outputsWith(state => state.live).length > 0,
      hasTyping: () => outputsWith(state => state.typing).length > 0,
      typing: on => { for (const id of outputsWith(state => state.typing)) outputs.tell(id, 'typing', on); },
      clearOutputs: () => { for (const id of outputsWith(state => state.clear)) outputs.tell(id, 'clear'); },
      setOutput: (id, on) => ctx.app.setOn(id, on),
      outputs: () => outputsIn(info.components).map(({ id, name, on }) => ({ id, name, on })),
      // 没有翻译的提供方时原样返回；提供方返回的结果不是文字时视为失败
      translate: async text => {
        if (translation.state === null) return text;
        const translated: unknown = await translation.call('translate', text);
        if (typeof translated !== 'string') throw new Error('translation returned something other than text');
        return translated;
      },
      dictate: (on, hold) => (on ? dictation.tell('start', hold) : dictation.tell('stop')),
      canDictate: () => dictation.state !== null,
      // 提供方发布的状态是别的组件给的：仅在 waits 为 true 时等待它告知结果到齐
      dictationWaits: () => isObject(dictation.state) && dictation.state['waits'] === true,
      clipboard: ctx.app.clipboard,
      broadcast: state => serving.publish(state),
      log,
      // 将 koffi 模块地址传给工作线程：工作线程在数据文件夹中无法找到程序自带的 koffi
      ime: new ImeClient(workerLink(fileURLToPath(new URL('./worker.js', import.meta.url)), { koffi: import.meta.resolve('koffi') } satisfies KoffiSetup), log),
      engine,
      rimePaths,
      predict: (table, text) => predictor.next(table, text),
      hanjaFile: path.join(vendor, 'hanja.txt'),
      packs: () => langs.packs,
      uiLang: () => info.locale,
    });

    // 远程服务 keyboard：键盘面板里的部件和别的组件读状态、发操作；识别结果仅接受生效的语音输入提供方(通道提供的 dictation.provider)发送的
    const serving = ctx.relay.serve('keyboard', keyboardCalls(kb, () => dictation.provider));

    // 发送目标的名单或各自的能力变化时同步更新键盘状态
    ctx.effect(() => outputs.watch(() => kb.refresh()));
    // 生效的语音输入提供方变更或不再可用时，正在进行和等待结果的语音输入均结束；同一提供方再次发布状态(收音期间每帧发布音量)不视为变更。
    // 提供方或语音输入的可用状态变化时才更新键盘状态
    let dictationFrom = dictation.provider;
    let dictationOn = dictation.state !== null;
    ctx.effect(() => dictation.watch(() => {
      const now = dictation.provider;
      const on = dictation.state !== null;
      if (now === dictationFrom && on === dictationOn) return;
      if (now !== dictationFrom || !on) kb.dictationLost();
      dictationFrom = now;
      dictationOn = on;
      kb.refresh();
    }));

    // 外接输入引擎的提供方和它发布的状态(收窄后)：它提供的语言放进语言列表，它自己发生的变化交给键盘流程；返回语言列表是否变化
    const useEngine = (): boolean => {
      const { provider } = engine;
      const state = provider === null ? null : readEngineState(engine.state);
      kb.followEngine(provider, state?.update ?? null);
      return langs.offer(provider, state?.inputs ?? []);
    };

    // 应用信息：键盘用到的几项(界面语言、装着的发送目标、语言组件、在用的布局组件、外接输入引擎组件要的布局)仅在这些项变化时更新，忽略其他组件的启停和顺序；
    // 已装的语言组件变了才把 rime 文件同步进用户目录。返回变化的范围：files = 用户目录也有变化，需要重新部署；这几项均未变化时为 null
    let infoSig = '';
    let installedSig = '';
    const useInfo = (next: AppInfo): { files: boolean } | null => {
      const packs = next.components.filter(c => c.manifest.contributes['keyboard'] !== undefined);
      const engines = next.components.filter(c => isProviderOf(c.manifest, 'keyboard-engine'));
      const installed = packs.map(c => ({ dir: c.dir, manifest: c.manifest }));
      const active = packs.filter(c => c.active).map(c => c.id);
      const layouts = next.components.filter(c => c.manifest.slot === 'layout' && c.active).map((c): LayoutOffer => ({ id: c.id, provides: c.serves }));
      const requires = [...packs, ...engines].map(c => [c.id, requiredOf(c.manifest)] as const);
      const targets = outputsIn(next.components).map(c => [c.id, c.name, c.on]);
      const sig = JSON.stringify([next.locale, targets, installed, active, layouts, requires]);
      if (sig === infoSig) return null;
      infoSig = sig;
      info = next;
      const nextInstalled = JSON.stringify(installed);
      const synced = nextInstalled === installedSig ? null : files.apply(installed, log);
      installedSig = nextInstalled;
      langs.arrange({ installed: synced?.packs ?? langs.installed, active, layouts, requires: new Map(requires) });
      if (synced) announce();
      return { files: synced?.changed ?? false };
    };
    useInfo(ctx.app.info);
    useEngine();
    void kb.deploy();
    ctx.effect(() => engine.watch(() => { if (useEngine()) kb.refresh(); }));
    ctx.effect(() => ctx.app.watch(next => {
      const change = useInfo(next);
      if (change?.files) void kb.deploy();
      else if (change) kb.refresh();
    }));
    // 组件的卸载等到工作线程结束 rime 并退出：重新加载的一次在用户词库关闭之后才打开它
    ctx.effect(() => () => kb.stop());
  },
};

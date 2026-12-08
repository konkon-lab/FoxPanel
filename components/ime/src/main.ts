// 输入法组件(独立进程)：键盘引擎——rime(工作线程)、韩文、搜狗词库、语言文件同步，加上输入框、候选、发送、自动送出、PIN、
// 翻译、语音输入这条流程。状态经远程服务 keyboard 发布，键盘面板里的部件和别的组件发来的操作、识别结果从它收(收窄在 served.ts)。
// 发送目标、语音输入、翻译、外接输入引擎是这个组件定的四个远程服务(output、dictation、translation、keyboard-engine，约定在 SDK 的 keyboard.ts)，
// 由别的组件实现：output 的全部提供方都用(ctx.relay.every)，其余三个用生效的那个。外接输入引擎给的语言和语言组件的排在同一个语言列表里。
// 界面语言、语言组件、装着哪些发送目标读应用信息(ctx.app)，开关发送目标的组件和剪贴板走 ctx.app。
// rime 用户目录是数据文件夹的 rime/；引擎和内置词库在程序目录的 vendor/rime。键盘设置、搜狗导入的条数存在本组件的数据里。
// 主窗口部分(window.ts)经总线要语言列表、改模式、导入搜狗词库。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppInfo, IdleKeyNotice, ImePack, KeyboardEngineState, KeyboardSettings, MainContext, Manifest, OutputState } from '@konkon-lab/foxpanel-sdk';
import { IDLE_KEY } from '../../_shared/keyboard.ts';
import { isObject } from '../../_shared/util.ts';
import { GET, LANGS, MODE, SOGOU, SOGOU_DONE, type LangsInfo } from './channels.ts';
import { ImeClient } from './client.ts';
import { readEngineState } from './external.ts';
import { layoutOf, PINYIN_SCHEMA, type Lang, type LayoutOffer } from './imepack.ts';
import { KeyboardService } from './keyboard.ts';
import { LangFiles, writeIfChanged } from './langs.ts';
import { keyboardCalls } from './served.ts';
import { normalizeKeyboard } from './settings.ts';

// 本组件数据里的键
const SETTINGS = 'settings';        // 键盘设置
const SOGOU_WORDS = 'sogouWords';   // 已导入的搜狗词条数

// rime 用户目录里内置方案的补丁(schema_list 按已装的语言生成)：
// 四叶草关掉 emoji 联想和符号(VRChat 聊天框显示不了 emoji)；jaroomaji 默认用日文模式；easy_en 只留 uniquifier 过滤器(它的 Lua 过滤器需要另装脚本)
const RIME_PATCHES: Readonly<Record<string, string>> = {
  'clover.custom.yaml': 'patch:\n  "switches/@1/reset": 0\n  "switches/@2/reset": 0\n',
  'jaroomaji.custom.yaml': 'patch:\n  "switches/@0/reset": 0\n',
  'easy_en.custom.yaml': 'patch:\n  engine/filters:\n    - uniquifier\n',
};

// 一个发送目标发布的状态收窄：不是对象的(还没发布、发布的不合约定)为 null，三项只有 true 才算能做
function readOutputState(raw: unknown): OutputState | null {
  if (!isObject(raw)) return null;
  return { live: raw['live'] === true, typing: raw['typing'] === true, clear: raw['clear'] === true };
}

// 应用信息里装着的发送目标：清单 provides 里有 output 的组件，按组件顺序
const outputsIn = (components: AppInfo['components']): AppInfo['components'] => components.filter(c => c.manifest.provides?.includes('output'));

// 外接输入引擎的一种语言在语言列表里的 id
const enginePackId = (provider: string, input: string): string => `${provider}:${input}`;

export default {
  name: 'yanuo.ime',
  async apply(ctx: MainContext) {
    const log: MainContext['log'] = (text, level) => ctx.log(text, level);
    const vendor = path.join(ctx.appDir, 'vendor', 'rime');
    const rimeRoot = path.join(ctx.dataDir, 'rime');
    const rimePaths = {
      dll: path.join(vendor, 'rime.dll'), shared: `${path.join(vendor, 'data')}${path.sep}`, user: path.join(rimeRoot, 'data'),
      prebuilt: path.join(rimeRoot, 'prebuilt'), staging: path.join(rimeRoot, 'build'), log: path.join(rimeRoot, 'log'),
    };
    for (const p of [rimePaths.user, rimePaths.prebuilt, rimePaths.staging, rimePaths.log]) fs.mkdirSync(p, { recursive: true });
    for (const [file, text] of Object.entries(RIME_PATCHES)) writeIfChanged(path.join(rimePaths.user, file), text);
    const files = new LangFiles({ user: rimePaths.user, shared: rimePaths.shared, record: path.join(rimeRoot, 'lang-files.json') }, Object.keys(RIME_PATCHES));
    const hasRime = fs.existsSync(rimePaths.dll);
    if (!hasRime) log('missing vendor/rime, run npm run vendor:rime', 'error');

    // 键盘设置和搜狗词条数：存在本组件的数据里
    let settings: KeyboardSettings = normalizeKeyboard(await ctx.storage.get(SETTINGS));
    const storedWords = await ctx.storage.get(SOGOU_WORDS);
    let sogouWords = typeof storedWords === 'number' && Number.isFinite(storedWords) ? storedWords : 0;
    const save = (patch: Partial<KeyboardSettings>): void => {
      settings = normalizeKeyboard(patch, settings);
      void ctx.storage.set(SETTINGS, settings);
      announce();
    };

    // 应用信息里键盘用到的几项：界面语言、装着的组件(发送目标从里面认)；语言组件另外记在 allPacks / packs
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
    let allPacks: Lang[] = [];      // 已装且能用的语言
    let packs: ImePack[] = [];      // 其中开着的、定了键盘布局的，按语言面板顺序
    let enginePacks: ImePack[] = [];   // 外接输入引擎生效的提供方给的语言(定了键盘布局才有)，排在语言组件的后面
    const engineInputs = new Map<string, string>();   // enginePacks 里的语言 id → 提供方那边的语言 id
    let engineSig = '';
    let layouts: LayoutOffer[] = [];   // 在用的布局组件，按组件顺序
    let engineRequires = new Map<string, readonly string[]>();   // 装着的外接输入引擎组件 → 清单 requires
    let installedSig = '';
    const unlaid = new Set<string>();   // 没有键盘布局、已经记过日志的语言和外接输入引擎
    // 语言组件有变：已装的变了才同步进 rime 用户目录(返回用户目录有没有变，变了要重新部署)；开关、顺序、在用的布局只重排 packs。
    // 开着的语言各配上它在清单 requires 里写的键盘布局(layouts = 在用的布局组件)；没写的不加载，记一行错误
    const useLangs = (installed: readonly { dir: string; manifest: Manifest }[], active: readonly string[]): boolean => {
      const sig = JSON.stringify(installed);
      let changed = false;
      if (sig !== installedSig) {
        installedSig = sig;
        ({ packs: allPacks, changed } = files.apply(installed, log));
        announce();
      }
      const requires = new Map(installed.map(c => [c.manifest.id, c.manifest.requires ?? []]));
      packs = active.flatMap(id => allPacks.filter(p => p.id === id)).flatMap((p): ImePack[] => {
        const layout = layoutOf(requires.get(p.id) ?? [], layouts);
        if (layout !== null) {
          unlaid.delete(p.id);
          return [{ ...p, layout }];
        }
        if (!unlaid.has(p.id)) log(`${p.id} skipped: no keyboard layout in requires`, 'error');
        unlaid.add(p.id);
        return [];
      });
      return changed;
    };

    // 外接输入引擎这一刻的提供方和它发布的状态(收窄过)；没有提供方时状态为 null
    const engineNow = (): { provider: string | null; state: KeyboardEngineState | null } => {
      const provider = engine.provider;
      return { provider, state: provider === null ? null : readEngineState(engine.state) };
    };
    // 外接输入引擎的语言：生效的提供方发布的每种各一个，键盘布局照提供方清单 requires 里写的布局名配；
    // 没写的不列出，记一行错误。返回语言列表变了没有
    const useEngine = ({ provider, state }: ReturnType<typeof engineNow>): boolean => {
      const inputs = state?.inputs ?? [];
      const layout = provider === null ? null : layoutOf(engineRequires.get(provider) ?? [], layouts);
      if (provider !== null && layout !== null) {
        unlaid.delete(provider);
      } else if (provider !== null && inputs.length > 0) {
        if (!unlaid.has(provider)) log(`${provider} skipped: no keyboard layout in requires`, 'error');
        unlaid.add(provider);
      }
      engineInputs.clear();
      enginePacks = provider === null || layout === null ? [] : inputs.map((input): ImePack => {
        const id = enginePackId(provider, input.id);
        engineInputs.set(id, input.id);
        return { id, engine: 'external', name: input.name, short: input.short, lang: input.lang, layout, modes: [{ id: 'default', label: input.name }] };
      });
      const sig = JSON.stringify(enginePacks);
      const changed = sig !== engineSig;
      engineSig = sig;
      return changed;
    };

    // 给主窗口部分：全部语言的方案和模式、当前各语言的模式、搜狗词条数
    function announce(): void {
      const langsInfo: LangsInfo = {
        langs: allPacks.map(p => ({ id: p.id, pinyin: p.schema === PINYIN_SCHEMA, modes: p.modes.map(m => ({ id: m.id, label: m.label })) })),
        modes: settings.modes,
        sogouWords,
      };
      ctx.bus.send(LANGS, langsInfo);
    }
    ctx.effect(() => ctx.bus.on(GET, () => announce()));
    ctx.effect(() => ctx.bus.on(MODE, v => {
      if (isObject(v) && typeof v['id'] === 'string' && typeof v['mode'] === 'string') kb.setMode(v['id'], v['mode']);
    }));
    ctx.effect(() => ctx.bus.on(SOGOU, () => {
      void kb.importSogou().then(result => ctx.bus.send(SOGOU_DONE, result));
    }));

    const kb = new KeyboardService({
      settings: () => settings,
      save,
      sogouImported: count => {
        sogouWords = count;
        void ctx.storage.set(SOGOU_WORDS, count);
        announce();
      },
      output: (p, live) => { for (const id of outputsWith(state => !live || state.live)) outputs.tell(id, 'send', p); },
      hasLive: () => outputsWith(state => state.live).length > 0,
      hasTyping: () => outputsWith(state => state.typing).length > 0,
      typing: on => { for (const id of outputsWith(state => state.typing)) outputs.tell(id, 'typing', on); },
      clearOutputs: () => { for (const id of outputsWith(state => state.clear)) outputs.tell(id, 'clear'); },
      idleKey: (key, repeat) => ctx.bus.send(IDLE_KEY, { key, repeat } satisfies IdleKeyNotice),
      setOutput: (id, on) => ctx.app.setOn(id, on),
      outputs: () => outputsIn(info.components).map(({ id, name, on }) => ({ id, name, on })),
      // 没有翻译的提供方时原样返回；提供方交回来的不是文字时按失败算
      translate: async text => {
        if (translation.state === null) return text;
        const translated: unknown = await translation.call('translate', text);
        if (typeof translated !== 'string') throw new Error('translation returned something other than text');
        return translated;
      },
      dictate: on => dictation.tell(on ? 'start' : 'stop'),
      canDictate: () => dictation.state !== null,
      clipboard: ctx.app.clipboard,
      broadcast: state => serving.publish(state),
      log,
      // koffi 模块地址给工作线程：它在数据文件夹里找不到程序自带的那份
      ime: new ImeClient(fileURLToPath(new URL('./worker.js', import.meta.url)), import.meta.resolve('koffi'), log),
      // 外接输入引擎的语言才交给生效的提供方，带上提供方那边的语言 id
      engine: (pack, request) => {
        const input = engineInputs.get(pack);
        if (input === undefined) return Promise.resolve(null);
        switch (request.kind) {
          case 'key': return engine.call('key', input, request.code);
          case 'select': return engine.call('select', input, request.index);
          case 'candidateSlice': return engine.call('candidateSlice', input, request.after, request.limit);
          case 'cancel': return engine.call('cancel', input);
          case 'reset': return engine.call('reset');
        }
      },
      rimePaths,
      hanjaFile: path.join(vendor, 'hanja.txt'),
      packs: () => (enginePacks.length > 0 ? [...packs, ...enginePacks] : packs),
      uiLang: () => info.locale,
    });

    // 远程服务 keyboard：键盘面板里的部件和别的组件读状态、发操作；识别结果只收生效的语音输入提供方(通道给的 dictation.provider)发来的
    const serving = ctx.relay.serve('keyboard', keyboardCalls(kb, () => dictation.provider));

    // 发送目标的名单、各自能做什么变了：键盘状态跟上
    ctx.effect(() => outputs.watch(() => kb.refresh()));
    // 生效的语音输入提供方换了、没了：正在语音输入的算停了；同一个提供方再发布状态不算。有没有语音输入每次都跟上
    let dictationFrom = dictation.provider;
    ctx.effect(() => dictation.watch(() => {
      const now = dictation.provider;
      if (now !== dictationFrom) kb.dictationEnded();
      dictationFrom = now;
      kb.refresh();
    }));

    // 外接输入引擎的提供方、它给的语言变了：语言列表跟上；它自己发生的变化交给键盘流程。
    // 提供方换了(含没了、重新登记)时结果的序号从头记；刚看到一个提供方时它状态里已有的那份变化是之前留下的，只记序号不用
    let engineFrom: string | null = null;
    ctx.effect(() => engine.watch(() => {
      const now = engineNow();
      const update = now.provider === null ? null : now.state?.update ?? null;
      const seen = now.provider !== null && update ? { pack: enginePackId(now.provider, update.input), revision: update.revision } : null;
      const fresh = now.provider !== engineFrom;
      engineFrom = now.provider;
      if (fresh) kb.engineRestarted(seen);
      if (useEngine(now)) kb.refresh();
      if (!fresh && seen && update) kb.engineUpdate(seen.pack, update);
    }));

    // 应用信息：键盘用到的几项(界面语言、装着的发送目标、语言组件、在用的布局组件、外接输入引擎组件要的布局)变了才跟上，别的组件的开关和顺序不管
    let infoSig = '';
    const useInfo = (next: AppInfo): void => {
      const langs = next.components.filter(c => c.manifest.contributes?.['keyboard'] !== undefined);
      const installed = langs.map(c => ({ dir: c.dir, manifest: c.manifest }));
      const active = langs.filter(c => c.active).map(c => c.id);
      const offers = next.components.filter(c => c.manifest.slot === 'layout' && c.active).map((c): LayoutOffer => ({ id: c.id, provides: c.manifest.provides ?? [] }));
      const targets = outputsIn(next.components).map(c => [c.id, c.name, c.on]);
      const engines = next.components.filter(c => c.manifest.provides?.includes('keyboard-engine')).map(c => [c.id, c.manifest.requires ?? []] as const);
      const sig = JSON.stringify([next.locale, targets, installed, active, offers, engines]);
      if (sig === infoSig) return;
      infoSig = sig;
      info = next;
      layouts = offers;
      engineRequires = new Map(engines);
      useEngine(engineNow());
      const redeploy = useLangs(installed, active);
      // 语言列表有了才定当前语言：rime 没启动时启动它(启动时部署，不用另外重新部署)
      if (hasRime && kb.engineState === 'off') void kb.start();
      else if (redeploy) void kb.redeploy();
      else kb.refresh();
    };
    useInfo(ctx.app.info);
    ctx.effect(() => ctx.app.watch(useInfo));
    ctx.effect(() => () => kb.stop());
  },
};

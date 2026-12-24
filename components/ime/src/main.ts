// 输入法组件(独立进程)：键盘引擎——rime(工作线程)、韩文、搜狗词库、语言文件同步，加上输入框、候选、发送、自动送出、PIN、
// 翻译、语音输入这条流程。状态经远程服务 keyboard 发布，并经由它接收键盘面板部件和其他组件发来的操作及识别结果(收窄在 served.ts)。
// 发送目标、语音输入、翻译、外接输入引擎是本组件规定的四个远程服务(output、dictation、translation、keyboard-engine，约定在 SDK 的 keyboard.ts)，
// 由别的组件实现：output 的全部提供方都用(ctx.relay.every)，其余三个仅使用生效的提供方。外接输入引擎给的语言和语言组件的排在同一个语言列表里。
// 界面语言、语言组件、装着哪些发送目标读应用信息(ctx.app)，开关发送目标的组件和剪贴板走 ctx.app。
// rime 用户目录是数据文件夹的 rime/；引擎和内置词库在程序目录的 vendor/rime。键盘设置、搜狗导入的条数存在本组件的数据里。
// 主窗口部分(window.ts)经总线获取语言列表、改模式、导入搜狗词库。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppInfo, ImePack, KeyboardEngineState, KeyboardSettings, MainContext, Manifest, OutputState } from '@konkon-lab/foxpanel-sdk';
import { isObject } from '../../_shared/util.ts';
import type { KoffiSetup } from '../../_shared/worker-koffi.ts';
import { workerLink } from '../../_shared/worker-link.ts';
import { GET, LANGS, MODE, SOGOU, SOGOU_DONE, type LangsInfo } from './channels.ts';
import { ImeClient } from './client.ts';
import { readEngineState } from './external.ts';
import { layoutOf, PINYIN_SCHEMA, requiredOf, type Lang, type LayoutOffer } from './imepack.ts';
import { KeyboardService } from './keyboard.ts';
import { LangFiles, writeIfChanged } from './langs.ts';
import { keyboardCalls } from './served.ts';
import { normalizeKeyboard } from './settings.ts';

// 本组件数据里的键
const SETTINGS = 'settings';        // 键盘设置
const SOGOU_WORDS = 'sogouWords';   // 已导入的搜狗词条数

// rime 用户目录里内置方案的补丁(schema_list 按已装的语言生成)：
// 四叶草关闭 emoji 联想和符号(VRChat 聊天框无法显示 emoji)；jaroomaji 默认用日文模式；easy_en 仅保留 uniquifier 过滤器(它的 Lua 过滤器需要另装脚本)。
// 候选由候选栏翻页，方案不带翻页键：四叶草不带按键绑定，jaroomaji 仅保留两条回车绑定(Enter 上屏假名)
const RIME_PATCHES: Readonly<Record<string, string>> = {
  'clover.custom.yaml': 'patch:\n  "switches/@1/reset": 0\n  "switches/@2/reset": 0\n  key_binder: {}\n',
  'jaroomaji.custom.yaml': 'patch:\n  "switches/@0/reset": 0\n  key_binder:\n    bindings:\n'
    + '      - { when: has_menu, accept: Return, send: Shift+Return }\n      - { when: has_menu, accept: Shift+Return, send: Return }\n',
  'easy_en.custom.yaml': 'patch:\n  engine/filters:\n    - uniquifier\n',
};

// 一个发送目标发布的状态收窄：不是对象的(还没发布、发布的不合约定)为 null，三项仅在值为 true 时视为支持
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

    // 应用信息里键盘用到的几项：界面语言、已安装的组件(从中识别发送目标)；语言组件单独记录于 allPacks / packs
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
    let packs: ImePack[] = [];      // 其中已启用且已确定键盘布局的语言，按语言面板顺序排列
    let enginePacks: ImePack[] = [];   // 外接输入引擎生效提供方提供的语言(仅在确定键盘布局后存在)，排在语言组件之后
    const engineInputs = new Map<string, string>();   // enginePacks 中的语言 id → 提供方一侧的语言 id
    let engineSig = '';
    let layouts: LayoutOffer[] = [];   // 在用的布局组件和各自生效着提供的布局名
    let engineRequires = new Map<string, readonly string[]>();   // 装着的外接输入引擎组件 → 清单里必需的服务名
    let installedSig = '';
    const unlaid = new Set<string>();   // 没有键盘布局、已经记过日志的语言和外接输入引擎
    // 语言组件有变：已装的变了才同步进 rime 用户目录(返回用户目录有没有变，变了要重新部署)；开关、顺序、在用的布局只重排 packs。
    // 为每个已启用的语言匹配其清单 requires 中声明的键盘布局(layouts = 在用的布局组件)；未声明的不加载，并记录一条错误
    const useLangs = (installed: readonly { dir: string; manifest: Manifest }[], active: readonly string[]): boolean => {
      const sig = JSON.stringify(installed);
      let changed = false;
      if (sig !== installedSig) {
        installedSig = sig;
        ({ packs: allPacks, changed } = files.apply(installed, log));
        announce();
      }
      const requires = new Map(installed.map(c => [c.manifest.id, requiredOf(c.manifest)]));
      packs = active.flatMap(id => allPacks.filter(p => p.id === id)).flatMap((p): ImePack[] => {
        const layout = layoutOf(requires.get(p.id) ?? [], layouts);
        if (layout !== null) {
          unlaid.delete(p.id);
          return [{ ...p, layout: layout.id, layoutName: layout.name }];
        }
        if (!unlaid.has(p.id)) log(`${p.id} skipped: no keyboard layout in requires`, 'error');
        unlaid.add(p.id);
        return [];
      });
      return changed;
    };

    // 外接输入引擎当前的提供方和它发布的状态(收窄过)；没有提供方时状态为 null
    const engineNow = (): { provider: string | null; state: KeyboardEngineState | null } => {
      const provider = engine.provider;
      return { provider, state: provider === null ? null : readEngineState(engine.state) };
    };
    // 外接输入引擎的语言：生效的提供方发布的每种各一个，键盘布局依据提供方清单 requires 中声明的布局名匹配；
    // 未声明的不列出并记录一条错误；返回语言列表是否变化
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
        return {
          id, engine: 'external', name: input.name, short: input.short, lang: input.lang, layout: layout.id, layoutName: layout.name,
          modes: [{ id: 'default', label: input.name }],
        };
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
      setOutput: (id, on) => ctx.app.setOn(id, on),
      outputs: () => outputsIn(info.components).map(({ id, name, on }) => ({ id, name, on })),
      // 没有翻译的提供方时原样返回；提供方返回的结果不是文字时视为失败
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
      // 将 koffi 模块地址传给工作线程：工作线程在数据文件夹中无法找到程序自带的 koffi
      ime: new ImeClient(workerLink(fileURLToPath(new URL('./worker.js', import.meta.url)), { koffi: import.meta.resolve('koffi') } satisfies KoffiSetup), log),
      // 仅外接输入引擎的语言交给生效的提供方，并附带提供方一侧的语言 id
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

    // 远程服务 keyboard：键盘面板里的部件和别的组件读状态、发操作；识别结果仅接受生效的语音输入提供方(通道提供的 dictation.provider)发送的
    const serving = ctx.relay.serve('keyboard', keyboardCalls(kb, () => dictation.provider));

    // 发送目标的名单或各自的能力变化时同步更新键盘状态
    ctx.effect(() => outputs.watch(() => kb.refresh()));
    // 生效的语音输入提供方变更或撤销时，视为正在进行的语音输入已停止；同一提供方再次发布状态不视为变更。语音输入的可用状态每次均同步更新
    let dictationFrom = dictation.provider;
    ctx.effect(() => dictation.watch(() => {
      const now = dictation.provider;
      if (now !== dictationFrom) kb.dictationEnded();
      dictationFrom = now;
      kb.refresh();
    }));

    // 外接输入引擎的提供方或其提供的语言变化时同步更新语言列表；它自己发生的变化交给键盘流程。
    // 提供方变更(含撤销、重新登记)时重新记录结果序号；首次观察到提供方时，其状态中已有的变化属于先前遗留，仅记录序号、不应用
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

    // 应用信息：键盘用到的几项(界面语言、装着的发送目标、语言组件、在用的布局组件、外接输入引擎组件要的布局)仅在这些项变化时更新，忽略其他组件的启停和顺序
    let infoSig = '';
    const useInfo = (next: AppInfo): void => {
      const langs = next.components.filter(c => c.manifest.contributes?.['keyboard'] !== undefined);
      const installed = langs.map(c => ({ dir: c.dir, manifest: c.manifest }));
      const active = langs.filter(c => c.active).map(c => c.id);
      const offers = next.components.filter(c => c.manifest.slot === 'layout' && c.active).map((c): LayoutOffer => ({ id: c.id, provides: c.serves }));
      const targets = outputsIn(next.components).map(c => [c.id, c.name, c.on]);
      const engines = next.components.filter(c => c.manifest.provides?.includes('keyboard-engine')).map(c => [c.id, requiredOf(c.manifest)] as const);
      const sig = JSON.stringify([next.locale, targets, installed, active, offers, engines]);
      if (sig === infoSig) return;
      infoSig = sig;
      info = next;
      layouts = offers;
      engineRequires = new Map(engines);
      useEngine(engineNow());
      const redeploy = useLangs(installed, active);
      // 语言列表就绪后确定当前语言：rime 未启动时将其启动(启动时部署，无需另行重新部署)
      if (hasRime && kb.engineState === 'off') void kb.start();
      else if (redeploy) void kb.redeploy();
      else kb.refresh();
    };
    useInfo(ctx.app.info);
    ctx.effect(() => ctx.app.watch(useInfo));
    // 组件的卸载等到工作线程结束 rime 并退出：重新加载的一次在用户词库关闭之后才打开它
    ctx.effect(() => () => kb.stop());
  },
};

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { componentSources } from '../scripts/pack-component.ts';
import { readManifest } from '../src/main/components/package.ts';
import { wantsOf } from '../src/shared/manifest.ts';
import { WINDOW_API_NAMES } from '../src/shared/window-api.ts';

// 用仓库里的源码查：键盘的约定(状态、设置、语言包、操作、能调的方法)只在 sdk/keyboard.ts，是输入法组件的服务约定；
// 核心的源码(src/ 下)不引用它，组件可经 @konkon-lab/foxpanel-sdk 获取全部类型。

const ROOT = path.resolve(import.meta.dirname, '..');
const KEYBOARD_SDK = path.join(ROOT, 'sdk', 'keyboard.ts');

// 目录下的全部 .ts 和 .vue
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) return sources(file);
    return /\.(ts|vue)$/.test(e.name) ? [file] : [];
  });
}

// sdk/keyboard.ts 导出的类型名
const names = [...fs.readFileSync(KEYBOARD_SDK, 'utf8').matchAll(/^export (?:type|interface) (\w+)/gm)].flatMap(m => (m[1] ? [m[1]] : []));

test('键盘的约定：sdk/keyboard.ts 导出状态、设置、语言包、操作、能调的方法和页面的 kb 服务', () => {
  for (const name of ['KeyboardState', 'KeyboardSettings', 'KeyboardAction', 'KeyboardCalls', 'KeyCode', 'ImeDef', 'ImePack', 'PackMode', 'CandidateItem', 'KbService', 'KbEvents']) {
    assert.ok(names.includes(name), name);
  }
});

test('键盘的约定：核心的源码不引用 sdk/keyboard.ts，也不出现它导出的类型名', () => {
  const files = sources(path.join(ROOT, 'src'));
  assert.ok(files.length > 40);
  const word = new RegExp(`\\b(?:${names.join('|')})\\b`);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    assert.ok(!/sdk\/keyboard(?:\.ts)?['"]/.test(text), `${rel} 导入了 sdk/keyboard.ts`);
    assert.equal(word.exec(text)?.[0], undefined, `${rel} 里出现了键盘的类型名`);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'shared', 'keyboard.ts')));
});

// 核心的源码里不该有的：组件类别的名单和类型；发送目标、语音输入、翻译的登记表、专用进程消息的标识符；写成字符串的这几个服务名(单引号、双引号、反引号)；
// 注释里这几样的说法。单独的「输出」「输入」是别处的正常用词(进程的输出、指点输入)，不查
const GONE = /\b(?:COMPONENT_KINDS|ComponentKind|isComponentKind|SINGLE_KINDS|MEDIA_KINDS|OutputService|InputService|TranslatorService|OutputInfo|activeOutputs|outSend|outTyping|outClear|inDictate|trAsk|canDictate)\b|['"`](?:output|input|translator|dictation|translation)['"`]|输出组件|输入源|语音输入|翻译/;

test('发送目标、语音输入、翻译：约定在 sdk/keyboard.ts；核心的源码里没有组件类别的名单，没有它们的登记表和专用的进程消息，注释里也不提', () => {
  for (const name of ['OutputPayload', 'OutputState', 'OutputCalls', 'DictationState', 'DictationCalls', 'TranslationState', 'TranslationCalls']) {
    assert.ok(names.includes(name), name);
  }
  // 查得出的写法：三种引号、标识符、注释
  for (const hit of ["kind === 'output'", 'uses: ["dictation"]', 'use(`translation`)', 'const list: OutputInfo[] = [];', 'info.canDictate', 'kind: ComponentKind;', 'SINGLE_KINDS.has(kind)', '// 注册的输出 / 语音输入 / 翻译', '// 输入源的页面代码', '// 开着的输出组件']) {
    assert.match(hit, GONE);
  }
  // 不算的写法：别的标识符里的 Input / Output、进程的输出、输入法、名字只是以它们开头的字符串
  for (const fine of ['audioOutput', 'PanelInput', 'pnInput', 'parseInput', '// 出错时报出最后这么多行输出', '// 输入法组件', "'outputs'", '"input-device"', 'output: 1']) {
    assert.doesNotMatch(fine, GONE);
  }
  for (const file of sources(path.join(ROOT, 'src'))) {
    assert.equal(GONE.exec(fs.readFileSync(file, 'utf8'))?.[0], undefined, path.relative(ROOT, file));
  }
  const sdk = fs.readFileSync(path.join(ROOT, 'sdk', 'index.ts'), 'utf8');
  assert.doesNotMatch(sdk, /\b(?:OutputService|InputService|TranslatorService|Output|Input|Translator|ComponentKind)\b/);
});

// 核心认识的服务名：显示方的约定由核心定，核心按它找生效的显示方、代面板页面请求收起；含它的文件只有这几个
// (settings.ts 里的是配置键，public/main.ts 里的是开面板页面的说明)
const KNOWN = 'panels';
const KNOWN_IN = ['src/main/core-ipc.ts', 'src/main/core.ts', 'src/main/settings.ts', 'src/shared/public/main.ts'];
// 同时是目录名、配置键、清单字段、原生接口名的普通词，不查
const PLAIN = ['components', 'dashboard', 'keys', 'market', 'settings', 'usage'];

test('核心不认识组件之间的服务：预装清单里声明的服务名不以带引号的字符串出现在核心的源码里，panels 只在登记的几个文件里', () => {
  const declared = new Set([...componentSources(path.join(ROOT, 'components')).values()].flatMap(({ dir }) => {
    const r = readManifest(dir);
    if (!r.ok) assert.fail(`${dir}：${r.errors.join('；')}`);
    const m = r.manifest;
    return [...m.provides ?? [], ...wantsOf(m), ...m.settings.flatMap(d => (d.type === 'provider' ? [d.service] : []))];
  }));
  assert.ok(declared.size >= 15, '扫到的服务名太少');
  for (const name of [KNOWN, ...PLAIN]) assert.ok(declared.has(name), `清单里没有声明 ${name}`);
  const quoted = (name: string): string[] => sources(path.join(ROOT, 'src'))
    .filter(file => new RegExp(`(['"\`])${name}\\1`).test(fs.readFileSync(file, 'utf8')))
    .map(file => path.relative(ROOT, file).split(path.sep).join('/'));
  for (const name of declared) {
    if (!PLAIN.includes(name)) assert.deepEqual(quoted(name).sort(), name === KNOWN ? KNOWN_IN : [], name);
  }
});

test('手柄输入：约定在 sdk/pad.ts，核心的源码里没有它的事件、键名和专用通道，注释里也不提', () => {
  const pad = fs.readFileSync(path.join(ROOT, 'sdk', 'pad.ts'), 'utf8');
  for (const name of ['PadKey', 'PadInput']) assert.match(pad, new RegExp(`export type ${name}\\b`));
  for (const file of sources(path.join(ROOT, 'src'))) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\b(?:PadInput|PadKey|PAD_KEYS|PAD_SLOTS|readPad|padEvent|onPad|takesPad)\b|手柄输入/, path.relative(ROOT, file));
  }
});

test('键盘的约定：@konkon-lab/foxpanel-sdk 再导出 sdk/keyboard.ts 的全部类型', () => {
  const index = fs.readFileSync(path.join(ROOT, 'sdk', 'index.ts'), 'utf8');
  const block = /export type \{([^}]+)\} from '\.\/keyboard\.ts';/.exec(index)?.[1] ?? assert.fail('sdk/index.ts 没有从 keyboard.ts 再导出');
  const exported = block.split(',').map(s => s.trim()).filter(Boolean).sort();
  assert.deepEqual(exported, [...names].sort());
});

test('面板页面宿主：不读远程服务 keyboard、不认键盘的状态，不出现 keys、kb，没有部署提示和缺件提示的文字；没有页面代码的部件交给清单 renderer 写的服务画；没有 src/keyboard 这个目录', () => {
  const dir = path.join(ROOT, 'src', 'panel');
  const files = fs.readdirSync(dir);
  assert.deepEqual([...files].sort(), [
    'canvas.html', 'canvas.ts', 'click.ts', 'drag-scroll.ts', 'look.ts', 'main.ts', 'media.html', 'media.ts', 'panel.html', 'parts.ts', 'relay.ts', 'services.ts', 'slot.ts', 'style.css',
  ]);
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'keyboard')));
  for (const name of files) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.doesNotMatch(text, /'keyboard'|\.ready\b|darkMode|deploying|uiLang|\.kb\b|kb-theme|sidebutton/, name);
    // 宿主里没有按键渲染和键盘这两个服务的名字
    assert.doesNotMatch(text, /['"`](?:keys|kb)['"`]|\bctx\.keys\b|\bkb\b/, name);
    // 宿主没有按界面语言分的文案表
    assert.doesNotMatch(text, /'zh-Hant'\s*:|\bja\s*:\s*[{'"]/, name);
  }
  const host = fs.readFileSync(path.join(dir, 'main.ts'), 'utf8');
  // 页面是哪块面板、加载什么都来自宿主给的计划；深色和界面语言来自宿主给的外观
  assert.match(host, /const plan = await fox\.plan\(\);/);
  assert.match(host, /Object\.assign\(look, await fox\.look\(\)\);/);
  assert.match(host, /\nfollowLook\(document\.documentElement, \[rootEl, overlayEl\]\);\n/);
  // 没有页面代码的部件：只等计划里 renderer 写的那一个服务，把数据交给它的 mount；服务没有 mount 时抛出
  assert.match(host, /'data' in c \? dataPlugin\(c\.id, c\.renderer, c\.data\) : importPlugin\(c\.url\)/);
  const plugin = /function dataPlugin\([\s\S]*?\n\}\n/.exec(host)?.[0] ?? assert.fail('main.ts 里没有 dataPlugin');
  assert.match(plugin, /inject: \[renderer\],/);
  assert.match(plugin, /if \(typeof mount !== 'function'\) throw new Error\(`service "\$\{renderer\}" cannot render data`\);/);
  assert.match(plugin, /ctx\.effect\(\(\) => mount\.call\(service, ctx, data\)\);/);
  // 根元素和弹层的类名
  const html = fs.readFileSync(path.join(dir, 'panel.html'), 'utf8');
  assert.match(html, /<div id="root" class="fox-panel fox-theme"><\/div>\s*<div id="overlay" class="fox-theme"><\/div>/);
});

// 主窗口宿主导出给页面组件的名字。增减导出时在这里同时改动，并在更新日志里写明
const WINDOW_API = [
  'SettingControl', 'beforeNavigate', 'compareVersions', 'componentName', 'createTable', 'defineMessages', 'fox', 'isVisible', 'locale', 'nav', 'openPage',
  'setConfig', 'shapeOf', 'store', 't', 'textOf', 'windows',
];

test('主窗口宿主：导出的名字与名单完全相同；源码里没有页面组件的页面 id、卡片样式，也没有金额和用量的显示', () => {
  assert.deepEqual([...WINDOW_API_NAMES].sort(), WINDOW_API);
  const dir = path.join(ROOT, 'src', 'renderer');
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => /\.(?:ts|vue|css|html)$/.test(f));
  assert.ok(files.length > 20);
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(text, /(['"`])(?:home|components|market|packages|deps|logs|dashboard|component-details)\1/, file);
    assert.doesNotMatch(text, /金额|费用|用量|仪表盘|组件页|dash-card/, file);
  }
});

test('画布页面宿主：只认 kind 是 canvas 的计划，根上下文只提供 i18n，只加载计划里的那一个入口(它的元素是整页的根元素)；外观来自宿主', () => {
  const dir = path.join(ROOT, 'src', 'panel');
  const host = fs.readFileSync(path.join(dir, 'canvas.ts'), 'utf8');
  assert.match(host, /const plan = await fox\.plan\(\);\nif \(plan\.kind !== 'canvas'\) throw new Error/);
  assert.match(host, /Object\.assign\(look, await fox\.look\(\)\);/);
  assert.deepEqual([...host.matchAll(/root\.provide\('([^']+)'/g)].map(m => m[1]), ['i18n']);
  assert.deepEqual([...host.matchAll(/\bloadPlugin\(([^;]+);/g)].map(m => m[1]), ['root, component, () => importPlugin(component.url), { slot: slotService(rootEl) }).catch(() => undefined)']);
  assert.doesNotMatch(host, /overlay|installClick|installDragScroll|mountParts|fox\.(?:resize|hide|setDark)\b/);
  const html = fs.readFileSync(path.join(dir, 'canvas.html'), 'utf8');
  assert.match(html, /<body>\s*<div id="root" class="fox-canvas fox-theme"><\/div>\s*<script type="module" src="\.\/canvas\.ts"><\/script>\s*<\/body>/);
  // 根元素铺满整页
  const css = fs.readFileSync(path.join(dir, 'style.css'), 'utf8');
  assert.match(css, /\.fox-canvas \{\s*position: fixed;\s*inset: 0;\s*\}/);
});

test('面板宿主页、媒体页面和画布宿主页的内容安全策略：只放行自己和 fox://，没有外站；不能嵌框架、不能开 worker、不能嵌插件', () => {
  for (const name of ['panel.html', 'media.html', 'canvas.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'src', 'panel', name), 'utf8');
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? assert.fail(`${name} 没有内容安全策略`);
    const rules = new Map(csp.split(';').map(r => r.trim().split(/\s+/)).map(([k = '', ...v]) => [k, v.join(' ')]));
    assert.equal(rules.get('default-src'), "'self' fox:", name);
    for (const k of ['frame-src', 'child-src', 'worker-src', 'object-src']) assert.equal(rules.get(k), "'none'", `${name} ${k}`);
    assert.doesNotMatch(csp, /https?:|wss?:|\*/, name);
    // 能联网的指令要么没写(落到 default-src)，要么只有自己和 fox://
    assert.ok(['', "'self' fox:"].includes(rules.get('connect-src') ?? ''), name);
  }
});

test('主窗口的内容安全策略：只放行自己和 fox://，没有外站；脚本不能内联', () => {
  const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8');
  const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? assert.fail('没有内容安全策略');
  const rules = new Map(csp.split(';').map(r => r.trim().split(/\s+/)).map(([k = '', ...v]) => [k, v]));
  assert.deepEqual(rules.get('default-src'), ["'self'", 'fox:']);
  assert.deepEqual(rules.get('script-src'), ["'self'", 'fox:']);
  for (const [name, sources] of rules) {
    for (const s of sources) assert.ok(["'self'", 'fox:', 'data:', "'unsafe-inline'"].includes(s), `${name} ${s}`);
  }
  // 联网的指令没有另写，落到 default-src
  assert.equal(rules.has('connect-src'), false);
});

test('公共样式：弹层里自己写了 lang 的元素按输入语言选字体(四种语言都有)；根元素里的只有日文、韩文另选', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'panel', 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const fontOf = (selector: string): string => {
    const at = css.split('}').find(block => block.split('{')[0]?.split(',').some(s => s.trim() === selector));
    return /font-family:\s*([^;]+);/.exec(at ?? '')?.[1] ?? '';
  };
  assert.match(fontOf("#overlay [lang='zh-Hans']"), /^'Noto Sans SC', 'Microsoft YaHei UI'/);
  assert.match(fontOf("#overlay [lang='zh-Hant']"), /^'Noto Sans TC', 'Microsoft JhengHei UI'/);
  assert.match(fontOf("#overlay [lang='ja']"), /^'Noto Sans JP'/);
  assert.match(fontOf("#overlay [lang='ko']"), /^'Noto Sans KR'/);
  // 主题根上按界面语言选的字体和弹层里按输入语言选的是同一套
  assert.equal(fontOf("#overlay [lang='zh-Hans']"), fontOf('.fox-theme'));
  assert.equal(fontOf("#overlay [lang='zh-Hant']"), fontOf(".fox-theme[lang='zh-Hant']"));
  assert.equal(fontOf("#overlay [lang='ja']"), fontOf(".fox-theme[lang='ja']"));
  assert.equal(fontOf("#overlay [lang='ko']"), fontOf(".fox-theme[lang='ko']"));
  // 根元素里的后代：两种中文不单独指定(键帽字体随界面语言)
  assert.equal(fontOf(".fox-panel [lang='zh-Hans']"), '');
  assert.equal(fontOf(".fox-panel [lang='zh-Hant']"), '');
  assert.notEqual(fontOf(".fox-panel [lang='ja']"), '');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP_VERSION, componentSources } from '../scripts/pack-component.ts';
import { providesOf, wantsOf } from '../src/shared/manifest.ts';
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
});

// 预装组件的清单
const MANIFESTS = [...componentSources(path.join(ROOT, 'components'), APP_VERSION).values()].map(s => s.manifest);

// 键盘状态的字段 canDictate，和注释里对输出组件、输入源、语音输入、翻译的说法。
// 单独的「输出」「输入」是别处的正常用词(进程的输出、指点输入)，不查；写成字符串的服务名由按清单推出的检查核对
const IME_WORDS = /\bcanDictate\b|输出组件|输入源|语音输入|翻译/;

test('发送目标、语音输入、翻译：约定在 sdk/keyboard.ts；核心的源码不读键盘状态里的语音输入字段，注释里也不提', () => {
  for (const name of ['OutputPayload', 'OutputState', 'OutputCalls', 'DictationState', 'DictationCalls', 'TranslationState', 'TranslationCalls']) {
    assert.ok(names.includes(name), name);
  }
  for (const hit of ['info.canDictate', '// 注册的输出 / 语音输入 / 翻译', '// 输入源的页面代码', '// 开着的输出组件']) assert.match(hit, IME_WORDS);
  for (const fine of ['// 出错时报出最后这么多行输出', '// 输入法组件']) assert.doesNotMatch(fine, IME_WORDS);
  for (const file of sources(path.join(ROOT, 'src'))) {
    assert.equal(IME_WORDS.exec(fs.readFileSync(file, 'utf8'))?.[0], undefined, path.relative(ROOT, file));
  }
});

// 核心认识的服务名：显示方的约定由核心定，核心按它找生效的显示方、代面板页面请求收起；含它的文件只有这几个
// (settings.ts 里的是配置键，public/main.ts 里的是开面板页面的说明)
const KNOWN = 'panels';
const KNOWN_IN = ['src/main/core-ipc.ts', 'src/main/core.ts', 'src/main/settings.ts', 'src/shared/public/main.ts'];
// 同时是目录名、配置键、清单字段、原生接口名的普通词，不查
const PLAIN = ['components', 'dashboard', 'keys', 'market', 'settings', 'usage'];

test('核心不认识组件之间的服务：预装清单里声明的服务名不以带引号的字符串出现在核心的源码里，panels 只在登记的几个文件里', () => {
  const declared = new Set(MANIFESTS.flatMap(m => [...providesOf(m), ...wantsOf(m), ...m.settings.flatMap(d => (d.type === 'provider' ? [d.service] : []))]));
  assert.ok(declared.size >= 15, '扫到的服务名太少');
  for (const name of [KNOWN, ...PLAIN]) assert.ok(declared.has(name), `清单里没有声明 ${name}`);
  const quoted = (name: string): string[] => sources(path.join(ROOT, 'src'))
    .filter(file => new RegExp(`(['"\`])${name}\\1`).test(fs.readFileSync(file, 'utf8')))
    .map(file => path.relative(ROOT, file).split(path.sep).join('/'));
  for (const name of declared) {
    if (!PLAIN.includes(name)) assert.deepEqual(quoted(name).sort(), name === KNOWN ? KNOWN_IN : [], name);
  }
});

test('面板页面宿主不认识具体的插槽：预装面板声明的插槽名不以类名 fox-<插槽名> 或带引号的字符串出现在 src/panel 里', () => {
  const slots = new Set(MANIFESTS.flatMap(m => m.panel?.slots ?? []));
  assert.ok(slots.size >= 5, '扫到的插槽名太少');
  const dir = path.join(ROOT, 'src', 'panel');
  for (const slot of slots) {
    const named = new RegExp(`\\bfox-${slot}(?![\\w-])|(['"\`])${slot}\\1`);
    assert.deepEqual(fs.readdirSync(dir).filter(name => named.test(fs.readFileSync(path.join(dir, name), 'utf8'))), [], slot);
  }
});

test('手柄输入：约定在 sdk/pad.ts，核心的源码里没有它的事件和键名，注释里也不提', () => {
  const pad = fs.readFileSync(path.join(ROOT, 'sdk', 'pad.ts'), 'utf8');
  for (const name of ['PadKey', 'PadInput']) assert.match(pad, new RegExp(`export type ${name}\\b`));
  for (const file of sources(path.join(ROOT, 'src'))) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\b(?:PadInput|PadKey|PAD_KEYS|PAD_SLOTS|readPad)\b|手柄输入/, path.relative(ROOT, file));
  }
});

test('键盘的约定：@konkon-lab/foxpanel-sdk 再导出 sdk/keyboard.ts 的全部类型', () => {
  const index = fs.readFileSync(path.join(ROOT, 'sdk', 'index.ts'), 'utf8');
  const block = /export type \{([^}]+)\} from '\.\/keyboard\.ts';/.exec(index)?.[1] ?? assert.fail('sdk/index.ts 没有从 keyboard.ts 再导出');
  const exported = block.split(',').map(s => s.trim()).filter(Boolean).sort();
  assert.deepEqual(exported, [...names].sort());
});

test('面板页面宿主：不读远程服务 keyboard、不认键盘的状态，不出现 keys、kb，没有部署提示和缺件提示的文字', () => {
  const dir = path.join(ROOT, 'src', 'panel');
  for (const name of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.doesNotMatch(text, /'keyboard'|\.ready\b|deploying|uiLang|\.kb\b/, name);
    // 宿主里没有按键渲染和键盘这两个服务的名字
    assert.doesNotMatch(text, /['"`](?:keys|kb)['"`]|\bctx\.keys\b|\bkb\b/, name);
    // 宿主没有按界面语言分的文案表
    assert.doesNotMatch(text, /'zh-Hant'\s*:|\bja\s*:\s*[{'"]/, name);
  }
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

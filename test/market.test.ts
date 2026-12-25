import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEYWORD, PACKAGE_NAME, parseSummary, SDK_PACKAGE, summaryOf } from '../src/shared/market.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import { isObject } from '../src/shared/util.ts';
import { packageOf } from '../scripts/pack-component.ts';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { ComponentProject } from '../src/main/components/project.ts';
import { Yarn, type YarnDeps, type YarnFork } from '../src/main/components/yarn.ts';
import { readMarket } from '../src/main/components/settings.ts';
import { Market } from '../src/main/components/market.ts';
import { systemClock } from '../src/main/clock.ts';
import type { Text } from '../src/shared/public/base.ts';
import type { MarketContent } from '../src/shared/public/components.ts';
import { ManualClock } from './manual-clock.ts';
import { until } from './wait.ts';
import { APP, peers, SDK } from './sdk-fixture.ts';

test('组件包名：foxpanel-component- 开头，可以带作用域', () => {
  assert.ok(PACKAGE_NAME.test('foxpanel-component-hello'));
  assert.ok(PACKAGE_NAME.test('@yanuo/foxpanel-component-hello'));
  assert.ok(!PACKAGE_NAME.test('hello'));
  assert.ok(!PACKAGE_NAME.test('foxpanel-component-'));
  assert.ok(!PACKAGE_NAME.test('../foxpanel-component-x'));
});

test('foxpanel 字段：id、形式、名字必填，of 为文字时保留，带代码默认为否，多余字段舍弃', () => {
  assert.deepEqual(parseSummary({ id: 'a.b', form: 'part', of: 'sidepage', name: { 'zh-Hans': '你好' }, provides: 'x', extra: 1 }),
    { id: 'a.b', form: 'part', of: 'sidepage', name: { 'zh-Hans': '你好' }, code: false });
  assert.deepEqual(parseSummary({ id: 'a.b', form: 'skin', of: 5, name: 'x', code: true }), { id: 'a.b', form: 'skin', name: 'x', code: true });
  assert.equal(parseSummary({ id: 'ab', form: 'part', name: 'x' }), null);
  for (const form of ['nope', 'sidepage', 5, undefined]) assert.equal(parseSummary({ id: 'a.b', form, name: 'x' }), null, String(form));
  assert.equal(parseSummary({ id: 'a.b', kind: 'sidepage', name: 'x' }), null);
  assert.equal(parseSummary(null), null);
});

test('foxpanel 字段的 of：部件和数据须包含合格的插槽名、服务名，其他形式不包含', () => {
  const base = { id: 'a.b', name: 'n', code: false };
  assert.equal(parseSummary({ ...base, form: 'part', of: 'sidepage' })?.of, 'sidepage');
  assert.equal(parseSummary({ ...base, form: 'data', of: 'keyboard' })?.of, 'keyboard');
  for (const slot of [undefined, '', 'Bad Name', 'a.b', 5]) assert.equal(parseSummary({ ...base, form: 'part', of: slot }), null, String(slot));
  assert.equal(parseSummary({ ...base, form: 'data' }), null);
  assert.equal(parseSummary({ ...base, form: 'skin', of: 'sidepage' }), null);
  assert.deepEqual(parseSummary({ ...base, form: 'skin' }), { ...base, form: 'skin' });
});

test('foxpanel 字段由清单生成：形式和 of 依据 shapeOf，包含说明、provides、requires 里必需的服务名；读取结果与原值一致', () => {
  const base = { name: 'x', version: '1.0.0', author: 'a', license: 'MIT' };
  const cases: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ id: 'a.side', slot: 'sidepage', page: 'page.js', requires: { usage: { optional: true }, keyboard: {} } }, { form: 'part', of: 'sidepage', requires: ['keyboard'] }],
    [{ id: 'a.zh', contributes: { keyboard: {} }, requires: { 'full-keys': {}, keyboard: {} } }, { form: 'data', of: 'keyboard', requires: ['full-keys', 'keyboard'] }],
    [{ id: 'a.clock', panel: { page: 'panel.js', width: 480, height: 200 } }, { form: 'panel' }],
    [{ id: 'a.warm', skin: 'skin.css', description: '暖色' }, { form: 'skin', description: '暖色' }],
    [{ id: 'a.win', window: 'window.js' }, { form: 'window' }],
    [{ id: 'a.out', main: 'main.js', provides: { output: { version: '1.0.0' } }, requires: { usage: { optional: true } } }, { form: 'service', provides: ['output'] }],
  ];
  for (const [fields, more] of cases) {
    const r = parseManifest({ ...base, ...fields });
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
    const summary = summaryOf(r.manifest, true);
    assert.deepEqual(summary, { id: r.manifest.id, name: 'x', code: true, ...more });
    assert.deepEqual(parseSummary(JSON.parse(JSON.stringify(summary))), summary);
  }
});

test('市场设置：仓库地址仅接受 http(s)，安装脚本默认关闭', () => {
  assert.deepEqual(readMarket(undefined), { registry: 'https://registry.npmmirror.com', scripts: false });
  assert.deepEqual(readMarket({ registry: 'file:///c:/x', scripts: true }), { registry: 'https://registry.npmmirror.com', scripts: true });
  assert.equal(readMarket({ registry: 'https://registry.npmjs.org' }).registry, 'https://registry.npmjs.org');
});

// 组件项目 dir 和在其中运行 yarn 的一份；extra 没有写 fork 时不应运行 yarn
function yarnAt(dir: string, extra: Partial<YarnDeps> = {}): { project: ComponentProject; yarn: Yarn } {
  const log = extra.log ?? ((): void => undefined);
  const project = new ComponentProject(dir, log);
  const yarn = new Yarn({
    project, yarn: 'yarn.cjs', fork: () => assert.fail('不应运行 yarn'), registry: () => 'https://example.com', trusted: () => [], scripts: () => false,
    setTimer: new ManualClock().setTimer, log, ...extra,
  });
  return { project, yarn };
}

// 假的 yarn：add 往 package.json 写依赖；版本是 0.0.0 时修改文件后返回失败
const FAKE = `
const fs = require('fs');
const [cmd, arg] = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const [n, v] = arg.split('@');
if (cmd !== 'add') process.exit(2);
pkg.dependencies[n] = v;
fs.writeFileSync('package.json', JSON.stringify(pkg));
if (v === '0.0.0') { fs.writeFileSync('yarn.lock', 'x'); console.log('YN0001: │ Error: boom'); process.exit(1); }
console.log('YN0000: done');
`;

test('yarn：写入项目文件，按队列执行，失败时 package.json 和 yarn.lock 恢复到执行前的状态', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  const dir = path.join(root, 'components');
  const yarnFile = path.join(root, 'yarn.cjs');
  fs.writeFileSync(yarnFile, FAKE);
  const logs: string[] = [];
  // 测试里用 node 子进程代替程序里的 utilityProcess
  const fork: YarnFork = (script, args, o) => spawn(process.execPath, [script, ...args], { cwd: o.cwd, env: o.env, windowsHide: true });
  let trusted: string[] = [];
  const { project, yarn } = yarnAt(dir, { yarn: yarnFile, fork, trusted: () => trusted, log: t => logs.push(t) });
  yarn.prepare();
  assert.match(fs.readFileSync(path.join(dir, '.yarnrc.yml'), 'utf8'), /enableScripts: false[\s\S]*npmRegistryServer: "https:\/\/example.com"/);
  // 没有预装组件时不写免限制的名单；有时逐个列出包名
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.yarnrc.yml'), 'utf8'), /npmPreapprovedPackages/);
  trusted = ['@test/foxpanel-component-a', 'foxpanel-component-b'];
  yarn.prepare();
  assert.match(fs.readFileSync(path.join(dir, '.yarnrc.yml'), 'utf8'), /npmPreapprovedPackages:\n {2}- "@test\/foxpanel-component-a"\n {2}- "foxpanel-component-b"\n/);
  trusted = [];
  // 复核期间下一个任务尚未开始
  const names = (): string[] => Object.keys(project.dependencies());
  assert.deepEqual(await Promise.all([yarn.add('foxpanel-component-a', '1.0.0', names), yarn.add('foxpanel-component-b', '2.0.0', names)]),
    [['foxpanel-component-a'], ['foxpanel-component-a', 'foxpanel-component-b']]);
  assert.deepEqual(project.dependencies(), { 'foxpanel-component-a': '1.0.0', 'foxpanel-component-b': '2.0.0' });
  await assert.rejects(yarn.add('foxpanel-component-a', '0.0.0', () => assert.fail('yarn 失败时不复核')), /boom/);
  assert.deepEqual(project.dependencies(), { 'foxpanel-component-a': '1.0.0', 'foxpanel-component-b': '2.0.0' });
  assert.equal(fs.readFileSync(path.join(dir, 'yarn.lock'), 'utf8'), '');
  assert.ok(logs.some(l => l.includes('YN0000: done')));
  fs.rmSync(root, { recursive: true, force: true });
});

test('yarn：项目文件的内容没有变化时不重写；依赖清单按包名排序，其余字段固定', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'components');
  const { project, yarn } = yarnAt(dir, { log: text => assert.fail(text) });
  const deps = { '@test/foxpanel-pack-c': '1.0.0', 'foxpanel-component-a': '1.0.0', 'foxpanel-component-b': '2.0.0' };
  project.write(Object.fromEntries(Object.entries(deps).reverse()));
  assert.equal(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), `${JSON.stringify({ name: 'foxpanel-components', private: true, type: 'module', dependencies: deps }, null, 2)}\n`);
  yarn.prepare();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.yarnrc.yml', 'package.json', 'yarn.lock']);
  const past = new Date('2026-01-01T00:00:00Z');
  for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), past, past);
  yarn.prepare();
  assert.deepEqual(fs.readdirSync(dir).map(f => fs.statSync(path.join(dir, f)).mtimeMs), [past.getTime(), past.getTime(), past.getTime()]);
});

test('yarn：卸载的包的文件夹无法删除时抛出异常，依赖清单不变', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { project, yarn } = yarnAt(root, { log: text => assert.fail(text) });
  project.write({ 'foxpanel-component-a': '1.0.0' });
  const busy = t.mock.method(fs, 'rmSync', (dir: string) => { throw new Error(`EBUSY ${dir}`); });
  await assert.rejects(yarn.drop('foxpanel-component-a'), { message: `EBUSY ${path.join(root, 'node_modules', 'foxpanel-component-a')}` });
  busy.mock.restore();
  assert.deepEqual(project.dependencies(), { 'foxpanel-component-a': '1.0.0' });
});

test('yarn：依赖清单无法读取时卸载一个包，其余装着的包仍在清单里', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['foxpanel-component-a', '@test/foxpanel-pack-b']) {
    fs.mkdirSync(path.join(root, 'node_modules', name), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.2.0' }));
  }
  fs.writeFileSync(path.join(root, 'package.json'), '');
  const logs: string[] = [];
  const { project, yarn } = yarnAt(root, { log: text => logs.push(text) });
  await yarn.drop('foxpanel-component-a');
  assert.deepEqual([project.dependencies(), logs.length, logs.at(-1)], [{ '@test/foxpanel-pack-b': '1.2.0' }, 3, 'removed foxpanel-component-a']);
});

const A = 'foxpanel-component-a';
const B = 'foxpanel-component-b';
const USED = 'left-pad';   // 假的 yarn 里每个包都用到的 npm 包

// 把文件夹 dir 换成只有 files 这些文件的一份
function putFolder(dir: string, files: Record<string, string>): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
}

const INSTALL_STATE = 'install-state.gz';                   // .yarn 里 yarn 的安装状态
const HELD = path.join('node_modules', '.staging', 'old');   // 预装组件更换文件夹时旧文件夹的暂存位置

// 文件夹 root 里的各文件 → 内容和修改时间
function stamped(root: string, files: readonly string[]): Record<string, { text: string; mtimeMs: number }> {
  return Object.fromEntries([...files].sort().map(f => [f, { text: fs.readFileSync(path.join(root, f), 'utf8'), mtimeMs: fs.statSync(path.join(root, f)).mtimeMs }]));
}

// 组件项目里 yarn 会改动的全部文件(依赖清单、yarn.lock、yarn 的安装状态、node_modules 里的各文件，含安装记录，预装组件的暂存文件夹除外)：
// 相对位置 → 内容和修改时间
function projectFiles(root: string): ReturnType<typeof stamped> {
  const files = ['package.json', 'yarn.lock', path.join('.yarn', INSTALL_STATE)].filter(f => fs.existsSync(path.join(root, f)));
  if (fs.existsSync(path.join(root, 'node_modules'))) {
    const inside = fs.readdirSync(path.join(root, 'node_modules'), { recursive: true, withFileTypes: true });
    const staged = path.join('node_modules', '.staging') + path.sep;
    files.push(...inside.filter(e => e.isFile()).map(e => path.relative(root, path.join(e.parentPath, e.name))).filter(f => !f.startsWith(staged)));
  }
  return stamped(root, files);
}
const texts = (files: ReturnType<typeof projectFiles>): Record<string, string> => Object.fromEntries(Object.entries(files).map(([f, { text }]) => [f, text]));
// 组件项目的 .yarn 里安装状态以外的各项：有另存的一份时是 ['.staging']
const yarnFolder = (root: string): string[] => fs.readdirSync(path.join(root, '.yarn')).filter(f => f !== INSTALL_STATE);

// 假的 yarn 停在哪一步：resolve 在改动任何文件之前(如联网失败)；link 在链接途中，包用到的 npm 包只剩一部分文件、包自己的文件夹和安装记录尚未改动；
// end 在全部更换之后(如安装脚本出错)
type StopAt = 'resolve' | 'link' | 'end';

// 假的 yarn(在本进程里)，只运行 add：写依赖清单和 yarn.lock，删除 USED 的一部分文件，把包的文件夹换成新版本，重写 USED、安装记录和安装状态。
// fail(at) 使此后的运行停在该步并以退出码 1 结束；hang(at) 停在该步后保持运行，被终止时才退出
function linkingYarn(t: TestContext, extra: Partial<YarnDeps> = {}): {
  root: string; project: ComponentProject; yarn: Yarn; runs: string[]; logs: string[];
  files: () => ReturnType<typeof projectFiles>; saved: () => string[]; fail: (at: StopAt) => void; hang: (at: StopAt) => void; killed: () => boolean;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runs: string[] = [];
  const logs: string[] = [];
  let stop: { at: StopAt; exits: boolean } | null = null;
  let killed = false;
  const fork: YarnFork = (_script, args) => {
    const p = new EventEmitter();
    const [cmd, spec = ''] = args;
    assert.equal(cmd, 'add');
    runs.push(spec);
    const [name = '', version = ''] = spec.split('@');
    const used = path.join(project.modules, USED);
    const steps: [StopAt, () => void][] = [
      ['resolve', () => {
        const all = Object.entries({ ...project.dependencies(), [name]: version });
        project.write(Object.fromEntries(all));
        fs.writeFileSync(path.join(root, 'yarn.lock'), all.map(([n, v]) => `${n}@${v}\n`).join(''));
        for (const f of ['a.js', 'b.js']) fs.rmSync(path.join(used, f), { force: true });
      }],
      ['link', () => {
        putFolder(project.folderOf(name), { 'package.json': JSON.stringify({ name, version }), [`${version}.js`]: version });
        putFolder(used, { 'package.json': JSON.stringify({ name: USED, version }), 'a.js': spec, 'b.js': spec, 'c.js': spec });
        fs.writeFileSync(path.join(project.modules, '.yarn-state.yml'), fs.readFileSync(path.join(root, 'yarn.lock')));
        fs.writeFileSync(path.join(root, '.yarn', INSTALL_STATE), spec);
      }],
      ['end', () => undefined],
    ];
    for (const [at, next] of steps) {
      if (stop?.at === at) break;
      next();
    }
    const exits = stop?.exits ?? true;
    if (exits) setImmediate(() => p.emit('exit', stop ? 1 : 0));
    return {
      stdout: null, stderr: null, once: (event, fn) => p.once(event, fn),
      kill: () => {
        killed = true;
        if (!exits) queueMicrotask(() => p.emit('exit', null));
        return true;
      },
    };
  };
  const { project, yarn } = yarnAt(root, { fork, log: (text, level) => logs.push(`${level ?? 'info'} ${text}`), ...extra });
  return {
    root, project, yarn, runs, logs, files: () => projectFiles(root), saved: () => yarnFolder(root),
    fail: at => { stop = { at, exits: true }; }, hang: at => { stop = { at, exits: false }; }, killed: () => killed,
  };
}

// 装着 A 1.0.0 和 B 1.0.0 的组件项目
async function linkedProject(t: TestContext, extra: Partial<YarnDeps> = {}): Promise<ReturnType<typeof linkingYarn>> {
  const r = linkingYarn(t, extra);
  for (const name of [A, B]) await r.yarn.add(name, '1.0.0', () => undefined);
  return r;
}

const refuse = (): never => { throw new Error('复核不合格'); };
const unreviewed = (): never => assert.fail('yarn 失败时不复核');

// 更换 A 的版本失败之后：组件项目的各文件(含 B 和安装记录)内容和修改时间均与之前一致，另存的一份已清除，只运行过这一次 yarn
function assertReverted(r: Awaited<ReturnType<typeof linkedProject>>, before: ReturnType<typeof projectFiles>): void {
  assert.deepEqual(r.files(), before);
  assert.deepEqual([r.runs.at(-1), r.saved(), r.logs.filter(l => !l.startsWith('info '))], [`${A}@2.0.0`, [], []]);
}

test('yarn：链接途中失败(用到的 npm 包只剩一部分、包的文件夹尚未更换)时，组件项目恢复为运行之前的内容', async t => {
  const r = await linkedProject(t);
  const before = r.files();
  r.fail('link');
  await assert.rejects(r.yarn.add(A, '2.0.0', unreviewed), /yarn 退出码 1/);
  assertReverted(r, before);
});

test('yarn：全部更换之后失败、联网失败时，组件项目恢复为运行之前的内容', async t => {
  const r = await linkedProject(t);
  const before = r.files();
  for (const at of ['end', 'resolve'] as const) {
    r.fail(at);
    await assert.rejects(r.yarn.add(A, '2.0.0', unreviewed), /yarn 退出码 1/);
    assertReverted(r, before);
  }
});

test('yarn：换版本后复核不合格时，各包的文件夹、安装记录、依赖清单、yarn.lock 和 yarn 的安装状态恢复为换版本之前的内容，修改时间不变', async t => {
  const r = await linkedProject(t);
  const before = r.files();
  const state = path.join('.yarn', INSTALL_STATE);
  assert.equal(before[state]?.text, `${B}@1.0.0`);
  await assert.rejects(r.yarn.add(A, '2.0.0', () => {
    const now = r.files();
    assert.deepEqual([fs.readdirSync(r.project.folderOf(A)).sort(), r.project.dependencies()], [['2.0.0.js', 'package.json'], { [A]: '2.0.0', [B]: '1.0.0' }]);
    assert.equal(now[state]?.text, `${A}@2.0.0`);
    // 无关的包没有被 yarn 改动
    assert.deepEqual(Object.keys(now).filter(f => now[f]?.mtimeMs === before[f]?.mtimeMs), Object.keys(before).filter(f => f.includes(B)));
    return refuse();
  }), /^Error: 复核不合格$/);
  assertReverted(r, before);
});

test('yarn：预装组件的暂存文件夹不在另存的一份里，恢复时其中的文件保持不变', async t => {
  const r = await linkedProject(t);
  const held = path.join(r.root, HELD);
  putFolder(held, { 'before.txt': 'before' });
  const before = r.files();
  let kept: ReturnType<typeof stamped> = {};
  await assert.rejects(r.yarn.add(A, '2.0.0', () => {
    const copy = path.join(r.root, '.yarn', '.staging', 'copy', 'node_modules');
    assert.deepEqual(fs.readdirSync(copy).sort(), ['.yarn-state.yml', A, B, USED]);
    // 任务期间放进暂存文件夹的文件
    fs.writeFileSync(path.join(held, 'during.txt'), 'during');
    kept = stamped(held, ['before.txt', 'during.txt']);
    return refuse();
  }), /复核不合格/);
  assertReverted(r, before);
  assert.deepEqual([fs.readdirSync(held).sort(), stamped(held, ['before.txt', 'during.txt'])], [['before.txt', 'during.txt'], kept]);
});

test('yarn：此前没有安装的包安装失败时，它的文件夹、依赖清单和 yarn.lock 里的条目均不存在', async t => {
  const r = linkingYarn(t);
  await assert.rejects(r.yarn.add(A, '1.0.0', refuse), /复核不合格/);
  assert.deepEqual([Object.keys(r.files()), fs.readFileSync(path.join(r.root, 'yarn.lock'), 'utf8'), r.project.dependencies()], [['package.json', 'yarn.lock'], '', {}]);
  assert.deepEqual([fs.existsSync(r.project.modules), r.saved()], [false, []]);
  await r.yarn.add(B, '1.0.0', () => undefined);
  const before = r.files();
  for (const at of ['link', 'end'] as const) {
    r.fail(at);
    await assert.rejects(r.yarn.add(A, '1.0.0', unreviewed), /yarn 退出码 1/);
    assert.deepEqual([r.files(), fs.existsSync(r.project.folderOf(A)), r.project.dependencies()], [before, false, { [B]: '1.0.0' }]);
  }
});

test('yarn：运行满 10 分钟被终止时报超时，组件项目恢复为运行之前的内容', async t => {
  const clock = new ManualClock();
  const r = await linkedProject(t, { setTimer: clock.setTimer });
  const before = r.files();
  r.hang('link');
  const failed = assert.rejects(r.yarn.add(A, '2.0.0', unreviewed), /超过 10 分钟/);
  await until(() => r.runs.at(-1) === `${A}@2.0.0`);
  // 链接途中：用到的 npm 包只剩一部分文件，包的文件夹仍是此前的版本
  assert.deepEqual([fs.readdirSync(path.join(r.project.modules, USED)).sort(), fs.readdirSync(r.project.folderOf(A)).sort()], [['c.js', 'package.json'], ['1.0.0.js', 'package.json']]);
  clock.advance(10 * 60_000 - 1);
  assert.equal(r.killed(), false);
  clock.advance(1);
  await failed;
  assert.equal(r.killed(), true);
  assertReverted(r, before);
});

test('yarn：恢复时一个文件无法写回：其余文件仍恢复，错误和日志写明位置和原因，另存的一份保留；此后的任务和下次启动先恢复', async t => {
  const r = await linkedProject(t);
  const before = r.files();
  const stuck = path.join(USED, 'a.js');
  const at = path.join(r.project.modules, stuck);
  const copy = fs.copyFileSync.bind(fs);
  const busy = t.mock.method(fs, 'copyFileSync', (from: string, to: string) => {
    if (to === at) throw new Error('EBUSY: resource busy or locked');
    copy(from, to);
  });
  const unrestored = (e: Error): boolean => e.message.includes('组件项目有内容无法恢复') && e.message.includes(`${at}：EBUSY: resource busy or locked`);
  await assert.rejects(r.yarn.add(A, '2.0.0', refuse), (e: Error) => e.message.startsWith('复核不合格；') && unrestored(e));
  const differs = (): string[] => Object.keys(before).filter(f => r.files()[f]?.mtimeMs !== before[f]?.mtimeMs);
  assert.deepEqual([differs(), Object.keys(r.files()).length, r.saved()], [[path.join('node_modules', stuck)], Object.keys(before).length, ['.staging']]);
  assert.deepEqual(r.logs.filter(l => !l.startsWith('info ')), [`error cannot restore ${at}：EBUSY: resource busy or locked`]);
  // 仍无法恢复时不运行 yarn，也不卸载
  await assert.rejects(r.yarn.add(B, '2.0.0', unreviewed), unrestored);
  await assert.rejects(r.yarn.drop(B), unrestored);
  assert.deepEqual([r.runs.at(-1), differs(), r.project.dependencies()], [`${A}@2.0.0`, [path.join('node_modules', stuck)], { [A]: '1.0.0', [B]: '1.0.0' }]);
  busy.mock.restore();

  const logs: string[] = [];
  yarnAt(r.root, { log: (text, level) => logs.push(`${level ?? 'info'} ${text}`) }).yarn.recover();
  assert.deepEqual([r.files(), r.saved(), logs], [before, [], ['warn restored the component project after an interrupted install']]);
});

test('yarn：安装任务未结束时程序退出，下次启动把组件项目恢复为该任务之前的内容，无关的包的文件保持不变；没有未结束的任务时不做任何事', async t => {
  const r = await linkedProject(t);
  const before = r.files();
  // 复核期间的全部文件，相当于程序在此时退出
  const left = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  t.after(() => fs.rmSync(left, { recursive: true, force: true }));
  await r.yarn.add(A, '2.0.0', () => fs.cpSync(r.root, left, { recursive: true, preserveTimestamps: true }));
  const exited = projectFiles(left);
  assert.equal(exited[path.join('node_modules', A, 'package.json')]?.text, JSON.stringify({ name: A, version: '2.0.0' }));

  const logs: string[] = [];
  const { yarn } = yarnAt(left, { log: (text, level) => logs.push(`${level ?? 'info'} ${text}`) });
  yarn.recover();
  const restored = projectFiles(left);
  assert.deepEqual([texts(restored), yarnFolder(left)], [texts(before), []]);
  assert.deepEqual(Object.keys(restored).filter(f => restored[f]?.mtimeMs === exited[f]?.mtimeMs), Object.keys(before).filter(f => f.includes(B)));
  yarn.recover();
  assert.deepEqual([projectFiles(left), logs], [restored, ['warn restored the component project after an interrupted install']]);

  // 已结束的任务不受影响
  const after = r.files();
  r.yarn.recover();
  assert.deepEqual([r.files(), r.project.dependencies()], [after, { [A]: '2.0.0', [B]: '1.0.0' }]);
});

test('yarn：组件项目无法另存时不运行 yarn，直接报错；启动时不完整的另存直接清除，组件项目保持不变', async t => {
  const r = await linkedProject(t);
  const before = r.files();
  const copy = fs.promises.copyFile.bind(fs.promises);
  const full = t.mock.method(fs.promises, 'copyFile', (from: string, to: string) => (path.basename(from) === 'c.js' ? Promise.reject(new Error('ENOSPC: no space left on device')) : copy(from, to)));
  await assert.rejects(r.yarn.add(A, '2.0.0', unreviewed), { message: '安装之前无法另存组件项目，未运行 yarn：ENOSPC: no space left on device' });
  full.mock.restore();
  assert.deepEqual([r.files(), r.runs.at(-1), r.saved()], [before, `${B}@1.0.0`, []]);

  // 复制途中程序退出：没有「另存完整」的标记
  const part = path.join(r.root, '.yarn', '.staging', 'copy');
  fs.mkdirSync(part, { recursive: true });
  fs.writeFileSync(path.join(part, 'package.json'), JSON.stringify({ dependencies: {} }));
  const logs: string[] = [];
  yarnAt(r.root, { log: text => logs.push(text) }).yarn.recover();
  assert.deepEqual([r.files(), r.saved(), logs], [before, [], []]);
});

const DAY = 86_400_000;
const REGISTRY = 'https://example.com';
const market = (app = APP): Market => new Market(() => REGISTRY, app, systemClock.now);
// 单组件包里组件的名字；是组合包或没有合格的内容时为 null
const nameIn = (content: MarketContent | null): Text | null => (content?.kind === 'component' ? content.component.name : null);

// 仓库里一个包的信息：版本 → package.json 的字段(默认是皮肤 a.b，适用于 APP)和发布至今的天数(默认 3 天)；latest 是该标签指向的版本
function docOf(name: string, latest: string, versions: Record<string, { days?: number; pkg?: object }>): object {
  return {
    name, 'dist-tags': { latest },
    time: Object.fromEntries(Object.entries(versions).map(([v, { days = 3 }]) => [v, new Date(Date.now() - days * DAY).toISOString()])),
    versions: Object.fromEntries(Object.entries(versions).map(([v, { pkg }]) => [v, { version: v, license: 'MIT', ...peers(), foxpanel: { id: 'a.b', form: 'skin', name: `A ${v}` }, ...pkg }])),
  };
}
// 假的仓库：路径 → JSON；返回请求过的路径
function serve(t: TestContext, answers: Record<string, unknown>): string[] {
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', (input: string) => {
    const { pathname } = new URL(input);
    asked.push(pathname);
    return Promise.resolve(answers[pathname] === undefined ? new Response('', { status: 404 }) : new Response(JSON.stringify(answers[pathname])));
  });
  return asked;
}

test('市场：发布不满一天的版本不列，默认取能装的最新版；指定新版本时给出能装的时间，也不适用于当前程序时以不适用为原因', async t => {
  const doc = docOf(A, '1.1.0', { '1.0.0': {}, '1.1.0': { days: 1 / 24 }, '2.0.0': { days: 1 / 24, pkg: peers('^0.6.0') } });
  serve(t, { [`/${A}`]: doc });
  const a = await market().info(A);
  assert.deepEqual([a.version, a.versions, a.blocked], ['1.0.0', [{ version: '1.0.0', reason: null }], null]);
  const until = new Date(Date.parse((doc as { time: Record<string, string> }).time['1.1.0'] ?? '') + DAY).toISOString();
  assert.deepEqual((await market().info(A, '1.1.0')).blocked, { kind: 'fresh', until });
  assert.deepEqual((await market().info(A, '2.0.0')).blocked, { kind: 'unusable', reason: { kind: 'appOld', needs: '0.6.0' } });
});

test('市场：仓库没有给出发布时间的版本不列，指定它时不能安装，可以安装的时间为 null', async t => {
  serve(t, { [`/${A}`]: { ...docOf(A, '1.0.0', { '1.0.0': {} }), time: undefined } });
  const a = await market().info(A, '1.0.0');
  assert.deepEqual([a.versions, a.blocked, nameIn(a.content)], [[], { kind: 'fresh', until: null }, 'A 1.0.0']);
  await assert.rejects(market().info(A), /没有可用的版本/);
});

test('市场：各版本给出不能用于当前程序的原因；默认取 latest 标签的版本，它不适用时取最新的适用版本，都不适用时仍取它', async t => {
  serve(t, {
    [`/${A}`]: docOf(A, '2.0.0', {
      '0.9.0': { pkg: { peerDependencies: { vue: '^3.5.0' } } }, '1.0.0': { pkg: peers('^0.4.0-beta.1') }, '1.1.0': {}, '1.2.0': {}, '1.3.0': { pkg: { foxpanel: 5 } },
      '1.4.0': { pkg: { deprecated: 'x' } }, '2.0.0': { pkg: peers('^0.6.0') }, '3.0.0-beta.1': { pkg: peers('>=0.4.0') },
    }),
  });
  const a = await market().info(A);
  assert.deepEqual([a.version, a.blocked, nameIn(a.content)], ['1.2.0', null, 'A 1.2.0']);
  assert.deepEqual(a.versions, [
    { version: '3.0.0-beta.1', reason: { kind: 'invalid', errors: [`sdk 的范围 >=0.4.0 含 ${APP} 之前的程序版本，那些版本不认识这份清单`] } },
    { version: '2.0.0', reason: { kind: 'appOld', needs: '0.6.0' } },
    { version: '1.3.0', reason: { kind: 'invalid', errors: ['package.json 没有合格的 foxpanel 字段'] } },
    { version: '1.2.0', reason: null }, { version: '1.1.0', reason: null },
    { version: '1.0.0', reason: { kind: 'appNew', range: '^0.4.0-beta.1' } },
    { version: '0.9.0', reason: { kind: 'missing' } },
  ]);
  // 指定的版本不适用时仍返回该版本，并带原因
  const picked = await market().info(A, '2.0.0');
  assert.deepEqual([picked.version, picked.blocked, nameIn(picked.content)], ['2.0.0', { kind: 'unusable', reason: { kind: 'appOld', needs: '0.6.0' } }, 'A 2.0.0']);
  assert.equal((await market('0.6.0').info(A)).version, '2.0.0');
  const none = await market('0.7.0').info(A);
  assert.deepEqual([none.version, none.blocked], ['2.0.0', { kind: 'unusable', reason: { kind: 'appNew', range: '^0.6.0' } }]);
  await assert.rejects(market().info(A, '9.9.9'), /不存在版本 9\.9\.9/);
});

// 搜索结果里的一个包
const hit = (name: string, version: string, monthly = 0): object => ({ package: { name, version, description: 'A', date: 'now', publisher: { username: 'yanuo' } }, downloads: { monthly } });

test('市场：按关键词搜索，只列包名合规则、最新版带 foxpanel 字段的包', async t => {
  const answers: Record<string, unknown> = {
    '/-/v1/search': { objects: [hit(A, '1.0.0', 5), hit('foxpanel-component-b', '1.0.0'), hit('other-package', '1.0.0')] },
    [`/${A}/1.0.0`]: { ...peers(), foxpanel: { id: 'a.b', form: 'skin', name: 'A' } },
    '/foxpanel-component-b/1.0.0': { ...peers(), component: { id: 'a.c', form: 'skin', name: 'B' } },
  };
  const urls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    urls.push(url);
    return new Response(JSON.stringify(answers[url.pathname] ?? {}));
  });
  const items = await market().search(false);
  assert.equal(urls[0]?.pathname, '/-/v1/search');
  assert.equal(urls[0]?.searchParams.get('text'), `keywords:${KEYWORD}`);
  assert.ok(urls[0]?.search.includes('keywords%3Afoxpanel-component'));
  assert.deepEqual(urls.slice(1, 3).map(u => u.pathname).sort(), [`/${A}/1.0.0`, '/foxpanel-component-b/1.0.0']);
  assert.deepEqual(items.map(i => [i.name, i.version, i.reason, i.publisher, i.downloads, i.content]),
    [[A, '1.0.0', null, 'yanuo', 5, { kind: 'component', component: { id: 'a.b', form: 'skin', name: 'A', code: false } }]]);
});

test('市场列表：最新版不适用于当前程序时列出较早的适用版本；没有适用的版本、读不到各版本时列出最新版和原因', async t => {
  const names = ['foxpanel-component-earlier', 'foxpanel-component-none', 'foxpanel-component-offline', 'foxpanel-component-fits'];
  const [earlier = '', none = '', offline = '', fits = ''] = names;
  const latest = (name: string, host: object): object => ({ [`/${name}/2.0.0`]: { ...host, foxpanel: { id: 'a.b', form: 'skin', name: 'latest' } } });
  const needs = peers('^0.6.0');
  const doc = docOf(earlier, '2.0.0', { '1.0.0': {}, '1.1.0': {}, '1.2.0': { days: 0 }, '2.0.0': { pkg: needs } });
  const asked = serve(t, {
    '/-/v1/search': { objects: names.map((name, i) => hit(name, '2.0.0', 9 - i)) },
    ...latest(earlier, needs), ...latest(none, needs), ...latest(offline, {}), ...latest(fits, peers()),
    [`/${earlier}`]: doc,
    [`/${none}`]: docOf(none, '2.0.0', { '1.0.0': { pkg: peers('^0.4.0') }, '2.0.0': { pkg: needs } }),
  });
  const items = await market().search(false);
  assert.deepEqual(items.map(i => [i.name, i.version, nameIn(i.content), i.reason]), [
    [earlier, '1.1.0', 'A 1.1.0', null], [none, '2.0.0', 'latest', { kind: 'appOld', needs: '0.6.0' }],
    [offline, '2.0.0', 'latest', { kind: 'missing' }], [fits, '2.0.0', 'latest', null],
  ]);
  assert.deepEqual([items[0]?.date, items[1]?.date], [(doc as { time: Record<string, string> }).time['1.1.0'], 'now']);
  // 最新版适用时不读各版本
  assert.equal(asked.includes(`/${fits}`), false);
});

test('打包：生成的 package.json 带包名、关键词、SDK 范围和 foxpanel 字段，市场能够正确读取', async t => {
  const r = parseManifest({ id: 'yanuo.skin-warm', name: { 'zh-Hans': '暖色', en: 'Warm' }, version: '1.2.0', author: 'yanuo', license: 'MIT', skin: 'skin.css' });
  assert.ok(r.ok);
  const files = ['component.json', 'skin.css'];
  const pkg = packageOf({}, r.manifest, files, false, SDK);
  assert.equal(pkg.name, 'foxpanel-component-yanuo-skin-warm');
  assert.ok(PACKAGE_NAME.test(pkg.name));
  assert.deepEqual([pkg['version'], pkg['type'], pkg['description'], pkg['files']], ['1.2.0', 'module', '暖色', files]);
  assert.deepEqual(pkg['keywords'], [KEYWORD]);
  assert.deepEqual(pkg['peerDependencies'], { [SDK_PACKAGE]: SDK });
  assert.deepEqual(parseSummary(pkg['foxpanel']), { id: 'yanuo.skin-warm', form: 'skin', name: { 'zh-Hans': '暖色', en: 'Warm' }, code: false });

  // 以作者的 package.json 为基础：保留包名、关键词和依赖，private、devDependencies、scripts 不进入包
  const own = { name: '@yanuo/foxpanel-component-warm', private: true, keywords: ['skin', KEYWORD], peerDependencies: { vue: '^3.5.0' }, devDependencies: { vite: '^7.0.0' }, scripts: { build: 'vite build' } };
  const scoped = packageOf(own, r.manifest, files, true, SDK);
  assert.equal(scoped.name, '@yanuo/foxpanel-component-warm');
  assert.deepEqual(scoped['keywords'], [KEYWORD, 'skin']);
  assert.deepEqual(scoped['peerDependencies'], { vue: '^3.5.0', [SDK_PACKAGE]: SDK });
  assert.ok(isObject(scoped['foxpanel']) && scoped['foxpanel']['code'] === true);
  for (const k of ['private', 'devDependencies', 'scripts']) assert.ok(!(k in scoped), k);
  assert.throws(() => packageOf({ name: 'warm-skin' }, r.manifest, files, false, SDK), /foxpanel-component-<名字>/);

  // 以生成的 package.json 作为仓库的响应，市场将其识别为可安装的组件
  const doc = { name: pkg.name, 'dist-tags': { latest: '1.2.0' }, time: { '1.2.0': new Date(Date.now() - 3 * 86_400_000).toISOString() }, versions: { '1.2.0': pkg } };
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(doc)));
  const info = await market().info(pkg.name);
  assert.deepEqual([info.version, info.blocked, info.content], ['1.2.0', null, { kind: 'component', component: parseSummary(pkg['foxpanel']) }]);
});

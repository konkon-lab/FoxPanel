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
    assert.ok(!('kind' in summary));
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
    project, yarn: 'yarn.cjs', fork: () => assert.fail('不应运行 yarn'), registry: () => 'https://example.com', scripts: () => false,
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

// 假的 yarn(在本进程里)：add 把包的文件夹换成新的一份并写项目文件，失败时以退出码 1 结束；install 只记下运行时的依赖清单。
// deps 是包里的 package.json 写的依赖
function linkingYarn(t: TestContext, deps: Record<string, string> = {}): {
  root: string; dir: string; project: ComponentProject; yarn: Yarn; runs: string[]; logs: string[]; fail: (cmd: string) => void;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runs: string[] = [];
  const logs: string[] = [];
  let failing = '';
  const fork: YarnFork = (_script, args) => {
    const p = new EventEmitter();
    const [cmd = '', spec = ''] = args;
    if (cmd === 'add') {
      const [name = '', version = ''] = spec.split('@');
      const to = path.join(root, 'node_modules', name);
      fs.rmSync(to, { recursive: true, force: true });
      fs.mkdirSync(to, { recursive: true });
      fs.writeFileSync(path.join(to, 'package.json'), JSON.stringify({ name, version, dependencies: deps }));
      fs.writeFileSync(path.join(to, `${version}.js`), version);
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { [name]: version } }));
      fs.writeFileSync(path.join(root, 'yarn.lock'), spec);
      fs.writeFileSync(path.join(root, 'node_modules', '.yarn-state.yml'), spec);
    }
    runs.push(cmd === 'add' ? `add ${spec}` : `${cmd} ${JSON.stringify(project.dependencies())}`);
    setImmediate(() => p.emit('exit', cmd === failing ? 1 : 0));
    return { stdout: null, stderr: null, once: (event, fn) => p.once(event, fn), kill: () => true };
  };
  const { project, yarn } = yarnAt(root, { fork, log: (text, level) => logs.push(`${level ?? 'info'} ${text}`) });
  return { root, dir: project.folderOf('foxpanel-component-a'), project, yarn, runs, logs, fail: cmd => { failing = cmd; } };
}

const refuse = (): never => { throw new Error('复核不合格'); };

test('yarn：换版本后复核不合格时换回此前的版本，文件夹、修改时间、依赖清单和 yarn.lock 均与换版本之前一致', async t => {
  const r = linkingYarn(t);
  const name = 'foxpanel-component-a';
  assert.equal(await r.yarn.add(name, '1.0.0', () => fs.readdirSync(r.dir).length), 2);
  const past = new Date('2026-01-01T00:00:00Z');
  fs.utimesSync(path.join(r.dir, '1.0.0.js'), past, past);
  await assert.rejects(r.yarn.add(name, '2.0.0', () => {
    assert.deepEqual(fs.readdirSync(r.dir).sort(), ['2.0.0.js', 'package.json']);
    return refuse();
  }), /复核不合格/);
  assert.deepEqual([fs.readdirSync(r.dir).sort(), fs.statSync(path.join(r.dir, '1.0.0.js')).mtimeMs], [['1.0.0.js', 'package.json'], past.getTime()]);
  assert.deepEqual([r.project.dependencies(), fs.readFileSync(path.join(r.root, 'yarn.lock'), 'utf8')], [{ [name]: '1.0.0' }, `${name}@1.0.0`]);
  // yarn 的安装记录与文件夹不一致，已删除；包没有依赖时不再运行 yarn
  assert.equal(fs.existsSync(path.join(r.root, 'node_modules', '.yarn-state.yml')), false);
  assert.deepEqual(r.runs, [`add ${name}@1.0.0`, `add ${name}@2.0.0`]);
  assert.deepEqual(fs.readdirSync(path.join(r.root, '.yarn')), []);
});

test('yarn：yarn 失败时同样换回此前的版本；此前没有安装的包复核不合格时移除', async t => {
  const r = linkingYarn(t);
  const name = 'foxpanel-component-a';
  await assert.rejects(r.yarn.add(name, '1.0.0', refuse), /复核不合格/);
  assert.deepEqual([r.project.dependencies(), fs.existsSync(r.dir)], [{}, false]);
  await r.yarn.add(name, '1.0.0', () => undefined);
  r.fail('add');
  await assert.rejects(r.yarn.add(name, '2.0.0', () => assert.fail('yarn 失败时不复核')));
  assert.deepEqual([r.project.dependencies(), fs.readdirSync(r.dir).sort()], [{ [name]: '1.0.0' }, ['1.0.0.js', 'package.json']]);
});

test('yarn：换版本未完成时程序退出，下次启动换回此前的版本，依赖清单写该版本；没有未完成的则保持不变', async t => {
  const r = linkingYarn(t);
  const name = 'foxpanel-component-a';
  await r.yarn.add(name, '1.0.0', () => undefined);
  // 复核期间的全部文件，相当于程序在此时退出
  const left = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  t.after(() => fs.rmSync(left, { recursive: true, force: true }));
  await r.yarn.add(name, '2.0.0', () => fs.cpSync(r.root, left, { recursive: true }));

  const logs: string[] = [];
  const { project, yarn } = yarnAt(left, { log: (text, level) => logs.push(`${level ?? 'info'} ${text}`) });
  assert.deepEqual(project.dependencies(), { [name]: '2.0.0' });
  yarn.recover();
  assert.deepEqual([project.dependencies(), fs.readdirSync(project.folderOf(name)).sort()], [{ [name]: '1.0.0' }, ['1.0.0.js', 'package.json']]);
  assert.deepEqual([fs.readdirSync(path.join(left, '.yarn')), fs.readdirSync(project.modules)], [[], [name]]);
  yarn.recover();
  assert.deepEqual([project.dependencies(), logs], [{ [name]: '1.0.0' }, [`warn restored ${name} 1.0.0 after an interrupted install`]]);

  // 已完成的换版本不受影响
  r.yarn.recover();
  assert.deepEqual([r.project.dependencies(), fs.readdirSync(r.dir).sort()], [{ [name]: '2.0.0' }, ['2.0.0.js', 'package.json']]);
});

test('yarn：换回的包写有依赖时按恢复的依赖清单重新安装；重新安装失败时记错误日志，抛出的仍是复核的异常', async t => {
  const r = linkingYarn(t, { 'left-pad': '1.0.0' });
  const name = 'foxpanel-component-a';
  await r.yarn.add(name, '1.0.0', () => undefined);
  await assert.rejects(r.yarn.add(name, '2.0.0', refuse), /复核不合格/);
  assert.equal(r.runs.at(-1), `install ${JSON.stringify({ [name]: '1.0.0' })}`);
  r.fail('install');
  await assert.rejects(r.yarn.add(name, '2.0.0', refuse), /复核不合格/);
  assert.match(r.logs.at(-1) ?? '', new RegExp(`^error cannot restore the dependencies of ${name}`));
  assert.deepEqual(fs.readdirSync(r.dir).sort(), ['1.0.0.js', 'package.json']);
});

test('yarn：运行满 10 分钟被终止时报超时，package.json 恢复到运行前的状态', async () => {
  const clock = new ManualClock();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-yarn-'));
  const dir = path.join(root, 'components');
  let killed = false;
  // 不会自行退出的模拟进程：修改 package.json 后保持运行，收到 kill 时才退出(退出码 null)
  const fork: YarnFork = (_script, _args, o) => {
    const p = new EventEmitter();
    fs.writeFileSync(path.join(o.cwd, 'package.json'), JSON.stringify({ dependencies: { half: '1' } }));
    return {
      stdout: null, stderr: null, once: (event, fn) => p.once(event, fn),
      kill: () => {
        killed = true;
        queueMicrotask(() => p.emit('exit', null));
        return true;
      },
    };
  };
  const { project, yarn } = yarnAt(dir, { fork, setTimer: clock.setTimer });
  const run = yarn.add('foxpanel-component-a', '1.0.0', () => undefined);
  const failed = assert.rejects(run, /超过 10 分钟/);
  // 排队的任务在微任务中才启动进程
  await new Promise(r => setImmediate(r));
  assert.deepEqual(project.dependencies(), { half: '1' });
  clock.advance(10 * 60_000 - 1);
  assert.equal(killed, false);
  clock.advance(1);
  await failed;
  assert.equal(killed, true);
  assert.deepEqual(project.dependencies(), {});
  fs.rmSync(root, { recursive: true, force: true });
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
const A = 'foxpanel-component-a';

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
  const items = await market().search();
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
  const items = await market().search();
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

// 组合包：从 npm 装、换版本、卸载，分组里的位置，预装的组合包取代旧的单组件包，开发文件夹。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ComponentManager } from '../src/main/components/manager.ts';
import { electron, FakeProcess, invoke, ipc, resetElectron, system, writeComponent } from './comp-helpers.ts';
import { readComponents } from '../src/main/components/settings.ts';
import { systemProgram } from '../src/main/paths.ts';
import type { ComponentGroup, ComponentList, ComponentSettings, GroupItem, InstallResult } from '../src/shared/public/components.ts';
import type { FoxApi } from '../src/shared/public/fox.ts';
import { BUS_COMPONENT_REMOVED, IPC } from '../src/shared/types.ts';
import { ManualClock } from './manual-clock.ts';
import { folderOf, packSummary, writePack, type PackFixture } from './pack-helpers.ts';
import { APP, peers } from './sdk-fixture.ts';

const PACK = 'foxpanel-pack-x';
const IDS = ['test.main', 'test.tts', 'test.asr'];

// 设置的 Schema：一个数字、一个 secret
const config = { type: 'object', dict: { n: { type: 'number', meta: { description: 'n', default: 1 } }, apiKey: { type: 'string', meta: { description: 'k', role: 'secret' } } } };

interface Rig {
  root: string;
  dir: string;                       // 组件目录
  packs: string;                     // 预装的组合包
  manager: InstanceType<typeof ComponentManager>;
  settings(): ComponentSettings;
  changed: number[];                 // 每通知宿主一次「组件变了」记一项
  bus: [string, unknown][];
  logs: [text: string, source: string | undefined][];
  list(): Promise<ComponentList>;
  ids(): Promise<string[]>;          // 列表里的组件 id(排好序)
}

// 基于临时数据文件夹的组件管理；prepare 在启动前向组件目录写入文件，saved 为配置文件中的组件设置
function rig(t: TestContext, prepare: (dir: string) => void = () => undefined, saved: Record<string, unknown> = {}, workspace = false): Rig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-packs-manager-'));
  const pre = path.join(root, 'pre');
  const packs = path.join(root, 'packs');
  const dir = path.join(root, 'data', 'components');
  fs.mkdirSync(pre);
  fs.mkdirSync(dir, { recursive: true });
  prepare(dir);
  let settings = readComponents(saved);
  const changed: number[] = [];
  const bus: [string, unknown][] = [];
  const logs: Rig['logs'] = [];
  const manager = new ComponentManager({
    ...system,
    userData: path.join(root, 'data'), preinstalled: pre, packs, workspace, extra: [], yarn: 'yarn.cjs', version: APP,
    get: () => settings, changed: () => { changed.push(changed.length); }, bus: (channel, data) => bus.push([channel, data]),
    save: s => { settings = s; },
    host: () => ({ status: 'idle', errors: new Map(), restart: () => undefined }),
    send: () => undefined, pageErrors: () => new Map(), clock: new ManualClock(Date.now()), log: (text, _level, source) => { logs.push([text, source]); },
  });
  resetElectron();
  manager.registerIpc(ipc);
  t.after(() => {
    manager.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const list = (): Promise<ComponentList> => invoke(IPC.compList) as Promise<ComponentList>;
  return { root, dir, packs, manager, settings: () => settings, changed, bus, logs, list, ids: async () => (await list()).rows.map(x => x.id).sort() };
}

// 假的 yarn：add 往 package.json 写依赖，并把组合包 fixture 放进 node_modules/<包名>(先删掉旧的)；下一轮事件循环以退出码 0 退出
function fakeYarn(fixture: PackFixture, after: (cwd: string) => void = () => undefined): typeof electron.fork {
  return (_file, args, opts) => {
    const p = new FakeProcess();
    const cwd = opts.cwd ?? '';
    const [, cmd, arg = ''] = args;
    assert.equal(cmd, 'add');
    const at = arg.lastIndexOf('@');
    const name = arg.slice(0, at);
    const file = path.join(cwd, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { dependencies: Record<string, string> };
    pkg.dependencies[name] = arg.slice(at + 1);
    fs.writeFileSync(file, JSON.stringify(pkg));
    const dest = path.join(cwd, 'node_modules', ...name.split('/'));
    fs.rmSync(dest, { recursive: true, force: true });
    writePack(dest, { pkg: name, ...fixture });
    after(cwd);
    setImmediate(() => p.emit('exit', 0));
    return p;
  };
}

const noYarn: typeof electron.fork = () => { throw new Error('不应运行 yarn'); };

// 仓库里包 name 的包信息(各版本都发布满一天)：版本 → foxpanel 字段
function infoOf(name: string, versions: Record<string, object>): object {
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  return {
    name, 'dist-tags': { latest: Object.keys(versions).at(-1) }, time: Object.fromEntries(Object.keys(versions).map(v => [v, old])),
    versions: Object.fromEntries(Object.entries(versions).map(([v, foxpanel]) => [v, { version: v, license: 'MIT', ...peers(), foxpanel }])),
  };
}

// 仓库里只有 PACK 一个包：版本 → 摘要里的组件 id
function registry(t: TestContext, versions: Record<string, readonly string[]>, main?: string): void {
  const doc = infoOf(PACK, Object.fromEntries(Object.entries(versions).map(([v, ids]) => [v, packSummary(ids, main)])));
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(doc))));
}

const add = (version = '1.0.0'): Promise<unknown> => invoke(IPC.compNpm, { op: 'add', name: PACK, version });
const group = (id: string, items: string[]): ComponentGroup => ({ id, name: id, items });

test('从 npm 安装组合包：包内组件全部安装，按包内顺序排在末尾，清单声明默认停用的组件保持停用；仅发布一次，日志的来源是主组件', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.old'));
  r.manager.start();
  electron.fork = fakeYarn({ members: ['test.main', { id: 'test.tts', extra: { enabled: false } }, 'test.asr'], main: 'test.main' });
  registry(t, { '1.0.0': IDS }, 'test.main');
  assert.deepEqual(await add(), { ok: true });
  assert.deepEqual(r.logs.at(-1), [`installed ${PACK}@1.0.0`, 'test.main']);
  assert.deepEqual([r.settings().groups, r.settings().off], [['test.old', ...IDS], ['test.tts']]);
  assert.equal(r.changed.length, 1);
  const list = await r.list();
  assert.deepEqual(list.rows.map(x => [x.id, x.pack, x.npm, x.on]), [
    ['test.old', undefined, undefined, true], ['test.main', PACK, PACK, true], ['test.tts', PACK, PACK, false], ['test.asr', PACK, PACK, true],
  ]);
  assert.deepEqual(list.packs, [{ name: PACK, title: 'Pack', version: '1.0.0', main: 'test.main', ids: IDS, lead: 'test.main' }]);
  assert.equal(r.manager.store.get('test.tts')?.dir, path.join(r.dir, 'node_modules', PACK, 'tts'));
  assert.deepEqual(r.bus, []);
});

test('安装组合包：包内有不合格的组件、与 package.json 不一致或包名与内容不符时卸载整个包并报错，不保留任何组件', async t => {
  const invalid = (error: string): InstallResult => (
    { ok: false, unusable: { name: 'Pack', version: '1.0.0', ids: IDS, reason: { kind: 'invalid', errors: [error] } } }
  );
  const cases: [string, PackFixture, (cwd: string) => void, InstallResult][] = [
    ['组件不合格', { members: IDS }, cwd => {
      writeComponent(path.join(cwd, 'node_modules', PACK), 'test.tts', { sdk: undefined, slot: undefined, provides: { tts: {} }, extra: 1 }, 'tts');
    }, invalid('tts：未知字段 extra')],
    ['版本不一样', { members: IDS }, cwd => {
      writeComponent(path.join(cwd, 'node_modules', PACK), 'test.asr', { sdk: undefined, version: '1.0.1', slot: undefined, provides: { asr: {} } }, 'asr');
    }, invalid('asr：version 1.0.1 与包版本 1.0.0 不一致')],
    ['嵌套', { members: IDS }, cwd => fs.writeFileSync(path.join(cwd, 'node_modules', PACK, 'asr', 'pack.json'), '{}'), invalid('asr：组合包里不能再有组合包')],
    ['多了一个组件', { members: [...IDS, 'test.extra'] }, () => undefined, {
      ok: false, error: '包里组件的 id test.main、test.tts、test.asr、test.extra 和 package.json 写的 test.main、test.tts、test.asr 不一致',
    }],
    ['少了一个组件', { members: ['test.main', 'test.tts'] }, () => undefined, {
      ok: false, error: '包里组件的 id test.main、test.tts 和 package.json 写的 test.main、test.tts、test.asr 不一致',
    }],
    ['不是组合包', { members: IDS }, cwd => {
      fs.rmSync(path.join(cwd, 'node_modules', PACK), { recursive: true });
      writeComponent(path.join(cwd, 'node_modules'), 'test.main', {}, PACK);
    }, { ok: false, error: `${PACK} 的包名与包内容不一致：只有组合包(foxpanel-pack-)带 pack.json` }],
  ];
  for (const [name, fixture, after, result] of cases) {
    await t.test(name, async t2 => {
      const r = rig(t2, dir => writeComponent(dir, 'test.old'));
      r.manager.start();
      electron.fork = fakeYarn(fixture, after);
      registry(t2, { '1.0.0': IDS });
      assert.deepEqual(await add(), result);
      assert.deepEqual(await r.ids(), ['test.old']);
      assert.deepEqual([(await r.list()).packs, (await r.list()).unusable], [[], []]);
      assert.deepEqual([r.manager.project.dependencies(), r.settings().groups, r.settings().off], [{}, ['test.old'], []]);
      assert.equal(fs.existsSync(path.join(r.dir, 'node_modules', PACK)), false);
      assert.deepEqual(r.bus, []);
    });
  }
});

test('发布不满一天的版本不安装，不运行 yarn：报出可以安装的时间，仓库没有给出发布时间时报出无法确认', async t => {
  const r = rig(t);
  r.manager.start();
  electron.fork = noYarn;
  const at = new Date(Date.now() - 3_600_000);
  let time = { '1.0.0': at.toISOString() };
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify({ ...infoOf(PACK, { '1.0.0': packSummary(IDS) }), time }))));
  const until = new Date(at.getTime() + 86_400_000);
  assert.deepEqual(await add(), { ok: false, error: `${PACK}@1.0.0 发布未满一天，${until.toLocaleString()} 之后方可安装` });
  time = { '1.0.0': '' };
  assert.deepEqual(await add(), { ok: false, error: `仓库没有给出 ${PACK}@1.0.0 的发布时间，无法确认已发布满一天，不能安装` });
  assert.deepEqual([r.manager.project.dependencies(), r.changed], [{}, []]);
});

test('装组合包：里面的组件已经由组件目录里的文件夹或别的 npm 包提供时不安装，不运行 yarn；安装后发现重复时卸载整个包', async t => {
  const other = 'foxpanel-component-other';
  const r = rig(t, dir => {
    writeComponent(dir, 'test.tts', { config });
    writeComponent(path.join(dir, 'node_modules'), 'test.asr', {}, other);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [other]: '1.0.0' } }));
  }, { groups: ['test.tts', 'test.asr'], config: { 'test.tts': { n: 3 } } });
  r.manager.start();
  registry(t, { '1.0.0': IDS });
  electron.fork = noYarn;
  assert.deepEqual(await add(), { ok: false, error: `${PACK}@1.0.0 里的 test.tts、test.asr 和已安装的组件重复` });
  assert.equal(r.changed.length, 0);
  // 卸载这两个组件后可以安装
  assert.deepEqual(await invoke(IPC.compRemove, 'test.tts'), { ok: true });
  assert.deepEqual(await invoke(IPC.compRemove, 'test.asr'), { ok: true });
  // 运行 yarn 期间以 zip 安装了同 id 的组件：装完的检查发现重复
  const zip = path.join(r.root, 'main.zip');
  execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', writeComponent(path.join(r.root, 'src'), 'test.main', { config }), '.'], { windowsHide: true });
  electron.picked = { canceled: false, filePaths: [zip] };
  assert.equal((await invoke(IPC.compPick) as { ok: boolean }).ok, true);
  let installed: Promise<unknown> = Promise.resolve();
  electron.fork = fakeYarn({ members: IDS }, () => { installed = invoke(IPC.compInstall, true); });
  assert.deepEqual(await add(), { ok: false, error: `${PACK}@1.0.0 里的 test.main 和已安装的组件重复` });
  assert.deepEqual(await installed, { ok: true });
  assert.deepEqual(await r.ids(), ['test.main']);
  assert.deepEqual(r.manager.store.get('test.main')?.source, { kind: 'zip' });
  assert.deepEqual([r.manager.project.dependencies(), (await r.list()).packs], [{}, []]);
});

test('从 npm 装单组件包：它的 id 已由别的 npm 组合包提供时不安装，不运行 yarn；安装后发现重复时卸载该包，组合包保持安装', async t => {
  const one = 'foxpanel-component-tts';
  const r = rig(t);
  r.manager.start();
  const docs: Record<string, object> = {
    [one]: infoOf(one, { '1.0.0': { id: 'test.tts', form: 'service', name: 'TTS', code: true } }),
    [PACK]: infoOf(PACK, { '1.0.0': packSummary(IDS, 'test.main') }),
  };
  t.mock.method(globalThis, 'fetch', (url: string) => Promise.resolve(new Response(JSON.stringify(docs[path.posix.basename(url)]))));
  const addOne = (): Promise<unknown> => invoke(IPC.compNpm, { op: 'add', name: one, version: '1.0.0' });
  const duplicate = { ok: false, error: `${one}@1.0.0 里的 test.tts 和已安装的组件重复` };
  // 两个安装同时发起，均通过装之前的检查：组合包先装上，单组件包装完的检查发现重复，仅移除该包
  const addPack = fakeYarn({ members: IDS, main: 'test.main' });
  electron.fork = (file, args, opts) => {
    if (args.includes(`${PACK}@1.0.0`)) return addPack(file, args, opts);
    const p = new FakeProcess();
    const cwd = opts.cwd ?? '';
    assert.deepEqual(args.slice(1), ['add', `${one}@1.0.0`]);
    writeComponent(path.join(cwd, 'node_modules'), 'test.tts', { provides: { tts: {} } }, one);
    fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ dependencies: { [one]: '1.0.0', [PACK]: '1.0.0' } }));
    setImmediate(() => p.emit('exit', 0));
    return p;
  };
  assert.deepEqual(await Promise.all([add(), addOne()]), [{ ok: true }, duplicate]);
  assert.deepEqual(r.manager.project.dependencies(), { [PACK]: '1.0.0' });
  assert.equal(fs.existsSync(path.join(r.dir, 'node_modules', one)), false);
  assert.deepEqual([await r.ids(), r.manager.store.get('test.tts')?.source, (await r.list()).unusable], [[...IDS].sort(), { kind: 'npm', name: PACK }, []]);
  // 组合包装着：装之前就拒绝
  electron.fork = noYarn;
  const changed = r.changed.length;
  const before = r.settings();
  assert.deepEqual(await addOne(), duplicate);
  assert.deepEqual([r.changed.length, r.settings(), r.manager.project.dependencies()], [changed, before, { [PACK]: '1.0.0' }]);
});

test('包详情给出不能安装的原因，和安装的结果一致：被开发文件夹覆盖的 npm 包里的同 id 组件算重复，重复的先于不适用于当前程序', async t => {
  const other = 'foxpanel-pack-other';
  const r = rig(t, dir => {
    writePack(path.join(dir, 'node_modules', other), { members: ['test.tts'], pkg: other });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [other]: '1.0.0' } }));
  });
  r.manager.start();
  electron.fork = noYarn;
  await invoke(IPC.compSet, { kind: 'devMode', on: true });
  electron.picked = { canceled: false, filePaths: [writeComponent(path.join(r.root, 'dev'), 'test.tts')] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  assert.deepEqual((await r.list()).rows.map(x => [x.id, x.dev, x.npm]), [['test.tts', true, undefined]]);

  const one = 'foxpanel-component-tts';
  const docs: Record<string, object> = {
    [PACK]: infoOf(PACK, { '1.0.0': packSummary(IDS), '1.1.0': packSummary(['test.main']) }),
    [one]: infoOf(one, { '1.0.0': { id: 'test.tts', form: 'service', name: 'TTS', code: true } }),
    [other]: infoOf(other, { '1.0.0': packSummary(['test.tts']) }),
  };
  t.mock.method(globalThis, 'fetch', (url: string) => Promise.resolve(new Response(JSON.stringify(docs[path.posix.basename(url)]))));
  const blockedOf = async (name: string, version = '1.0.0'): Promise<unknown> => {
    const info = await invoke(IPC.marketInfo, name, version) as Awaited<ReturnType<FoxApi['marketInfo']>>;
    return info.ok ? info.pkg.blocked : info.error;
  };
  const duplicate = { kind: 'duplicate', ids: ['test.tts'] };
  for (const name of [PACK, one]) {
    assert.deepEqual(await blockedOf(name), duplicate);
    assert.deepEqual(await invoke(IPC.compNpm, { op: 'add', name, version: '1.0.0' }), { ok: false, error: `${name}@1.0.0 里的 test.tts 和已安装的组件重复` });
  }
  // 同一个包更换版本、没有重复的版本可以安装
  assert.deepEqual([await blockedOf(other), await blockedOf(PACK, '1.1.0')], [null, null]);
  // 重复而又不适用于当前程序的版本
  const old = infoOf(PACK, { '1.0.0': packSummary(IDS) }) as { versions: Record<string, object> };
  docs[PACK] = { ...old, versions: { '1.0.0': { ...old.versions['1.0.0'], ...peers('^0.1.0') } } };
  assert.deepEqual(await blockedOf(PACK), duplicate);
});

test('从源码运行：构建产物提供的同 id 组件不算重复，包详情和安装均不拒绝', async t => {
  const r = rig(t, () => undefined, {}, true);
  writePack(path.join(r.packs, 'x'), { pkg: 'foxpanel-pack-built', members: IDS });
  r.manager.start();
  registry(t, { '1.0.0': IDS });
  electron.fork = fakeYarn({ members: IDS });
  const info = await invoke(IPC.marketInfo, PACK) as Awaited<ReturnType<FoxApi['marketInfo']>>;
  assert.equal(info.ok && info.pkg.blocked, null);
  assert.deepEqual(await add(), { ok: true });
  assert.deepEqual(r.manager.project.dependencies(), { [PACK]: '1.0.0' });
});

test('安装组合包失败(包内组件的 id 与摘要不一致)：设置没有保存过，分组和选用记录和装之前一样', async t => {
  // test.old 是服务 tts 唯一的提供者；分组中保留一个已卸载组件的 id，与待安装包内的组件 id 相同
  const groups = [group('g', ['test.old', 'test.tts'])];
  const r = rig(t, dir => writeComponent(dir, 'test.old', { provides: { tts: {} } }), { groups });
  r.manager.start();
  const before = r.settings();
  assert.deepEqual([before.groups, before.chosen], [groups, {}]);
  electron.fork = fakeYarn({ members: [...IDS, 'test.extra'], main: 'test.main' });
  registry(t, { '1.0.0': IDS }, 'test.main');
  const result = await add() as { ok: boolean; error?: string };
  assert.match(result.error ?? '', /不一致/);
  assert.equal(r.settings(), before);
  assert.deepEqual([r.settings().groups, r.settings().chosen, r.settings().off], [groups, {}, []]);
  assert.deepEqual([await r.ids(), r.manager.project.dependencies()], [['test.old'], {}]);
  // 合格的包安装后再规整：此前唯一的提供者记为选用；领头组件排在顶层最后，包里别的组件随之移出分组
  electron.fork = fakeYarn({ members: IDS, main: 'test.main' });
  assert.deepEqual(await add(), { ok: true });
  assert.deepEqual([r.settings().groups, r.settings().chosen], [[group('g', ['test.old']), ...IDS], { tts: 'test.old' }]);
});

test('安装 zip：组件 id 属于已安装的 npm 组合包时在选择文件时即拒绝，不保留暂存文件；选择文件后才安装该组合包的，在确认安装时拒绝', async t => {
  const r = rig(t);
  r.manager.start();
  const zip = path.join(r.root, 'tts.zip');
  execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', writeComponent(path.join(r.root, 'src'), 'test.tts', { provides: { tts: {} } }), '.'], { windowsHide: true });
  const refused = { ok: false, error: `test.tts 属于已安装的组合包 ${PACK}，不能以 zip 安装；需先卸载该组合包` };
  electron.picked = { canceled: false, filePaths: [zip] };
  assert.equal((await invoke(IPC.compPick) as { ok: boolean }).ok, true);
  registry(t, { '1.0.0': IDS }, 'test.main');
  electron.fork = fakeYarn({ members: IDS, main: 'test.main' });
  assert.deepEqual(await add(), { ok: true });
  const before = r.settings();
  assert.deepEqual(await invoke(IPC.compInstall, true), refused);
  assert.deepEqual(await invoke(IPC.compPick), refused);
  assert.deepEqual(await invoke(IPC.compInstall, true), { ok: false, error: '尚未选择组件' });
  assert.deepEqual([fs.existsSync(path.join(r.dir, '.staging')), fs.existsSync(path.join(r.dir, 'test.tts'))], [false, false]);
  assert.deepEqual([r.settings(), r.manager.store.get('test.tts')?.source, (await r.list()).packs.map(p => p.ids)], [before, { kind: 'npm', name: PACK }, [IDS]]);
});

test('组合包更换版本：不视为与自身重复；包中移除的组件按卸载清理，新增的组件排在领头组件之后，其他组件的启停、设置和分组位置不变', async t => {
  const r = rig(t);
  r.manager.start();
  registry(t, { '1.0.0': IDS, '1.1.0': ['test.main', 'test.asr', 'test.mt'] }, 'test.main');
  const member = (id: string): { id: string; extra: Record<string, unknown> } => ({ id, extra: { config } });
  electron.fork = fakeYarn({ members: IDS.map(member), main: 'test.main' });
  assert.deepEqual(await add(), { ok: true });
  for (const id of ['test.tts', 'test.asr']) {
    assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id, values: { n: 7 } }), { ok: true });
    assert.deepEqual(await invoke(IPC.compSecret, id, 'apiKey', 'sk-1'), { ok: true });
    await invoke(IPC.storageCall, id, { op: 'set', key: 'k', value: 1 });
  }
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.asr', on: false }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'tts', id: 'test.tts' }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'groups', groups: [group('g', ['test.main'])] }), { ok: true });
  assert.deepEqual(r.settings().groups, [group('g', IDS)]);
  const before = r.changed.length;

  electron.fork = fakeYarn({ version: '1.1.0', members: ['test.main', 'test.asr', 'test.mt'].map(member), main: 'test.main' });
  assert.deepEqual(await add('1.1.0'), { ok: true });
  assert.equal(r.changed.length, before + 1);
  assert.deepEqual(await r.ids(), ['test.asr', 'test.main', 'test.mt']);
  const s = r.settings();
  assert.deepEqual([s.off, s.config, s.chosen], [['test.asr'], { 'test.asr': { n: 7 } }, {}]);
  assert.deepEqual([r.manager.secrets.has('test.tts', 'apiKey'), r.manager.secrets.has('test.asr', 'apiKey')], [false, true]);
  assert.equal(await invoke(IPC.storageCall, 'test.asr', { op: 'get', key: 'k' }), 1);
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.tts']]);
  // 新增组件随领头组件加入分组(已卸载组件的 id 保留在分组中，与卸载单个组件时相同)
  assert.deepEqual(s.groups, [group('g', ['test.main', 'test.asr', 'test.mt', 'test.tts'])]);
});

test('组合包更换版本后复核不合格：此前的版本、依赖清单、开关、设置、secret 和数据保持不变，组件仍在用', async t => {
  const r = rig(t);
  r.manager.start();
  registry(t, { '1.0.0': IDS, '1.1.0': IDS }, 'test.main');
  const members = IDS.map(id => ({ id, extra: { config } }));
  electron.fork = fakeYarn({ members, main: 'test.main' });
  assert.deepEqual(await add(), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.tts', values: { n: 7 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.tts', 'apiKey', 'sk-1'), { ok: true });
  await invoke(IPC.storageCall, 'test.tts', { op: 'set', key: 'k', value: 1 });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.asr', on: false }), { ok: true });
  const [before, rows] = [r.settings(), (await r.list()).rows];
  const reason = { kind: 'appOld', needs: '9.0.0' };
  electron.fork = fakeYarn({ version: '1.1.0', members, main: 'test.main', pack: { sdk: '^9.0.0' } });
  assert.deepEqual(await add('1.1.0'), { ok: false, unusable: { name: 'Pack', version: '1.1.0', ids: IDS, reason } });
  const list = await r.list();
  assert.deepEqual([list.rows, list.packs.map(p => p.version), list.unusable], [rows, ['1.0.0'], []]);
  assert.deepEqual([r.settings(), r.manager.project.dependencies(), r.bus], [before, { [PACK]: '1.0.0' }, []]);
  assert.equal(r.manager.secrets.has('test.tts', 'apiKey'), true);
  assert.equal(await invoke(IPC.storageCall, 'test.tts', { op: 'get', key: 'k' }), 1);
});

test('卸载组合包中的任一组件：卸载整个包，清除全部组件的设置、secret、数据和选用记录，各发送一条通知；仅发布一次', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.old'));
  r.manager.start();
  registry(t, { '1.0.0': IDS }, 'test.main');
  electron.fork = fakeYarn({ members: IDS.map(id => ({ id, extra: { config } })), main: 'test.main' });
  assert.deepEqual(await add(), { ok: true });
  for (const id of IDS) {
    assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id, values: { n: 7 } }), { ok: true });
    assert.deepEqual(await invoke(IPC.compSecret, id, 'apiKey', 'sk-1'), { ok: true });
    await invoke(IPC.storageCall, id, { op: 'set', key: 'k', value: 1 });
  }
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.asr', on: false }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'tts', id: 'test.tts' }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'main', id: 'test.main' }), { ok: true });
  const before = r.changed.length;
  electron.fork = noYarn;
  assert.deepEqual(await invoke(IPC.compRemove, 'test.tts'), { ok: true });
  assert.equal(r.changed.length, before + 1);
  assert.deepEqual(await r.ids(), ['test.old']);
  assert.deepEqual((await r.list()).packs, []);
  const s = r.settings();
  assert.deepEqual([s.off, s.config, s.chosen, r.manager.project.dependencies()], [[], {}, {}, {}]);
  assert.deepEqual(IDS.map(id => r.manager.secrets.has(id, 'apiKey')), [false, false, false]);
  for (const id of IDS) assert.equal(await invoke(IPC.storageCall, id, { op: 'get', key: 'k' }), null);
  assert.deepEqual(r.bus, IDS.map(id => [BUS_COMPONENT_REMOVED, id]));
  assert.equal(fs.existsSync(path.join(r.dir, 'node_modules', PACK)), false);
});

test('不能使用的组合包换成能用的版本：各组件的开关和设置保留，新版本里没有的组件按卸载清理', async t => {
  const members = IDS.map(id => ({ id, extra: { config } }));
  const r = rig(t);
  r.manager.start();
  registry(t, { '1.0.0': IDS, '1.1.0': ['test.main', 'test.asr'] }, 'test.main');
  electron.fork = fakeYarn({ members, main: 'test.main' });
  assert.deepEqual(await add(), { ok: true });
  for (const id of ['test.tts', 'test.asr']) assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id, values: { n: 7 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.tts', 'apiKey', 'sk-1'), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.asr', on: false }), { ok: true });
  writePack(path.join(r.dir, 'node_modules', PACK), { pkg: PACK, members, main: 'test.main', pack: { sdk: undefined } });
  r.manager.start();
  assert.deepEqual([(await r.list()).rows, (await r.list()).unusable.map(u => [u.npm, u.ids])], [[], [[PACK, IDS]]]);
  // 新版本的 test.main 清单写了默认停用：已装过的组件不受影响
  electron.fork = fakeYarn({ version: '1.1.0', members: [{ id: 'test.main', extra: { config, enabled: false } }, { id: 'test.asr', extra: { config } }], main: 'test.main' });
  assert.deepEqual(await add('1.1.0'), { ok: true });
  assert.deepEqual((await r.list()).rows.map(x => [x.id, x.on]), [['test.main', true], ['test.asr', false]]);
  assert.deepEqual([r.settings().config, r.manager.secrets.has('test.tts', 'apiKey')], [{ 'test.asr': { n: 7 } }, false]);
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.tts']]);
});

test('移除不能使用的组合包：按包里 pack.json 和各清单写的 id 清理', async t => {
  const r = rig(t);
  r.manager.start();
  registry(t, { '1.0.0': IDS });
  electron.fork = fakeYarn({ members: IDS.map(id => ({ id, extra: { config } })) });
  assert.deepEqual(await add(), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.asr', values: { n: 7 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.tts', 'apiKey', 'sk-1'), { ok: true });
  // 包不合格：一个组件的版本号与包的版本号不一致
  const at = path.join(r.dir, 'node_modules', PACK);
  writeComponent(at, 'test.main', { sdk: undefined, version: '9.0.0', slot: undefined, provides: { main: {} } }, 'main');
  r.manager.start();
  const list = await r.list();
  assert.deepEqual([list.rows, list.packs, list.unusable.map(u => [u.folder, u.npm, u.ids])], [[], [], [[at, PACK, IDS]]]);
  assert.deepEqual(await invoke(IPC.compRemoveUnusable, at), { ok: true });
  assert.deepEqual([r.settings().config, r.manager.secrets.has('test.tts', 'apiKey'), r.manager.project.dependencies()], [{}, false, {}]);
  assert.deepEqual(r.bus.map(([, id]) => id).sort(), [...IDS].sort());
  assert.deepEqual((await r.list()).unusable, []);
});

test('分组中的位置：页面单独移动子组件时恢复到领头组件之后；整体移动后保持位置，组件顺序随之改变，重启或启停组件均不改变', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.old'), { groups: [group('a', ['test.old']), group('b', [])] });
  r.manager.start();
  registry(t, { '1.0.0': IDS }, 'test.main');
  electron.fork = fakeYarn({ members: IDS, main: 'test.main' });
  assert.deepEqual(await add(), { ok: true });
  // 刚装上的排在顶层最后
  const added = [group('a', ['test.old']), group('b', []), ...IDS];
  assert.deepEqual(r.settings().groups, added);
  const set = (groups: GroupItem[]): Promise<unknown> => invoke(IPC.compSet, { kind: 'groups', groups });
  // 只拖了子组件进分组：领头的不在分组里，子组件也不在
  assert.deepEqual(await set([group('a', ['test.old', 'test.tts']), group('b', []), 'test.main', 'test.asr']), { ok: true });
  assert.deepEqual(r.settings().groups, added);
  // 标题行拖进分组：整包进去
  assert.deepEqual(await set([group('a', ['test.main', 'test.old']), group('b', [])]), { ok: true });
  assert.deepEqual(r.settings().groups, [group('a', [...IDS, 'test.old']), group('b', [])]);
  const rows = async (): Promise<string[]> => (await r.list()).rows.map(x => x.id);
  assert.deepEqual(await rows(), [...IDS, 'test.old']);
  // 子组件单独挪到别的分组
  assert.deepEqual(await set([group('a', ['test.main', 'test.tts', 'test.old']), group('b', ['test.asr'])]), { ok: true });
  assert.deepEqual(r.settings().groups, [group('a', [...IDS, 'test.old']), group('b', [])]);
  // 整体挪到另一个分组
  assert.deepEqual(await set([group('a', ['test.old']), group('b', IDS)]), { ok: true });
  const moved = [group('a', ['test.old']), group('b', IDS)];
  assert.deepEqual([r.settings().groups, await rows()], [moved, ['test.old', ...IDS]]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.main', on: false }), { ok: true });
  r.manager.start();
  assert.deepEqual([r.settings().groups, await rows(), r.settings().off], [moved, ['test.old', ...IDS], ['test.main']]);
  // 停用主组件不动别的组件的开关
  assert.deepEqual((await r.list()).rows.filter(x => x.pack === PACK).map(x => [x.id, x.on]), [['test.main', false], ['test.tts', true], ['test.asr', true]]);
});

test('预装的组合包取代旧的单组件包：组件的设置、secret、数据、开关和选用记录都还在，整包在主组件所在的分组；不发卸载通知；用户卸载过的组件随组合包装上时，按清单的声明默认停用', async t => {
  const old = (id: string): string => `foxpanel-component-${id.replace('.', '-')}`;
  const r = rig(t, dir => {
    for (const id of ['test.main', 'test.tts']) writeComponent(path.join(dir, 'node_modules'), id, { slot: undefined, provides: { [folderOf(id)]: {} }, config }, old(id));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [old('test.main')]: '1.0.0', [old('test.tts')]: '1.0.0' } }));
    fs.writeFileSync(path.join(dir, 'preinstalled-versions.json'), JSON.stringify(Object.fromEntries(IDS.map(id => [old(id), '1.0.0']))));
  }, {
    // test.asr 已卸载，分组树中保留它的位置
    off: ['test.tts'], config: { 'test.main': { n: 5 }, 'test.tts': { n: 6 } }, chosen: { tts: 'test.tts' },
    groups: [group('service', ['test.main']), group('output', ['test.tts', 'test.asr'])], names: { 'test.tts': '合成' },
  });
  r.manager.start();
  assert.deepEqual(await r.ids(), ['test.main', 'test.tts']);
  assert.deepEqual(await invoke(IPC.compSecret, 'test.main', 'apiKey', 'sk-1'), { ok: true });
  await invoke(IPC.storageCall, 'test.tts', { op: 'set', key: 'k', value: 1 });
  const before = r.settings();

  // 新版本程序附带组合包：包含已有的两个组件和卸载过的一个。test.main 的清单也声明默认停用，它已启用，保持不变
  writePack(path.join(r.packs, 'x'), { version: '2.0.0', pkg: PACK, main: 'test.main', members: [
    { id: 'test.main', extra: { config, enabled: false } }, { id: 'test.tts', extra: { config } }, { id: 'test.asr', extra: { enabled: false } },
  ] });
  electron.fork = noYarn;
  r.manager.start();
  assert.deepEqual(r.manager.project.dependencies(), { [PACK]: '2.0.0' });
  assert.deepEqual((await r.list()).rows.map(x => [x.id, x.version, x.npm, x.pack, x.on]), [
    ['test.main', '2.0.0', PACK, PACK, true], ['test.tts', '2.0.0', PACK, PACK, false], ['test.asr', '2.0.0', PACK, PACK, false],
  ]);
  const s = r.settings();
  assert.deepEqual([s.config, s.chosen, s.names], [before.config, before.chosen, before.names]);
  assert.deepEqual(s.off, ['test.tts', 'test.asr']);
  assert.deepEqual(s.groups, [group('service', IDS), group('output', [])]);
  assert.equal(r.manager.secrets.has('test.main', 'apiKey'), true);
  assert.equal(await invoke(IPC.storageCall, 'test.tts', { op: 'get', key: 'k' }), 1);
  assert.deepEqual(r.bus, []);
  assert.deepEqual((await r.list()).unusable, []);
  // 再次启动时不作任何改动
  r.manager.start();
  assert.deepEqual(r.settings(), s);
});

test('首次启动：分组依据预装列表，预装组合包中的主组件不移动', t => {
  const listed = [{ group: 'service', ids: ['test.main'] }, { group: 'output', ids: ['test.tts', 'test.asr'] }];
  const r = rig(t, dir => fs.writeFileSync(path.join(dir, '..', '..', 'pre', 'preinstalled.json'), JSON.stringify(listed)));
  writePack(path.join(r.packs, 'x'), { version: '2.0.0', pkg: PACK, main: 'test.main', members: IDS });
  electron.fork = noYarn;
  r.manager.start();
  assert.deepEqual(r.manager.project.dependencies(), { [PACK]: '2.0.0' });
  assert.deepEqual(r.settings().groups, [group('service', IDS), group('output', [])]);
});

test('从源码运行：直接读取构建产物中的组合包，其中的组件列入分组树，不可卸载', async t => {
  const r = rig(t, () => undefined, {}, true);
  writePack(path.join(r.packs, 'x'), { pkg: PACK, main: 'test.main', members: ['test.main', { id: 'test.tts', extra: { enabled: false } }] });
  r.manager.start();
  assert.deepEqual([r.settings().groups, r.settings().off, r.manager.project.dependencies()], [['test.main', 'test.tts'], ['test.tts'], {}]);
  assert.deepEqual((await r.list()).packs.map(p => [p.name, p.main, p.ids]), [[PACK, 'test.main', ['test.main', 'test.tts']]]);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.tts'), { ok: false, error: '从源码运行时，随程序附带的组件不能卸载' });
});

test('开发文件夹登记组合包的根目录：里面的组件都加载、列入分组树；卸载其中一个取消登记整个文件夹；不合格的不登记', async t => {
  const r = rig(t);
  r.manager.start();
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'devMode', on: true }), { ok: true });
  const dev = writePack(path.join(r.root, 'dev-pack'), { members: ['test.main', 'test.tts'], main: 'test.main', pkg: null });
  electron.picked = { canceled: false, filePaths: [dev] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  const list = await r.list();
  assert.deepEqual(list.rows.map(x => [x.id, x.dev, x.pack, x.folder]), [['test.main', true, 'dev-pack', path.join(dev, 'main')], ['test.tts', true, 'dev-pack', path.join(dev, 'tts')]]);
  assert.deepEqual(list.packs.map(p => [p.name, p.main, p.ids]), [['dev-pack', 'test.main', ['test.main', 'test.tts']]]);
  assert.deepEqual([r.settings().dev, r.settings().groups], [[dev], ['test.main', 'test.tts']]);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.tts'), { ok: true });
  assert.deepEqual([r.settings().dev, await r.ids()], [[], []]);
  assert.ok(fs.existsSync(path.join(dev, 'tts', 'component.json')));

  fs.rmSync(path.join(dev, 'tts', 'component.json'));
  assert.deepEqual(await invoke(IPC.compDevAdd), {
    ok: false, unusable: { name: 'Pack', version: '1.0.0', ids: ['test.main'], reason: { kind: 'invalid', errors: ['tts：缺少 component.json'] } },
  });
  assert.deepEqual(r.settings().dev, []);
});

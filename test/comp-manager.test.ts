import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { electron, FakeProcess, invoke, invokeFrom, ipc, refused, resetElectron, senders, system, writeComponent, writeNpmPackage } from './comp-helpers.ts';
import { POLICY } from '../src/main/ipc.ts';
import { ManualClock } from './manual-clock.ts';
import { ComponentManager, RELOAD_MS } from '../src/main/components/manager.ts';
import { panelPlans } from '../src/main/components/plans.ts';
import { readComponents } from '../src/main/components/settings.ts';
import { installPreinstalled } from '../src/main/components/preinstalled.ts';
import { ComponentProject } from '../src/main/components/project.ts';
import { reasonLog } from '../src/main/components/sdk-range.ts';
import { systemProgram } from '../src/main/paths.ts';
import type { ComponentList, ComponentPatch, ComponentSettings, InstallResult, UnusablePackage, UnusableReason } from '../src/shared/public/components.ts';
import { BUS_COMPONENT_REMOVED, DEFAULT_MARKET, IPC } from '../src/shared/types.ts';
import { APP, peers } from './sdk-fixture.ts';
import { until, untilUnchanged } from './wait.ts';

// 设置的 Schema：一个数字、一个 secret(share 有值时是共用的；expose 为 true 时两项都写 expose)
const config = (share?: string, expose = false): object => ({
  type: 'object',
  dict: {
    n: { type: 'number', meta: { description: 'n', default: 1, ...(expose ? { expose: true } : {}) } },
    apiKey: { type: 'string', meta: { description: 'k', role: 'secret', ...(share ? { share } : {}), ...(expose ? { expose: true } : {}) } },
  },
});

const PACKAGE = 'foxpanel-component-x';

// 假的 yarn：add 往 package.json 写依赖并把 manifest 放进 node_modules/<包名>；下一轮事件循环以退出码 0 退出
function fakeYarn(id: string, manifest: Record<string, unknown>): typeof electron.fork {
  return (_file, args, opts) => {
    const p = new FakeProcess();
    const cwd = opts.cwd ?? '';
    const [, cmd, arg = ''] = args;
    const file = path.join(cwd, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as { dependencies: Record<string, string> };
    assert.equal(cmd, 'add');
    const at = arg.lastIndexOf('@');
    const [name, version] = [arg.slice(0, at), arg.slice(at + 1)];
    pkg.dependencies[name] = version;
    writeNpmPackage(cwd, name, version, id, manifest);
    fs.writeFileSync(file, JSON.stringify(pkg));
    setImmediate(() => p.emit('exit', 0));
    return p;
  };
}

// 仓库里 PACKAGE 的包信息(发布满一天)；host 是 package.json 里写适用范围的字段
const registryDoc = (id: string, host: object = peers()): object => ({
  name: PACKAGE, 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': new Date(Date.now() - 3 * 86_400_000).toISOString() },
  versions: { '1.0.0': { version: '1.0.0', license: 'MIT', ...host, foxpanel: { id, form: 'part', of: 'sidepage', name: 'X' } } },
});

interface Rig {
  root: string;
  dir: string;                       // 组件目录
  manager: InstanceType<typeof ComponentManager>;
  clock: ManualClock;                // 重载的延迟和列表推送的合并用的时钟
  settings(): ComponentSettings;
  saves(): number;                   // 保存过几次设置
  scans(): number;                   // 扫描过几次
  changed: number[];                 // 每通知宿主一次「组件变了」记一项
  sent: [string, unknown][];         // 发给主窗口的消息
  bus: [string, unknown][];
  logs: string[];                    // 组件管理写的日志：级别、组件 id(没有时为空)和文字
  hostErrors: Map<string, string>;   // 组件进程里加载出错的组件(测试里可以改)
  pageErrors: Map<string, string>;   // 面板页面出错的组件(测试里可以改)
  disk: { error: string };           // 不为空时保存设置以它为原因失败(测试里可以改)
  list(): Promise<ComponentList>;
}

// 基于临时数据文件夹的组件管理；prepare 在启动前向组件目录(dir)和预装组件目录(pre)写入文件；
// extra 是只在这次运行加载的组件文件夹；workspace = 从源码运行(预装组件直接读 pre)；version 是程序版本
function rig(t: TestContext, prepare: (dir: string, pre: string) => void = () => undefined, extra: string[] = [], workspace = false, version = APP): Rig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-manager-'));
  const pre = path.join(root, 'pre');
  const dir = path.join(root, 'data', 'components');
  fs.mkdirSync(pre);
  fs.mkdirSync(dir, { recursive: true });
  prepare(dir, pre);
  let settings = readComponents(undefined);
  let saves = 0;
  const changed: number[] = [];
  const sent: [string, unknown][] = [];
  const bus: [string, unknown][] = [];
  const hostErrors = new Map<string, string>();
  const pageErrors = new Map<string, string>();
  const logs: string[] = [];
  const disk = { error: '' };
  const clock = new ManualClock(Date.now());
  const manager = new ComponentManager({
    ...system,
    userData: path.join(root, 'data'), preinstalled: pre, packs: path.join(root, 'packs'), workspace, extra, yarn: 'yarn.cjs', version,
    get: () => settings, changed: () => { changed.push(changed.length); }, bus: (channel, data) => bus.push([channel, data]),
    save: s => {
      if (disk.error) throw new Error(disk.error);
      settings = s;
      saves++;
    },
    host: () => ({ status: 'idle', errors: hostErrors, restart: () => undefined }),
    send: (channel, data) => { sent.push([channel, data]); }, pageErrors: () => pageErrors, clock,
    log: (text, level, id) => { logs.push([level ?? 'info', id ?? '', text].join(' ')); },
  });
  let scans = 0;
  const scan = manager.store.scan.bind(manager.store);
  manager.store.scan = (...args) => {
    scans++;
    scan(...args);
  };
  resetElectron();
  manager.registerIpc(ipc);
  t.after(() => {
    manager.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, dir, manager, clock, settings: () => settings, saves: () => saves, scans: () => scans, changed, sent, bus, logs, hostErrors, pageErrors, disk, list: () => invoke(IPC.compList) as Promise<ComponentList> };
}

const listEvents = (r: Rig): number => r.sent.filter(([channel]) => channel === IPC.compListEvent).length;
// 推给主窗口的各次页面组件计划
const windowPlans = (r: Rig): unknown[] => r.sent.filter(([channel]) => channel === IPC.windowPlanEvent).map(([, plan]) => plan);

test('启动时扫描一次；secret 解密完成后仅向主窗口推送列表', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.a', { config: config() }));
  r.manager.start();
  assert.equal(r.scans(), 1);
  await until(() => listEvents(r) === 1);
  assert.equal(r.scans(), 1);
  assert.equal(r.changed.length, 0);
});

test('修改设置、保存 secret 不触发重新扫描，仍正常发布；格式无效的变更不修改设置', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.a', { config: config() });
    fs.writeFileSync(path.join(writeComponent(dir, 'test.skin', { page: undefined, skin: 'skin.css' }), 'skin.css'), '');
  });
  r.manager.start();
  const quiet: ComponentPatch[] = [
    { kind: 'fold', key: 'u:g', folded: true },
    { kind: 'on', id: 'test.a', on: false },
    { kind: 'on', id: 'test.a', on: true },
    { kind: 'configs', id: 'test.a', values: { n: 2 } },
    { kind: 'name', id: 'test.a', name: '甲' },
    { kind: 'groups', groups: [{ id: 'g', name: '组', items: ['test.a'] }] },
    { kind: 'market', market: { registry: 'https://example.com', scripts: false } },
    { kind: 'none', key: 'skin:' },
  ];
  for (const patch of quiet) assert.deepEqual(await invoke(IPC.compSet, patch), { ok: true }, patch.kind);
  assert.deepEqual(await invoke(IPC.compSecret, 'test.a', 'apiKey', 'sk-abcdefgh'), { ok: true });
  assert.equal(r.scans(), 1);
  assert.equal(r.changed.length, quiet.length + 1);
  const row = (await r.list()).rows[0];
  assert.deepEqual([row?.config, row?.secrets, row?.secretHints], [{ n: 2 }, { apiKey: true }, { apiKey: 'sk-a••••••gh' }]);
  assert.deepEqual(r.settings().names, { 'test.a': '甲' });

  const before = r.settings();
  for (const bad of [{}, { kind: 'x' }, { kind: 'devMode', on: 1 }, { kind: 'fold', key: {}, folded: true }, null]) {
    const result = await invoke(IPC.compSet, bad) as { ok: boolean };
    assert.equal(result.ok, false, JSON.stringify(bad));
  }
  assert.equal(r.settings(), before);
  assert.deepEqual(await invoke(IPC.compSecret, 'test.a', 'n', 'x'), { ok: false, error: '设置项不存在' });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.a', 'apiKey', 5), { ok: false, error: '参数无效' });
  assert.equal(r.changed.length, quiet.length + 1);
  assert.equal(r.scans(), 1);
});

test('主窗口的改动保存失败：返回原因，设置不变、不发布，各写一行警告，针对一个组件的改动记在该组件名下', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.a', { config: config() }));
  r.manager.start();
  const before = r.settings();
  r.disk.error = 'disk full';
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.a', values: { n: 2 } }), { ok: false, error: 'disk full' });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.a', on: false }), { ok: false, error: 'disk full' });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'fold', key: 'u:g', folded: true }), { ok: false, error: 'disk full' });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.gone', on: true }), { ok: false, error: '组件不存在' });
  assert.deepEqual([r.settings(), r.changed.length], [before, 0]);
  assert.deepEqual(r.logs.filter(l => l.startsWith('warn')), [
    'warn test.a settings not saved: disk full', 'warn test.a settings not saved: disk full', 'warn  settings not saved: disk full', 'warn test.gone settings not saved: 组件不存在',
  ]);
  r.disk.error = '';
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.a', values: { n: 2 } }), { ok: true });
  assert.deepEqual([(await r.list()).rows[0]?.config, r.logs.filter(l => l.startsWith('warn')).length], [{ n: 2 }, 4]);
});

test('加密 secret 期间卸载该组件：保存失败，密钥不写入文件', async t => {
  const r = rig(t, dir => { writeComponent(dir, 'test.a', { config: config() }); });
  r.manager.start();
  let encrypted: (stored: string) => void = () => undefined;
  t.mock.method(system.cipher, 'encrypt', () => new Promise<string>(resolve => { encrypted = resolve; }));
  const saving = invoke(IPC.compSecret, 'test.a', 'apiKey', 'sk-abcdefgh');
  assert.deepEqual(await invoke(IPC.compRemove, 'test.a'), { ok: true });
  encrypted('sealed');
  assert.deepEqual(await saving, { ok: false, error: '设置项不存在' });
  assert.equal(r.manager.secrets.has('test.a', 'apiKey'), false);
  assert.ok(!fs.existsSync(path.join(r.root, 'data', 'secrets.json')));
});

test('开发者模式、开发文件夹的增减和改动都重新扫描；移除开发中的组件不删文件夹', async t => {
  const r = rig(t);
  const work = writeComponent(path.join(r.root, 'work'), 'test.dev');
  r.manager.start();
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'devMode', on: true }), { ok: true });
  assert.equal(r.scans(), 2);
  electron.picked = { canceled: false, filePaths: [work] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  assert.equal(r.scans(), 3);
  assert.deepEqual(r.manager.store.get('test.dev')?.source, { kind: 'dev', root: work });
  assert.deepEqual(r.settings().groups, ['test.dev']);
  // 文件夹里的文件改了：监视排定一次重载，过 RELOAD_MS 才进行
  writeComponent(path.join(r.root, 'work'), 'test.dev', { version: '1.1.0' });
  await until(() => r.clock.pending > 0);
  r.clock.advance(RELOAD_MS - 1);
  assert.equal(r.scans(), 3);
  await until(() => {
    r.clock.advance(RELOAD_MS);
    return r.manager.store.get('test.dev')?.manifest.version === '1.1.0';
  }, () => `version ${r.manager.store.get('test.dev')?.manifest.version ?? 'none'}, ${r.scans()} scans`);
  assert.ok(r.scans() > 3);
  let n = r.scans();
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'devMode', on: false }), { ok: true });
  assert.equal(r.scans(), ++n);
  assert.equal(r.manager.store.get('test.dev'), undefined);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'devMode', on: true }), { ok: true });
  assert.equal(r.scans(), ++n);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.dev'), { ok: true });
  assert.equal(r.scans(), ++n);
  assert.deepEqual([r.settings().dev, r.manager.store.all.length], [[], 0]);
  assert.ok(fs.existsSync(path.join(work, 'component.json')));
  assert.deepEqual(r.bus, []);
  // 选的文件夹不能使用：不登记，返回原因
  const bad = writeComponent(path.join(r.root, 'work'), 'test.bad', { version: 'x' });
  electron.picked = { canceled: false, filePaths: [bad] };
  assert.deepEqual(await invoke(IPC.compDevAdd), {
    ok: false, unusable: { name: 'test.bad', version: 'x', ids: ['test.bad'], reason: { kind: 'invalid', errors: ['version 应为 x.y.z 格式'] } },
  });
  electron.picked = { canceled: true, filePaths: [] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  assert.deepEqual(r.settings().dev, []);
});

test('列表里不能使用的包：带清单里的名称、版本、组件 id 和原因，npm 包带包名，开发文件夹带标记', async t => {
  const r = rig(t, dir => {
    writeComponent(path.join(dir, 'node_modules'), 'test.npm', { name: { 'zh-Hans': '甲', en: 'A' }, version: '1.2.0', slot: 5 }, PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.2.0' } }));
    fs.mkdirSync(path.join(dir, 'test.empty'));
  });
  const work = writeComponent(path.join(r.root, 'work'), 'test.dev');
  r.manager.start();
  await invoke(IPC.compSet, { kind: 'devMode', on: true });
  electron.picked = { canceled: false, filePaths: [work] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  writeComponent(path.join(r.root, 'work'), 'test.dev', { version: 'x' });
  await invoke(IPC.compSet, { kind: 'devMode', on: false });
  await invoke(IPC.compSet, { kind: 'devMode', on: true });
  const { rows, unusable } = await r.list();
  assert.deepEqual(rows, []);
  assert.deepEqual(unusable.map(({ reason, ...rest }) => ({ ...rest, kind: reason.kind })), [
    { folder: path.join(r.dir, 'test.empty'), name: 'test.empty', version: null, ids: ['test.empty'], dev: false, kind: 'invalid' },
    { folder: path.join(r.dir, 'node_modules', PACKAGE), name: { 'zh-Hans': '甲', en: 'A' }, version: '1.2.0', ids: ['test.npm'], dev: false, npm: PACKAGE, kind: 'invalid' },
    { folder: work, name: 'test.dev', version: 'x', ids: ['test.dev'], dev: true, kind: 'invalid' },
  ]);
});

test('不适用于当前程序的包：启动扫描、开发文件夹、zip、npm(下载之前和装完的复核)、随附的预装组件给出相同的原因，只报版本，不报不认识的字段', async t => {
  const cases: [name: string, sdk: unknown, reason: UnusableReason][] = [
    ['没有写', undefined, { kind: 'missing' }],
    ['留空', ' ', { kind: 'missing' }],
    ['不是文字', 5, { kind: 'invalid', errors: ['sdk 的 5 不是版本范围'] }],
    ['不是范围', 'newest', { kind: 'invalid', errors: ['sdk 的 "newest" 不是版本范围'] }],
    ['含不认识该清单的程序', '>=0.4.0', { kind: 'invalid', errors: [`sdk 的范围 >=0.4.0 含 ${APP} 之前的程序版本，那些版本不认识这份清单`] }],
    ['程序太旧', '^0.6.0', { kind: 'appOld', needs: '0.6.0' }],
    ['程序太新', '0.5.0-beta.1', { kind: 'appNew', range: '0.5.0-beta.1' }],
  ];
  for (const [name, sdk, reason] of cases) {
    await t.test(name, async t => {
      const manifest = { sdk, future: 1 };
      const r = rig(t, dir => { writeComponent(dir, 'test.scan', manifest); }, [], false, '0.5.3');
      const reasonOf = (result: unknown): UnusableReason | undefined => (result as { unusable?: UnusablePackage }).unusable?.reason;
      r.manager.start();
      assert.deepEqual((await r.list()).unusable.map(u => u.reason), [reason]);

      const src = writeComponent(path.join(r.root, 'work'), 'test.dev', manifest);
      electron.picked = { canceled: false, filePaths: [src] };
      assert.deepEqual(reasonOf(await invoke(IPC.compDevAdd)), reason);
      const zip = path.join(r.root, 'a.zip');
      execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
      electron.picked = { canceled: false, filePaths: [zip] };
      assert.deepEqual(reasonOf(await invoke(IPC.compPick)), reason);
      let doc = registryDoc('test.npm', sdk === undefined ? {} : peers(sdk));
      t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(doc))));
      electron.fork = () => assert.fail('下载之前即拒绝');
      const refused = await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' });
      assert.deepEqual(refused, { ok: false, unusable: { name: 'X', version: '1.0.0', ids: ['test.npm'], reason } });
      doc = registryDoc('test.npm');
      electron.fork = fakeYarn('test.npm', manifest);
      assert.deepEqual(reasonOf(await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' })), reason);

      const bundled = path.join(r.root, 'bundled');
      const logs: string[] = [];
      const log = (text: string): void => { logs.push(text); };
      writeComponent(bundled, 'test.pre', manifest);
      const dir = path.join(r.root, 'fresh');
      const project = new ComponentProject(dir, log);
      assert.deepEqual(installPreinstalled({ version: '0.5.3', bundled, packs: path.join(r.root, 'packs'), ids: ['test.pre'], project, log }), []);
      assert.deepEqual(logs, [`bundled package cannot be used: ${reasonLog(reason)}`]);
    });
  }
});

test('移除不能使用的组件按来源处理：npm 包从组件项目中卸载，开发文件夹只取消登记；均不影响同 id 的已装组件', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.dev');
    writeComponent(path.join(dir, 'node_modules'), 'test.dev', { version: 'x' }, PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.0.0' } }));
  });
  const work = writeComponent(path.join(r.root, 'work'), 'test.dev', { version: '2.0.0' });
  const pkg = path.join(r.dir, 'node_modules', PACKAGE);
  const version = (): string | undefined => r.manager.store.get('test.dev')?.manifest.version;
  const unusable = async (): Promise<[string, boolean][]> => (await r.list()).unusable.map(u => [u.folder, u.dev]);
  r.manager.start();
  await invoke(IPC.compSet, { kind: 'devMode', on: true });
  electron.picked = { canceled: false, filePaths: [work] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  assert.equal(version(), '2.0.0');
  // 登记之后清单变为不合格，使用已装的一份
  writeComponent(path.join(r.root, 'work'), 'test.dev', { version: 'x' });
  await invoke(IPC.compSet, { kind: 'devMode', on: false });
  await invoke(IPC.compSet, { kind: 'devMode', on: true });
  assert.equal(version(), '1.0.0');
  assert.deepEqual(await unusable(), [[pkg, false], [work, true]]);
  assert.deepEqual(await invoke(IPC.compRemoveUnusable, work), { ok: true });
  assert.deepEqual([r.settings().dev, fs.existsSync(path.join(work, 'component.json'))], [[], true]);
  assert.deepEqual(await unusable(), [[pkg, false]]);
  electron.fork = () => assert.fail('卸载不运行 yarn');
  assert.deepEqual(await invoke(IPC.compRemoveUnusable, pkg), { ok: true });
  assert.deepEqual([r.manager.project.dependencies(), fs.existsSync(pkg), await unusable()], [{}, false, []]);
  assert.deepEqual([version(), r.settings().groups, r.bus], ['1.0.0', ['test.dev'], []]);
});

// 组件的设置、secret、数据各写一份
async function fill(id: string): Promise<void> {
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id, values: { n: 7 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, id, 'apiKey', 'sk-1'), { ok: true });
  await invoke(IPC.storageCall, id, { op: 'set', key: 'k', value: 1 });
}
// 组件保存着的设置、secret、数据和关闭：[n 的值, 有 secret, 数据, 关着]
const kept = async (r: Rig, id: string): Promise<unknown[]> => [
  r.settings().config[id]?.['n'], r.manager.secrets.has(id, 'apiKey'), await invoke(IPC.storageCall, id, { op: 'get', key: 'k' }),
  r.settings().off.includes(id),
];
const GONE = [undefined, false, null, false];

test('移除不能使用的组件后清理它的设置、secret、数据和开关并经总线通知；同 id 的另一份装着时保留，那一份也移除后才清理', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.zip', { config: config() });
    writeComponent(dir, 'test.both', { config: config() });
    writeComponent(path.join(dir, 'node_modules'), 'test.both', { config: config() }, PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.0.0' } }));
  });
  r.manager.start();
  for (const id of ['test.zip', 'test.both']) await fill(id);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.zip', on: false }), { ok: true });
  // 三份均变为不能使用；test.zip 的清单无法读取，id 取自文件夹名
  const [zip, folder, pkg] = [path.join(r.dir, 'test.zip'), path.join(r.dir, 'test.both'), path.join(r.dir, 'node_modules', PACKAGE)];
  fs.writeFileSync(path.join(zip, 'component.json'), '{');
  writeComponent(r.dir, 'test.both', { sdk: undefined });
  writeComponent(path.join(r.dir, 'node_modules'), 'test.both', { sdk: '^9.0.0' }, PACKAGE);
  r.manager.start();
  assert.deepEqual((await r.list()).unusable.map(u => [u.folder, u.ids]).sort(), [[pkg, ['test.both']], [folder, ['test.both']], [zip, ['test.zip']]]);
  assert.deepEqual(await kept(r, 'test.zip'), [7, true, 1, true]);
  electron.fork = () => assert.fail('卸载不运行 yarn');

  assert.deepEqual(await invoke(IPC.compRemoveUnusable, zip), { ok: true });
  assert.deepEqual([await kept(r, 'test.zip'), r.bus], [GONE, [[BUS_COMPONENT_REMOVED, 'test.zip']]]);
  assert.deepEqual(await invoke(IPC.compRemoveUnusable, folder), { ok: true });
  assert.deepEqual([await kept(r, 'test.both'), r.bus.length], [[7, true, 1, false], 1]);
  assert.deepEqual(await invoke(IPC.compRemoveUnusable, pkg), { ok: true });
  assert.deepEqual([await kept(r, 'test.both'), r.bus.slice(1)], [GONE, [[BUS_COMPONENT_REMOVED, 'test.both']]]);
  assert.deepEqual([(await r.list()).unusable, r.manager.project.dependencies()], [[], {}]);
});

test('不能使用的组件换成能用的版本：开关、设置、secret 和数据保留；从 zip 和 npm 安装相同', async t => {
  const skin = { page: undefined, slot: undefined, skin: 'skin.css', config: config() };
  const cases: [string, (dir: string, id: string, manifest: Record<string, unknown>) => void, (r: Rig, id: string) => Promise<unknown>][] = [
    ['zip', (dir, id, manifest) => { writeComponent(dir, id, manifest); }, async (r, id) => {
      const src = writeComponent(path.join(r.root, 'src'), id, { ...skin, version: '2.0.0' });
      fs.writeFileSync(path.join(src, 'skin.css'), '');
      const zip = path.join(r.root, 'a.zip');
      execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
      electron.picked = { canceled: false, filePaths: [zip] };
      assert.equal((await invoke(IPC.compPick) as { ok: boolean }).ok, true);
      return invoke(IPC.compInstall, true);
    }],
    ['npm', (dir, id, manifest) => {
      writeComponent(path.join(dir, 'node_modules'), id, manifest, PACKAGE);
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '0.9.0' } }));
    }, (_r, id) => {
      electron.fork = fakeYarn(id, { ...skin, version: '1.0.0' });
      return invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' });
    }],
  ];
  for (const [name, write, update] of cases) {
    for (const on of [true, false]) {
      await t.test(`${name}，${on ? '开着' : '关着'}`, async t => {
        const r = rig(t, dir => write(dir, 'test.skin', { ...skin, version: '0.9.0' }));
        t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.skin')))));
        r.manager.start();
        await fill('test.skin');
        assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.skin', on }), { ok: true });
        // 程序升级后该版本不能使用
        write(r.dir, 'test.skin', { ...skin, version: '0.9.0', sdk: undefined });
        r.manager.start();
        assert.deepEqual([(await r.list()).rows, (await r.list()).unusable.length], [[], 1]);
        assert.deepEqual(await update(r, 'test.skin'), { ok: true });
        const { rows, unusable } = await r.list();
        assert.deepEqual([rows.map(x => [x.id, x.on]), unusable], [[['test.skin', on]], []]);
        assert.deepEqual((await kept(r, 'test.skin')).slice(0, 3), [7, true, 1]);
        assert.deepEqual(r.bus, []);
      });
    }
  }
});

test('开发文件夹里面板的入口文件保存后：触发监视、通知宿主组件已变更，该面板的计划(页面的重载签名)随之更新，其他面板的计划不变', async t => {
  const panel = { page: undefined, panel: { page: 'panel.js', width: 480, height: 200 } };
  const r = rig(t, dir => {
    fs.writeFileSync(path.join(writeComponent(dir, 'test.kb', panel), 'panel.js'), '// kb');
  });
  const work = writeComponent(path.join(r.root, 'work'), 'test.clock', panel);
  const entry = path.join(work, 'panel.js');
  fs.writeFileSync(entry, '// clock');
  fs.utimesSync(entry, 1700, 1700);
  r.manager.start();
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'devMode', on: true }), { ok: true });
  electron.picked = { canceled: false, filePaths: [work] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  // 一块面板的计划(JSON)；没有这块面板时为空串
  const planOf = (id: string): string => JSON.stringify(panelPlans(r.manager.active).find(p => p.id === id) ?? '');
  const before = { kb: planOf('test.kb'), clock: planOf('test.clock') };
  assert.match(before.kb, /fox:\/\/component\/test\.kb\/panel\.js\?t=\d+/);
  assert.match(before.clock, /fox:\/\/component\/test\.clock\/panel\.js\?t=1700000"/);
  // 等待加载文件夹产生的文件事件结束，执行它们排定的重载
  await untilUnchanged(() => r.clock.pending);
  r.clock.advance(RELOAD_MS);
  const notified = r.changed.length;
  fs.writeFileSync(entry, '// clock, saved');
  fs.utimesSync(entry, 1800, 1800);
  await until(() => {
    r.clock.advance(RELOAD_MS);
    return r.changed.length > notified;
  }, () => `${r.changed.length} notifications, ${notified} before the save`);
  assert.match(planOf('test.clock'), /fox:\/\/component\/test\.clock\/panel\.js\?t=1800000"/);
  assert.notEqual(planOf('test.clock'), before.clock);
  assert.equal(planOf('test.kb'), before.kb);
});

test('安装 zip、卸载、删除不能使用的文件夹均重新扫描；卸载后清除设置并经总线通知', async t => {
  const r = rig(t, dir => {
    fs.mkdirSync(path.join(dir, 'test.bad'));
    fs.writeFileSync(path.join(dir, 'test.bad', 'component.json'), '{');
  });
  r.manager.start();
  const src = writeComponent(path.join(r.root, 'src'), 'test.zip', { config: config() });
  const zip = path.join(r.root, 'a.zip');
  execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
  electron.picked = { canceled: false, filePaths: [zip] };
  const preview = await invoke(IPC.compPick) as { ok: boolean };
  assert.equal(preview.ok, true);
  assert.equal(r.scans(), 1);
  assert.deepEqual(await invoke(IPC.compInstall, true), { ok: true });
  assert.equal(r.scans(), 2);
  assert.deepEqual((await r.list()).rows.map(x => x.id), ['test.zip']);
  assert.deepEqual(r.settings().groups, ['test.zip']);
  // 未选定安装包时确认安装报错(安装失败同样扫描)，取消安装不报错
  assert.equal((await invoke(IPC.compInstall, true) as { ok: boolean }).ok, false);
  assert.equal(r.scans(), 3);
  assert.deepEqual(await invoke(IPC.compInstall, false), { ok: true });
  assert.equal(r.scans(), 3);

  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.zip', values: { n: 7 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.zip', 'apiKey', 'sk-1'), { ok: true });
  await invoke(IPC.storageCall, 'test.zip', { op: 'set', key: 'k', value: 1 });
  await assert.rejects(invoke(IPC.storageCall, 'test.zip', { op: 'x', key: 'k' }), /操作无效/);
  await assert.rejects(invoke(IPC.storageCall, 5, { op: 'get', key: 'k' }), /参数无效/);
  assert.equal(await invoke(IPC.storageCall, 'test.zip', { op: 'get', key: 'k' }), 1);

  // 只打开登记过的组件文件夹
  await invoke(IPC.compOpenFolder, r.root);
  await invoke(IPC.compOpenFolder, path.join(r.dir, 'test.zip'));
  assert.deepEqual(electron.opened, [path.join(r.dir, 'test.zip')]);

  // id 不是「作者.名字」格式：不删任何东西
  assert.equal((await invoke(IPC.compRemove, '../../src/test.zip') as { ok: boolean }).ok, false);
  assert.ok(fs.existsSync(path.join(src, 'component.json')));
  assert.equal(r.scans(), 4);
  assert.deepEqual(await invoke(IPC.compRemove, 5), { ok: false, error: '参数无效' });
  assert.equal(r.scans(), 4);

  assert.deepEqual(await invoke(IPC.compRemove, 'test.zip'), { ok: true });
  assert.equal(r.scans(), 5);
  assert.ok(!fs.existsSync(path.join(r.dir, 'test.zip')));
  assert.deepEqual(r.settings().config, {});
  assert.equal(r.manager.secrets.has('test.zip', 'apiKey'), false);
  assert.equal(await invoke(IPC.storageCall, 'test.zip', { op: 'get', key: 'k' }), null);
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.zip']]);

  const bad = path.join(r.dir, 'test.bad');
  assert.deepEqual((await r.list()).unusable.map(u => u.folder), [bad]);
  assert.deepEqual(await invoke(IPC.compRemoveUnusable, bad), { ok: true });
  assert.equal(r.scans(), 6);
  assert.ok(!fs.existsSync(bad));
  assert.deepEqual((await r.list()).unusable, []);
  assert.equal((await invoke(IPC.compRemoveUnusable, r.root) as { ok: boolean }).ok, false);
  assert.ok(fs.existsSync(r.root));
});

test('写入磁盘的操作失败：重新扫描并发布，列表与磁盘一致', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.a');
    writeComponent(dir, 'test.b');
    fs.mkdirSync(path.join(dir, 'test.bad'));
    writeComponent(path.join(dir, 'node_modules'), 'test.npm', {}, PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.0.0' } }));
  });
  const ids = async (): Promise<string[]> => (await r.list()).rows.map(x => x.id).sort();
  r.manager.start();
  assert.deepEqual(await ids(), ['test.a', 'test.b', 'test.npm']);
  // 文件夹被外部删除：卸载报错，该行从列表中移除
  fs.rmSync(path.join(r.dir, 'test.a'), { recursive: true });
  assert.deepEqual(await invoke(IPC.compRemove, 'test.a'), { ok: false, error: '组件不存在' });
  assert.equal(r.scans(), 2);
  assert.equal(r.changed.length, 1);
  assert.deepEqual(await ids(), ['test.b', 'test.npm']);

  // zip 覆盖安装时新文件夹换不上：旧版本保留，仍在列表中
  const src = writeComponent(path.join(r.root, 'src'), 'test.b', { version: '2.0.0' });
  const zip = path.join(r.root, 'b.zip');
  execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
  electron.picked = { canceled: false, filePaths: [zip] };
  assert.equal((await invoke(IPC.compPick) as { ok: boolean }).ok, true);
  const rename = fs.renameSync.bind(fs);
  const denied = t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (path.basename(from) === 'new') throw new Error('EPERM: operation not permitted');
    rename(from, to);
  });
  assert.deepEqual(await invoke(IPC.compInstall, true), { ok: false, error: 'EPERM: operation not permitted' });
  denied.mock.restore();
  assert.equal(r.scans(), 3);
  assert.equal(r.changed.length, 2);
  assert.deepEqual(await ids(), ['test.b', 'test.npm']);
  assert.equal(r.manager.store.get('test.b')?.manifest.version, '1.0.0');
  assert.ok(!fs.existsSync(path.join(r.dir, '.staging')));

  // 卸载 npm 包时包文件夹无法删除(文件被占用)：报错，包仍在依赖清单中，该行保留
  const busy = t.mock.method(fs, 'rmSync', () => { throw new Error('EBUSY: resource busy or locked'); });
  assert.deepEqual(await invoke(IPC.compRemove, 'test.npm'), { ok: false, error: 'EBUSY: resource busy or locked' });
  busy.mock.restore();
  assert.equal(r.scans(), 4);
  assert.equal(r.changed.length, 3);
  assert.deepEqual(await ids(), ['test.b', 'test.npm']);
  assert.deepEqual(r.manager.project.dependencies(), { [PACKAGE]: '1.0.0' });
  assert.deepEqual((await r.list()).unusable.map(u => u.name), ['test.bad']);
  // 装包时 yarn 以非 0 退出码结束
  electron.fork = () => {
    const p = new FakeProcess();
    setImmediate(() => p.emit('exit', 1));
    return p;
  };
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.new')))));
  assert.equal((await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }) as { ok: boolean }).ok, false);
  assert.equal(r.scans(), 5);
  assert.equal(r.changed.length, 4);

  // 不能使用的文件夹无法删除：报错，仍在列表中
  const bad = path.join(r.dir, 'test.bad');
  const rm = t.mock.method(fs, 'rmSync', () => { throw new Error('EBUSY: resource busy or locked'); });
  assert.deepEqual(await invoke(IPC.compRemoveUnusable, bad), { ok: false, error: 'EBUSY: resource busy or locked' });
  rm.mock.restore();
  assert.equal(r.scans(), 6);
  assert.equal(r.changed.length, 5);
  assert.ok((await r.list()).unusable.some(u => u.folder === bad));
  assert.deepEqual(r.bus, []);
});

test('npm 安装、卸载均重新扫描；参数无效的请求不执行', async t => {
  const r = rig(t);
  r.manager.start();
  electron.fork = fakeYarn('test.npm', {});
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  for (const bad of [null, { op: 'add', name: PACKAGE }, { op: 'x', name: PACKAGE }, { op: 'remove' }]) {
    assert.deepEqual(await invoke(IPC.compNpm, bad), { ok: false, error: '参数无效' });
  }
  assert.equal((await invoke(IPC.compNpm, { op: 'remove', name: 'left-pad' }) as { ok: boolean }).ok, false);
  assert.equal(r.scans(), 1);
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }), { ok: true });
  assert.equal(r.scans(), 2);
  assert.deepEqual(r.manager.store.get('test.npm')?.source, { kind: 'npm', name: PACKAGE });
  assert.deepEqual(r.settings().groups, ['test.npm']);
  assert.equal(r.changed.length, 1);
  // 按组件 id 卸载经 npm 安装的组件：卸载对应的包
  assert.deepEqual(await invoke(IPC.compRemove, 'test.npm'), { ok: true });
  assert.equal(r.scans(), 3);
  assert.deepEqual([r.manager.store.all.length, r.manager.project.dependencies()], [0, {}]);
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.npm']]);
});

test('从源码运行：同 id 的 npm 包能安装和卸载，构建产物生效且设置和数据保留', async t => {
  const r = rig(t, (_dir, pre) => {
    writeComponent(pre, 'test.npm', { config: config() });
    fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify(['test.npm']));
  }, [], true);
  r.manager.start();
  electron.fork = fakeYarn('test.npm', { config: config() });
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  await invoke(IPC.compSet, { kind: 'configs', id: 'test.npm', values: { n: 7 } });
  await invoke(IPC.compSecret, 'test.npm', 'apiKey', 'sk-1');
  await invoke(IPC.storageCall, 'test.npm', { op: 'set', key: 'k', value: 1 });
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }), { ok: true });
  assert.deepEqual(r.manager.store.get('test.npm')?.source, { kind: 'built' });
  assert.deepEqual(r.manager.project.dependencies(), { [PACKAGE]: '1.0.0' });
  assert.equal(fs.existsSync(path.join(r.dir, 'node_modules', PACKAGE, 'component.json')), true);
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'remove', name: PACKAGE }), { ok: true });
  assert.deepEqual(r.manager.store.get('test.npm')?.source, { kind: 'built' });
  assert.equal(r.settings().config['test.npm']?.['n'], 7);
  assert.equal(r.manager.secrets.has('test.npm', 'apiKey'), true);
  assert.equal(await invoke(IPC.storageCall, 'test.npm', { op: 'get', key: 'k' }), 1);
  assert.deepEqual(r.bus, []);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.npm'), { ok: false, error: '从源码运行时，随程序附带的组件不能卸载' });
});

test('npm 安装完成后发现包内组件 id 与 package.json 不一致：卸载并报错', async t => {
  const r = rig(t);
  r.manager.start();
  electron.fork = fakeYarn('test.other', {});
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  const result = await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }) as { ok: boolean; error?: string };
  assert.match(result.error ?? '', /不一致/);
  assert.deepEqual([r.manager.store.all.length, r.manager.project.dependencies(), r.settings().groups], [0, {}, []]);
});

test('npm 安装完成后文件夹里不是所选的版本：报错，依赖清单不写该版本', async t => {
  const r = rig(t);
  r.manager.start();
  // yarn 以退出码 0 结束，文件夹里是另一个版本
  electron.fork = (_file, _args, opts) => {
    const p = new FakeProcess();
    const cwd = opts.cwd ?? '';
    writeNpmPackage(cwd, PACKAGE, '0.9.0', 'test.npm');
    fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.0.0' } }));
    setImmediate(() => p.emit('exit', 0));
    return p;
  };
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }), { ok: false, error: `${PACKAGE} 安装后的版本是 0.9.0，不是所选的 1.0.0` });
  assert.deepEqual([r.manager.store.all.length, r.manager.project.dependencies()], [0, {}]);
});

test('npm 安装未通过校验而包文件夹无法删除：错误写明原因和位置，该包不在依赖清单里，也不加载；可以删除之后的安装先清除残留的文件夹', async t => {
  const r = rig(t);
  r.manager.start();
  electron.fork = fakeYarn('test.other', {});
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  const modules = path.join(r.dir, 'node_modules');
  const left = path.join(modules, PACKAGE);
  const rm = fs.rmSync.bind(fs);
  // 包文件夹被占用：删除它或包含它的文件夹均失败
  const busy = t.mock.method(fs, 'rmSync', (target: string, options: fs.RmOptions) => {
    if (!path.relative(target, left).startsWith('..')) throw new Error('EBUSY: resource busy or locked');
    rm(target, options);
  });
  const result = await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }) as { ok: boolean; error?: string };
  busy.mock.restore();
  assert.match(result.error ?? '', /不一致；组件项目有内容无法恢复/);
  assert.ok(result.error?.includes(`${modules}：EBUSY: resource busy or locked`));
  assert.equal(fs.existsSync(path.join(left, 'component.json')), true);
  const list = await r.list();
  assert.deepEqual([list.rows, list.unusable, r.manager.project.dependencies(), r.settings().groups], [[], [], {}, []]);
  electron.fork = fakeYarn('test.npm', {});
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }), { ok: true });
  assert.deepEqual([(await r.list()).rows.map(row => row.id), r.manager.project.dependencies()], [['test.npm'], { [PACKAGE]: '1.0.0' }]);
});

test('移除不能使用的组件：清除其设置、secret、数据并经总线通知；同 id 的组件另有来源时保留', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.zip', { config: config() });
    writeComponent(dir, 'test.both', { config: config() });
    writeComponent(path.join(dir, 'node_modules'), 'test.npm', { config: config() }, PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.0.0' } }));
  });
  const ids = ['test.zip', 'test.both', 'test.npm'];
  r.manager.start();
  for (const id of ids) {
    assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id, values: { n: 7 } }), { ok: true });
    assert.deepEqual(await invoke(IPC.compSecret, id, 'apiKey', 'sk-1'), { ok: true });
    await invoke(IPC.storageCall, id, { op: 'set', key: 'k', value: 1 });
  }
  // 清单不合格；test.both 另有同 id 的开发文件夹
  const npm = path.join(r.dir, 'node_modules', PACKAGE);
  writeComponent(path.join(r.dir, 'node_modules'), 'test.npm', { version: 1 }, PACKAGE);
  for (const id of ['test.zip', 'test.both']) writeComponent(r.dir, id, { version: 1 });
  electron.picked = { canceled: false, filePaths: [writeComponent(path.join(r.root, 'work'), 'test.both', { config: config() })] };
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'devMode', on: true }), { ok: true });
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  assert.deepEqual((await r.list()).unusable.map(u => u.folder).sort(), [npm, path.join(r.dir, 'test.both'), path.join(r.dir, 'test.zip')].sort());

  for (const { folder } of (await r.list()).unusable) assert.deepEqual(await invoke(IPC.compRemoveUnusable, folder), { ok: true });
  assert.deepEqual((await r.list()).unusable, []);
  assert.deepEqual(r.settings().config, { 'test.both': { n: 7 } });
  assert.deepEqual(ids.map(id => r.manager.secrets.has(id, 'apiKey')), [false, true, false]);
  assert.deepEqual(ids.map(id => r.manager.storage.call(id, { op: 'get', key: 'k' })), [null, 1, null]);
  assert.deepEqual(r.bus.map(([channel, id]) => [channel, id]).sort(), [[BUS_COMPONENT_REMOVED, 'test.npm'], [BUS_COMPONENT_REMOVED, 'test.zip']]);
});

test('开发文件夹的数据文件无法读取：报出原因，不登记', async t => {
  const r = rig(t);
  r.manager.start();
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'devMode', on: true }), { ok: true });
  const dir = writeComponent(path.join(r.root, 'work'), 'test.data', { page: undefined, slot: 'keyboard', data: 'layout.json', renderer: 'keys', requires: { keys: {} } });
  electron.picked = { canceled: false, filePaths: [dir] };
  const refused = await invoke(IPC.compDevAdd) as InstallResult;
  assert.ok('unusable' in refused && refused.unusable.reason.kind === 'invalid');
  assert.match(refused.unusable.reason.errors.join(), /无法读取 layout\.json/);
  assert.deepEqual([r.settings().dev, r.settings().groups], [[], []]);
  fs.writeFileSync(path.join(dir, 'layout.json'), '{}');
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  assert.deepEqual([r.settings().dev, r.settings().groups], [[dir], ['test.data']]);
});

test('卸载覆盖同 id 文件夹组件的 npm 包：设置、secret、数据保留给文件夹组件', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.x', { config: config() });
    writeComponent(path.join(dir, 'node_modules'), 'test.x', { version: '3.0.0', config: config() }, PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '3.0.0' } }));
  });
  r.manager.start();
  electron.fork = fakeYarn('test.x', {});
  assert.deepEqual(r.manager.store.get('test.x')?.source, { kind: 'npm', name: PACKAGE });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.x', values: { n: 5 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.x', 'apiKey', 'sk-1'), { ok: true });
  await invoke(IPC.storageCall, 'test.x', { op: 'set', key: 'k', value: 1 });

  assert.deepEqual(await invoke(IPC.compRemove, 'test.x'), { ok: true });
  const left = r.manager.store.get('test.x');
  assert.deepEqual([left?.source, left?.manifest.version], [{ kind: 'zip' }, '1.0.0']);
  assert.deepEqual(r.settings().config, { 'test.x': { n: 5 } });
  assert.equal(r.manager.secrets.has('test.x', 'apiKey'), true);
  assert.equal(await invoke(IPC.storageCall, 'test.x', { op: 'get', key: 'k' }), 1);
  assert.deepEqual(r.bus, []);
  assert.deepEqual((await r.list()).rows.map(x => [x.id, x.version]), [['test.x', '1.0.0']]);

  // 文件夹组件同样卸载后才清除
  assert.deepEqual(await invoke(IPC.compRemove, 'test.x'), { ok: true });
  assert.deepEqual(r.settings().config, {});
  assert.equal(r.manager.secrets.has('test.x', 'apiKey'), false);
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.x']]);
});

test('主窗口的页面组件计划：发生变化时才推送至主窗口', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.win', { page: undefined, window: 'window.js', config: config() });
    writeComponent(dir, 'test.a');
  });
  r.manager.start();
  const page = { id: 'test.win', name: 'test.win', url: 'fox://component/test.win/window.js' };
  assert.deepEqual(await invoke(IPC.windowPlan), [{ ...page, config: { n: 1 } }]);
  // 普通组件的开关不影响主窗口要加载的组件
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.a', on: false }), { ok: true });
  assert.deepEqual(windowPlans(r), []);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.win', values: { n: 2 } }), { ok: true });
  assert.deepEqual(windowPlans(r), [[{ ...page, config: { n: 2 } }]]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.win', on: false }), { ok: true });
  assert.deepEqual(windowPlans(r), [[{ ...page, config: { n: 2 } }], []]);
  assert.equal(r.changed.length, 3);
  // 主窗口重新加载时取得当前的计划；此后没有变化时不推送
  assert.deepEqual(await invoke(IPC.windowPlan), []);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.a', on: true }), { ok: true });
  assert.equal(windowPlans(r).length, 2);
});

// 随程序附带的两个预装组件：test.on，以及清单声明默认停用的 test.held；各附带一份 npm 包的 package.json。more 补充两份清单
function writePreinstalled(pre: string, more: Record<string, unknown> = {}): void {
  writeComponent(pre, 'test.on', more);
  writeComponent(pre, 'test.held', { ...more, enabled: false });
  for (const id of ['test.on', 'test.held']) {
    fs.writeFileSync(path.join(pre, id, 'package.json'), JSON.stringify({ name: `foxpanel-component-${id.replace('.', '-')}`, version: '1.0.0' }));
  }
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify(['test.on', 'test.held']));
}

test('首次启动时预装组件安装到组件项目，按预装列表的分组树排，其余组件排在最后，清单声明 enabled: false 的保持停用；已卸载的下次启动不重新安装', async t => {
  const r = rig(t, (dir, pre) => {
    writeComponent(dir, 'test.old');
    writePreinstalled(pre);
  });
  r.manager.start();
  assert.deepEqual([r.settings().groups, r.settings().off], [['test.on', 'test.held', 'test.old'], ['test.held']]);
  assert.deepEqual(r.manager.active.list.map(c => c.manifest.id), ['test.on', 'test.old']);
  assert.deepEqual(r.manager.project.dependencies(), { 'foxpanel-component-test-held': '1.0.0', 'foxpanel-component-test-on': '1.0.0' });
  assert.deepEqual(r.manager.store.get('test.on')?.source, { kind: 'npm', name: 'foxpanel-component-test-on' });
  assert.equal(r.manager.store.get('test.on')?.dir, path.join(r.dir, 'node_modules', 'foxpanel-component-test-on'));
  // 卸载一个预装组件：不运行 yarn；再次启动时不重新安装
  electron.fork = () => { throw new Error('卸载包时不应运行 yarn'); };
  assert.deepEqual(await invoke(IPC.compRemove, 'test.on'), { ok: true });
  assert.deepEqual(r.manager.project.dependencies(), { 'foxpanel-component-test-held': '1.0.0' });
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.on']]);
  r.manager.start();
  assert.equal(r.manager.store.get('test.on'), undefined);
  // 位置保留，再次安装时位于原处
  assert.deepEqual(r.settings().groups, ['test.on', 'test.held', 'test.old']);
});

test('新版本程序附带的新预装组件排在顶层最后；卸载后再次安装的组件位于原处，组件顺序即分组树从上到下的次序', async t => {
  const r = rig(t, (_dir, pre) => writePreinstalled(pre));
  r.manager.start();
  const groups = [{ id: 'g', name: '组', items: ['test.held', { id: 'in', name: '里', items: ['test.on'] }] }];
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'groups', groups }), { ok: true });
  const pre = path.join(r.root, 'pre');
  fs.writeFileSync(path.join(writeComponent(pre, 'test.new', { enabled: false }), 'package.json'), JSON.stringify({ name: 'foxpanel-component-test-new', version: '1.0.0' }));
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify(['test.new', 'test.on', 'test.held']));
  r.manager.start();
  assert.deepEqual([r.settings().groups, r.settings().off], [[...groups, 'test.new'], ['test.held', 'test.new']]);
  assert.deepEqual((await r.list()).rows.map(row => row.id), ['test.held', 'test.on', 'test.new']);
  // 卸载后从 npm 装回
  assert.deepEqual(await invoke(IPC.compRemove, 'test.on'), { ok: true });
  assert.deepEqual((await r.list()).rows.map(row => row.id), ['test.held', 'test.new']);
  electron.fork = fakeYarn('test.on', {});
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.on')))));
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }), { ok: true });
  assert.deepEqual(r.settings().groups, [...groups, 'test.new']);
  assert.deepEqual((await r.list()).rows.map(row => row.id), ['test.held', 'test.on', 'test.new']);
  // 改动未列出的已装组件补在顶层最后
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'groups', groups: ['test.new'] }), { ok: true });
  assert.deepEqual(r.settings().groups, ['test.new', 'test.held', 'test.on']);
});

test('首次启动时未能安装的预装组件不列入分组树：下次启动安装后排在顶层最后，清单声明 enabled: false 的保持停用', t => {
  const r = rig(t, (_dir, pre) => writePreinstalled(pre));
  const cp = fs.cpSync.bind(fs);
  const held = path.join(r.root, 'pre', 'test.held');
  const busy = t.mock.method(fs, 'cpSync', (src: string, dest: string, options: fs.CopySyncOptions) => {
    if (src === held) throw new Error('EBUSY: resource busy or locked');
    cp(src, dest, options);
  });
  r.manager.start();
  busy.mock.restore();
  assert.deepEqual([r.settings().groups, r.settings().off], [['test.on'], []]);
  r.manager.start();
  assert.deepEqual([r.settings().groups, r.settings().off], [['test.on', 'test.held'], ['test.held']]);
});

test('版本记录无法读取、程序重新装上卸载过的预装组件时：位于原处，清单声明 enabled: false 的默认停用；一直装着的组件开关不变', async t => {
  const r = rig(t, (_dir, pre) => writePreinstalled(pre));
  r.manager.start();
  const groups = ['test.held', 'test.on'];
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'groups', groups }), { ok: true });
  const record = path.join(r.dir, 'preinstalled-versions.json');
  // 卸载已启用的 test.held
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.held', on: true }), { ok: true });
  assert.deepEqual(await invoke(IPC.compRemove, 'test.held'), { ok: true });
  fs.writeFileSync(record, '{');
  r.manager.start();
  assert.deepEqual([r.settings().groups, r.settings().off], [groups, ['test.held']]);
  // test.held 仍装着且已启用
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.held', on: true }), { ok: true });
  fs.writeFileSync(record, '{');
  r.manager.start();
  assert.deepEqual([r.settings().groups, r.settings().off], [groups, []]);
});

test('启动时清除上次遗留的、等待确认的 zip 内容', t => {
  const r = rig(t, dir => writeComponent(path.join(dir, '.staging'), 'test.a', {}, 'new'));
  r.manager.start();
  assert.ok(!fs.existsSync(path.join(r.dir, '.staging')));
  assert.deepEqual(r.manager.store.all, []);
});

test('启动时 zip 覆盖安装停在两次改名之间的：旧版本放回原处，组件仍装着', t => {
  const r = rig(t, dir => {
    const staging = path.join(dir, '.staging');
    writeComponent(staging, 'test.a', {}, 'old');
    writeComponent(staging, 'test.a', { version: '2.0.0' }, 'new');
    fs.writeFileSync(path.join(staging, 'target'), 'test.a');
  });
  r.manager.start();
  assert.ok(!fs.existsSync(path.join(r.dir, '.staging')));
  assert.equal(r.manager.store.get('test.a')?.manifest.version, '1.0.0');
});

test('启动时组件项目的 package.json 无法读取：预装组件仍加载，顺序和开关不变', t => {
  const r = rig(t, (_dir, pre) => writePreinstalled(pre));
  r.manager.start();
  const before = r.settings();
  fs.writeFileSync(path.join(r.dir, 'package.json'), '{ "name": "foxpanel-comp');
  r.manager.start();
  assert.deepEqual(r.manager.store.all.map(c => c.manifest.id).sort(), ['test.held', 'test.on']);
  assert.deepEqual(r.manager.project.dependencies(), { 'foxpanel-component-test-held': '1.0.0', 'foxpanel-component-test-on': '1.0.0' });
  assert.deepEqual(r.settings(), before);
});

test('启动时新出现的预装组件让一个服务名、皮肤在用的由一个变为多个：原来唯一的登记为选用项；没有新出现的组件时不保存；均只扫描一次', t => {
  for (const workspace of [false, true]) {
    const r = rig(t, (dir, pre) => {
      writeComponent(dir, 'test.old', serviceOf('synth'));
      fs.writeFileSync(path.join(writeComponent(dir, 'test.skin', { page: undefined, skin: 'skin.css' }), 'skin.css'), '');
      writePreinstalled(pre, serviceOf('synth'));
      fs.writeFileSync(path.join(writeComponent(pre, 'test.skin-b', { page: undefined, skin: 'skin.css' }), 'skin.css'), '');
      fs.writeFileSync(path.join(pre, 'test.skin-b', 'package.json'), JSON.stringify({ name: 'foxpanel-component-test-skin-b', version: '1.0.0' }));
      fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify(['test.on', 'test.held', 'test.skin-b']));
    }, [], workspace);
    r.manager.start();
    const { chosen, groups, off } = r.settings();
    assert.deepEqual([chosen, groups, off], [{ synth: 'test.old', 'skin:': 'test.skin' }, ['test.on', 'test.held', 'test.skin-b', 'test.old', 'test.skin'], ['test.held']]);
    assert.deepEqual([r.saves(), r.scans()], [1, 1]);
    // 再次启动：没有新出现的组件
    r.manager.start();
    assert.deepEqual([r.saves(), r.scans()], [1, 2]);
  }
});

test('首次启动时预装组件里有几个同名的提供者：不登记选用项', t => {
  const r = rig(t, (_dir, pre) => {
    writePreinstalled(pre, serviceOf('synth'));
    writeComponent(pre, 'test.b', serviceOf('synth'));
    fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify(['test.on', 'test.b']));
  }, [], true);
  r.manager.start();
  assert.deepEqual([r.settings().chosen, r.settings().groups], [{}, ['test.on', 'test.b']]);
});

test('从源码运行：预装组件不安装到组件项目，直接读取构建产物，顺序和开关正常生效；不可卸载', async t => {
  const r = rig(t, (_dir, pre) => writePreinstalled(pre), [], true);
  r.manager.start();
  assert.deepEqual([r.settings().groups, r.settings().off], [['test.on', 'test.held'], ['test.held']]);
  assert.deepEqual(r.manager.project.dependencies(), {});
  const on = r.manager.store.get('test.on');
  assert.deepEqual([on?.source, on?.dir], [{ kind: 'built' }, path.join(r.root, 'pre', 'test.on')]);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.on'), { ok: false, error: '从源码运行时，随程序附带的组件不能卸载' });
  assert.ok(r.manager.store.get('test.on'));
  assert.deepEqual(r.bus, []);
});

test('组件进程状态变化：推送之前的多次变化仅推送一次列表；停止后不再推送', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.a'));
  r.manager.start();
  await until(() => listEvents(r) === 1);
  for (let i = 0; i < 3; i++) r.manager.hostChanged();
  assert.equal(listEvents(r), 1);
  r.clock.advance(0);
  assert.equal(listEvents(r), 2);
  // 待推送的一次与发布重合：发布时已推送，不再额外推送
  r.manager.hostChanged();
  r.manager.apply({ kind: 'on', id: 'test.a', on: false });
  assert.equal(listEvents(r), 3);
  r.clock.advance(0);
  assert.equal(listEvents(r), 3);
  r.manager.hostChanged();
  r.manager.stop();
  r.clock.advance(0);
  assert.equal(listEvents(r), 3);
});

test('主进程组件的设置：提供者开放的设置连同解密后的 secret 位于 exposed 中该服务名之下，config 中仅含自身设置；同一 secret 每次加载仅解密一次', async t => {
  const out = { page: undefined, main: 'main.js', provides: { output: {} }, requires: { cloud: {} } };
  const r = rig(t, dir => {
    writeComponent(dir, 'test.cloud', { page: undefined, provides: { cloud: {} }, config: config('cloud', true) });
    for (const id of ['test.out-a', 'test.out-b']) writeComponent(dir, id, { ...out, process: 'outs' });
    // 自己的 secret 和提供者的存在同一个 share 下
    writeComponent(dir, 'test.out-c', { ...out, config: config('cloud') });
  });
  r.manager.start();
  assert.deepEqual(await invoke(IPC.compSecret, 'test.cloud', 'apiKey', 'sk-abcdefgh'), { ok: true });
  electron.decrypts = 0;
  const list = await r.manager.mainComponents();
  const cloud = { cloud: { n: 1, apiKey: 'sk-abcdefgh' } };
  assert.deepEqual(list.map(c => [c.id, c.config, c.exposed]), [
    ['test.out-a', {}, cloud],
    ['test.out-b', {}, cloud],
    ['test.out-c', { n: 1, apiKey: 'sk-abcdefgh' }, cloud],
  ]);
  assert.equal(electron.decrypts, 1);
  // 条目仅包含以下字段，requires 为清单里的；声明同一进程名的 group 相同，未声明 process 的为空串
  for (const c of list) assert.deepEqual(Object.keys(c).sort(), ['config', 'exposed', 'file', 'group', 'id', 'mtime', 'requires'], c.id);
  assert.deepEqual(list.map(c => c.requires), [{ cloud: {} }, { cloud: {} }, { cloud: {} }]);
  assert.deepEqual(list.map(c => c.group), ['outs', 'outs', '']);
});

test('主进程组件的设置：自身设置项与提供者开放的 secret 同名时各自保留独立的值；提供者没写 expose 的服务不在 exposed 里，它的 secret 不解密', async t => {
  const out = { page: undefined, main: 'main.js', provides: { output: {} }, requires: { cloud: {}, vault: {} } };
  // 自己的 apiKey 是普通的文字设置
  const plain = { type: 'object', dict: { apiKey: { type: 'string', meta: { description: 'k', default: 'plain-text' } } } };
  const r = rig(t, dir => {
    writeComponent(dir, 'test.cloud', { page: undefined, provides: { cloud: {} }, config: config(undefined, true) });
    writeComponent(dir, 'test.vault', { page: undefined, provides: { vault: {} }, config: config('vault') });
    writeComponent(dir, 'test.out-text', { ...out, config: plain });
    // 自己的 apiKey 也是 secret，存在自己名下
    writeComponent(dir, 'test.out-secret', { ...out, config: config() });
  });
  r.manager.start();
  assert.deepEqual(await invoke(IPC.compSecret, 'test.cloud', 'apiKey', 'sk-cloud'), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.vault', 'apiKey', 'sk-vault'), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.out-secret', 'apiKey', 'sk-own'), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.out-secret', values: { n: 7 } }), { ok: true });
  electron.decrypts = 0;
  const list = await r.manager.mainComponents();
  const cloud = { cloud: { n: 1, apiKey: 'sk-cloud' } };
  assert.deepEqual(list.map(c => [c.id, c.config, c.exposed]), [
    ['test.out-secret', { n: 7, apiKey: 'sk-own' }, cloud],
    ['test.out-text', { apiKey: 'plain-text' }, cloud],
  ]);
  // 解密的只有 test.cloud 交出的和 test.out-secret 自己的
  assert.equal(electron.decrypts, 2);
  // 提供者的 secret 没填：交出的是空串
  assert.deepEqual(await invoke(IPC.compSecret, 'test.cloud', 'apiKey', ''), { ok: true });
  assert.deepEqual((await r.manager.mainComponents()).map(c => c.exposed), [{ cloud: { n: 1, apiKey: '' } }, { cloud: { n: 1, apiKey: '' } }]);
});

test('列表中的错误：组件进程中的加载错误和面板页面的错误均显示于对应组件上，两者同时存在时显示加载错误', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.clock', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200 } });
    writeComponent(dir, 'test.both', { main: 'main.js', panel: { page: 'panel.js', width: 480, height: 200 } });
    writeComponent(dir, 'test.fine');
  });
  r.manager.start();
  const errors = async (): Promise<Record<string, string | undefined>> => Object.fromEntries((await r.list()).rows.map(row => [row.id, row.error]));
  assert.deepEqual(await errors(), { 'test.both': undefined, 'test.clock': undefined, 'test.fine': undefined });
  r.pageErrors.set('test.clock', 'page process gone: crashed 1');
  r.pageErrors.set('test.both', 'ERR_FAILED (-2)');
  assert.deepEqual(await errors(), { 'test.both': 'ERR_FAILED (-2)', 'test.clock': 'page process gone: crashed 1', 'test.fine': undefined });
  r.hostErrors.set('test.both', '入口没有默认导出');
  assert.deepEqual(await errors(), { 'test.both': '入口没有默认导出', 'test.clock': 'page process gone: crashed 1', 'test.fine': undefined });
  r.pageErrors.clear();
  r.hostErrors.clear();
  assert.deepEqual(await errors(), { 'test.both': undefined, 'test.clock': undefined, 'test.fine': undefined });
  // 面板组件算带代码，形式是 panel
  const clock = (await r.list()).rows.find(row => row.id === 'test.clock');
  assert.deepEqual([clock?.form, clock?.code, clock?.on, clock?.active], ['panel', true, true, true]);
});

test('面板页面发来的调用：组件管理的通道都不处理；组件数据只能用这一页计划里的组件 id', async t => {
  const PANEL = 31;
  const r = rig(t, dir => {
    writeComponent(dir, 'test.clock', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200 } });
    writeComponent(dir, 'test.b');
  });
  r.manager.start();
  senders.addPanel(PANEL, 'test.clock', ['test.clock'], []);
  t.after(() => senders.remove(PANEL));
  refused.length = 0;
  const names = Object.keys(IPC) as (keyof typeof IPC)[];
  const closed = [...electron.handlers.keys()].filter(channel => !names.some(n => IPC[n] === channel && POLICY[n].kinds.includes('panel')));
  for (const channel of [IPC.compList, IPC.compRemove, IPC.compSet, IPC.compSecret, IPC.compSecretReveal, IPC.compNpm, IPC.compInstall, IPC.windowPlan, IPC.marketSearch]) assert.ok(closed.includes(channel), channel);
  for (const channel of closed) await assert.rejects(invokeFrom(PANEL, channel, 'test.clock'), /不允许调用/, channel);
  assert.equal(refused.length, closed.length);
  assert.ok(fs.existsSync(path.join(r.dir, 'test.clock', 'component.json')));
  await invokeFrom(PANEL, IPC.storageCall, 'test.clock', { op: 'set', key: 'k', value: 1 });
  assert.equal(await invokeFrom(PANEL, IPC.storageCall, 'test.clock', { op: 'get', key: 'k' }), 1);
  await assert.rejects(invokeFrom(PANEL, IPC.storageCall, 'test.b', { op: 'set', key: 'k', value: 2 }), /不允许调用/);
  await assert.rejects(invokeFrom(PANEL, IPC.storageCall, 'test.b', { op: 'get', key: 'k' }), /不允许调用/);
  assert.equal(await invoke(IPC.storageCall, 'test.b', { op: 'get', key: 'k' }), null);
});

// 只有主进程入口的服务组件的清单
const serviceOf = (provides: string, more: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ page: undefined, main: 'main.js', provides: { [provides]: {} }, ...more });

// 设置的 Schema：选用 synth 服务的 provider 设置项和一个数字
const pickConfig = {
  type: 'object',
  dict: {
    provider: { type: 'string', meta: { description: 'p', role: 'provider', service: 'synth' } },
    n: { type: 'number', meta: { description: 'n', default: 1 } },
  },
};

test('主窗口发起的变更同时启用依赖：启用或选用一个组件，或在其启用时保存 provider 设置项，于同一次保存中启用其依赖的组件；主进程组件请求的开关仅作用于目标组件', async t => {
  const ids = ['test.cand', 'test.cloud', 'test.ime', 'test.synth', 'test.synth-b', 'test.tts'];
  const r = rig(t, dir => {
    writeComponent(dir, 'test.tts', serviceOf('output', { config: pickConfig }));
    writeComponent(dir, 'test.synth', serviceOf('synth', { requires: { cloud: {} } }));
    writeComponent(dir, 'test.synth-b', serviceOf('synth'));
    writeComponent(dir, 'test.cloud', serviceOf('cloud'));
    writeComponent(dir, 'test.cand', { slot: 'candidates', requires: { keyboard: {} } });
    writeComponent(dir, 'test.ime', serviceOf('keyboard'));
    // 候选栏插槽仅容纳一个部件的面板，始终启用
    writeComponent(dir, 'test.kb', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200, slots: { candidates: { single: true } } } });
  });
  r.manager.start();
  for (const id of ids) r.manager.apply({ kind: 'on', id, on: false });
  const off = (): string[] => [...r.settings().off].sort();
  // 除指定组件外均停用
  const allBut = (...open: string[]): string[] => ids.filter(id => !open.includes(id));
  const set = (patch: ComponentPatch): Promise<unknown> => invoke(IPC.compSet, patch);
  assert.deepEqual(off(), ids);

  // 设置所属组件停用时保存选用组件：仅记录选用的提供者
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { provider: 'test.synth' } }), { ok: true });
  assert.deepEqual([r.settings().chosen, off()], [{ synth: 'test.synth' }, ids]);
  // 主进程组件请求的开关：仅作用于目标组件，不启用其选用的组件和必需的服务
  r.manager.apply({ kind: 'on', id: 'test.tts', on: true });
  assert.deepEqual(off(), allBut('test.tts'));
  r.manager.apply({ kind: 'on', id: 'test.tts', on: false });
  // 主窗口启用该组件：选用的组件及其必需的服务一并启用，仅保存一次、发布一次
  const [saves, published] = [r.saves(), r.changed.length];
  assert.deepEqual(await set({ kind: 'on', id: 'test.tts', on: true }), { ok: true });
  assert.deepEqual(off(), allBut('test.tts', 'test.synth', 'test.cloud'));
  assert.deepEqual([r.saves(), r.changed.length], [saves + 1, published + 1]);
  // 其启用时更换提供者：启用新选者，原提供者保持启用
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { provider: 'test.synth-b' } }), { ok: true });
  assert.deepEqual(off(), allBut('test.tts', 'test.synth', 'test.cloud', 'test.synth-b'));
  // 保存的设置不含 provider 设置项时不启用依赖，包含时启用
  r.manager.apply({ kind: 'on', id: 'test.synth-b', on: false });
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { n: 2 } }), { ok: true });
  assert.deepEqual(off(), allBut('test.tts', 'test.synth', 'test.cloud'));
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { n: 3, provider: 'test.synth-b' } }), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().config['test.tts'], off()], [{ synth: 'test.synth-b' }, { n: 3 }, allBut('test.tts', 'test.synth', 'test.cloud', 'test.synth-b')]);
  // 选用单选插槽的部件：记进选用记录，它必需的服务一起打开
  assert.deepEqual(await set({ kind: 'choose', key: 'slot:candidates', id: 'test.cand' }), { ok: true });
  assert.deepEqual([r.settings().chosen, off()], [{ synth: 'test.synth-b', 'slot:candidates': 'test.cand' }, []]);
  // 不是该插槽部件的组件不能选用
  assert.deepEqual(await set({ kind: 'choose', key: 'slot:candidates', id: 'test.tts' }), { ok: false, error: '该组件不能作为 slot:candidates 的选用项' });
  // 停用一个组件不影响其他组件；不合格的变更不修改设置
  assert.deepEqual(await set({ kind: 'on', id: 'test.cloud', on: false }), { ok: true });
  assert.deepEqual(off(), ['test.cloud']);
  const before = r.settings();
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { provider: 'test.cloud' } }), { ok: false, error: '设置值无效：provider' });
  assert.equal(r.settings(), before);
});

test('主窗口打开一个组件：它必需的服务有只在这次运行加载的组件提供时，装着的同名提供者不打开', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-manager-extra-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extra = writeComponent(root, 'dev.display', serviceOf('panels'));
  const r = rig(t, dir => {
    writeComponent(dir, 'test.pan', { requires: { panels: {} } });
    writeComponent(dir, 'test.vr', serviceOf('panels'));
  }, [extra]);
  r.manager.start();
  for (const id of ['test.pan', 'test.vr']) r.manager.apply({ kind: 'on', id, on: false });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.pan', on: true }), { ok: true });
  assert.deepEqual(r.settings().off, ['test.vr']);
  assert.deepEqual(r.manager.active.list.map(c => c.manifest.id), ['dev.display', 'test.pan']);
});

// 从主窗口以 zip 安装一个组件，清单由 extra 补充
async function installZip(r: Rig, id: string, extra: Record<string, unknown> = {}): Promise<void> {
  const src = writeComponent(path.join(r.root, 'src'), id, extra);
  fs.writeFileSync(path.join(src, 'skin.css'), '');
  const zip = path.join(r.root, `${id}.zip`);
  execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
  electron.picked = { canceled: false, filePaths: [zip] };
  assert.equal((await invoke(IPC.compPick) as { ok: boolean }).ok, true, id);
  assert.deepEqual(await invoke(IPC.compInstall, true), { ok: true }, id);
}

test('安装皮肤、单选插槽的部件后默认停用；可与同类同时启用的部件安装后即启用', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.kb', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200, slots: { candidates: { single: true }, sidepage: {} } } });
  });
  r.manager.start();
  await installZip(r, 'test.cand', { slot: 'candidates' });
  await installZip(r, 'test.skin', { page: undefined, skin: 'skin.css' });
  await installZip(r, 'test.side');
  assert.deepEqual([r.settings().off, r.settings().chosen], [['test.cand', 'test.skin'], {}]);
  // 选用后启用；全部不启用时停用并删除记录
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'skin:', id: 'test.skin' }), { ok: true });
  assert.deepEqual([r.settings().off, r.settings().chosen], [['test.cand'], { 'skin:': 'test.skin' }]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'none', key: 'skin:' }), { ok: true });
  assert.deepEqual([[...r.settings().off].sort(), r.settings().chosen], [['test.cand', 'test.skin'], {}]);
  // 键不属于已安装的皮肤或单选插槽：拒绝该变更，设置保持不变
  for (const key of ['slot:sidepage', 'skin']) assert.equal((await invoke(IPC.compSet, { kind: 'none', key }) as { ok: boolean }).ok, false, key);
  assert.deepEqual([...r.settings().off].sort(), ['test.cand', 'test.skin']);
});

test('一个服务启用中的提供者由一个变为多个：保存该变更时将此前唯一的提供者记录为选用者', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.a', serviceOf('synth'));
    writeComponent(dir, 'test.b', serviceOf('synth'));
  });
  r.manager.start();
  // 两者均启用且无记录：停用其一时不记录
  r.manager.apply({ kind: 'on', id: 'test.b', on: false });
  assert.deepEqual(r.settings().chosen, {});
  // 重新启用：此前唯一启用的提供者记录为选用者
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.b', on: true }), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().off], [{ synth: 'test.a' }, []]);
  // 选用另一个
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'synth', id: 'test.b' }), { ok: true });
  assert.deepEqual(r.settings().chosen, { synth: 'test.b' });
});

test('服务的版本：安装时不检查，版本不符的组件装上后不加载、列表写明原因；改用版本相符的提供者、提供者更换为相符的版本后加载', async t => {
  const r = rig(t, dir => { writeComponent(dir, 'test.old', serviceOf('lyrics', { provides: { lyrics: { version: '1.0.0' } } })); });
  r.manager.start();
  const state = async (): Promise<unknown> => {
    const row = (await r.list()).rows.find(x => x.id === 'test.user');
    return [row?.on, row?.active, row?.mismatches.map(m => [m.provider, m.reason.kind, m.other?.id]), (await r.manager.mainComponents()).some(c => c.id === 'test.user')];
  };
  await installZip(r, 'test.user', serviceOf('karaoke', { requires: { lyrics: { version: '^1.2.0' } } }));
  assert.deepEqual(await state(), [true, false, [['test.old', 'old', undefined]], false]);
  // 装上另一个提供者：选用的仍为此前的一个，原因里给出可改用的
  await installZip(r, 'test.right', serviceOf('lyrics', { provides: { lyrics: { version: '1.3.0' } } }));
  assert.deepEqual([r.settings().chosen, await state()], [{ lyrics: 'test.old' }, [true, false, [['test.old', 'old', 'test.right']], false]]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'lyrics', id: 'test.right' }), { ok: true });
  assert.deepEqual(await state(), [true, true, [], true]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'lyrics', id: 'test.old' }), { ok: true });
  assert.deepEqual(await state(), [true, false, [['test.old', 'old', 'test.right']], false]);
  await installZip(r, 'test.old', serviceOf('lyrics', { version: '1.1.0', provides: { lyrics: { version: '1.2.0' } } }));
  assert.deepEqual(await state(), [true, true, [], true]);
});

test('全部提供者都用的服务名：启用第二个提供者不登记选用项；装上写了 every 的组件时移除已有的记录，选用它的改动被拒绝', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.a', serviceOf('notes'));
    writeComponent(dir, 'test.b', serviceOf('notes'));
  });
  r.manager.start();
  const on = (id: string, value: boolean): Promise<unknown> => invoke(IPC.compSet, { kind: 'on', id, on: value });
  await on('test.b', false);
  await on('test.b', true);
  assert.deepEqual(r.settings().chosen, { notes: 'test.a' });
  await installZip(r, 'test.user', serviceOf('ime', { requires: { notes: { optional: true, every: true } } }));
  assert.deepEqual(r.settings().chosen, {});
  await on('test.b', false);
  await on('test.b', true);
  assert.deepEqual([r.settings().chosen, r.settings().off], [{}, []]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'notes', id: 'test.a' }), { ok: false, error: '该服务的提供者全部都用，不需选用' });
  assert.deepEqual((await r.list()).rows.flatMap(row => row.provides.filter(s => s.name === 'notes')), [
    { name: 'notes', serving: true, rivals: 1 }, { name: 'notes', serving: true, rivals: 1 },
  ]);
});

test('安装同名服务的提供者：按安装后的开关登记选用项——默认停用的不登记，启用它时才登记；默认启用的安装时即登记；每次安装保存一次、发布一次', async t => {
  const r = rig(t, dir => { writeComponent(dir, 'test.a', serviceOf('synth')); });
  r.manager.start();
  // 安装期间保存、发布、扫描的次数
  const install = async (id: string, more: Record<string, unknown>): Promise<number[]> => {
    const before = [r.saves(), r.changed.length, r.scans()];
    await installZip(r, id, serviceOf('synth', more));
    return [r.saves(), r.changed.length, r.scans()].map((n, i) => n - (before[i] ?? 0));
  };
  assert.deepEqual(await install('test.b', { enabled: false }), [1, 1, 1]);
  assert.deepEqual([r.settings().chosen, r.settings().off], [{}, ['test.b']]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.b', on: true }), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().off], [{ synth: 'test.a' }, []]);
  // 去掉记录、停用后一个，再装一个默认启用的
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.b', on: false }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', key: 'synth', id: '' }), { ok: true });
  assert.deepEqual(r.settings().chosen, {});
  assert.deepEqual(await install('test.c', {}), [1, 1, 1]);
  assert.deepEqual([r.settings().chosen, r.settings().off], [{ synth: 'test.a' }, ['test.b']]);
});

test('卸载一个组件(文件夹中的、npm 包)：删除选用该组件的记录，列表显示剩余的唯一提供者，无剩余时视为未选择；其他设置不变', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.tts', serviceOf('output', { config: pickConfig }));
    writeComponent(dir, 'test.other', serviceOf('output', { config: pickConfig }));
    writeComponent(dir, 'test.synth', serviceOf('synth'));
    writeComponent(path.join(dir, 'node_modules'), 'test.npm', serviceOf('synth'), PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.0.0' } }));
  });
  r.manager.start();
  electron.fork = () => { throw new Error('卸载包时不应运行 yarn'); };
  // 各组件的 provider 设置项的值和列表里选中的组件；一个服务选用的提供者只有一个，有这个设置项的组件看到的都是它
  const picked = async (): Promise<Record<string, unknown>> => Object.fromEntries((await r.list()).rows.flatMap(row => (
    row.picks.map(p => [row.id, [row.config['provider'], p.id]])
  )));
  // 两个提供者均启用且无选用记录：视为未选择
  assert.deepEqual(await picked(), { 'test.other': ['', null], 'test.tts': ['', null] });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.tts', values: { provider: 'test.synth', n: 5 } }), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().config], [{ synth: 'test.synth' }, { 'test.tts': { n: 5 } }]);
  assert.deepEqual(await picked(), { 'test.other': ['test.synth', 'test.synth'], 'test.tts': ['test.synth', 'test.synth'] });

  assert.deepEqual(await invoke(IPC.compRemove, 'test.synth'), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().config], [{}, { 'test.tts': { n: 5 } }]);
  assert.deepEqual(await picked(), { 'test.other': ['test.npm', 'test.npm'], 'test.tts': ['test.npm', 'test.npm'] });

  assert.deepEqual(await invoke(IPC.compRemove, 'test.npm'), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().config], [{}, { 'test.tts': { n: 5 } }]);
  assert.deepEqual(await picked(), { 'test.other': ['', null], 'test.tts': ['', null] });
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.synth'], [BUS_COMPONENT_REMOVED, 'test.npm']]);
});

test('卸载市场组件：组件来源和安装脚本恢复默认；停用市场、卸载别的组件时保持不变', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.market', serviceOf('market'));
    writeComponent(dir, 'test.other');
  });
  r.manager.start();
  const market = { registry: 'https://example.com', scripts: true };
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'market', market }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.market', on: false }), { ok: true });
  assert.deepEqual(await invoke(IPC.compRemove, 'test.other'), { ok: true });
  assert.deepEqual(r.settings().market, market);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.market'), { ok: true });
  assert.deepEqual(r.settings().market, DEFAULT_MARKET);
});

test('仅本次运行加载的组件：不在列表中，不可卸载，组件进程正常加载', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-manager-extra-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extra = writeComponent(root, 'dev.display', { page: undefined, main: 'main.js', provides: { panels: {} } });
  const r = rig(t, dir => writeComponent(dir, 'test.a'), [extra]);
  r.manager.start();
  assert.deepEqual((await r.list()).rows.map(row => row.id), ['test.a']);
  assert.deepEqual((await r.manager.mainComponents()).map(c => c.id), ['dev.display']);
  assert.deepEqual(r.manager.active.providers('panels'), ['dev.display']);
  const removed = await invoke(IPC.compRemove, 'dev.display') as { ok: boolean };
  assert.equal(removed.ok, false);
  assert.ok(fs.existsSync(path.join(extra, 'component.json')));
  assert.deepEqual(r.settings().groups, ['test.a']);
});

test('仅本次运行加载的组件因服务版本不符不加载：启动时和原因变化时各写一行警告，原因不变时不重复写；再次不符时重新写', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-manager-extra-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extra = writeComponent(root, 'dev.display', serviceOf('panels', { requires: { lyrics: { version: '^1.2.0' }, score: { version: '^1.0.0', optional: true } } }));
  const r = rig(t, dir => {
    writeComponent(dir, 'test.lyrics', serviceOf('lyrics', { provides: { lyrics: { version: '1.0.0' } } }));
    writeComponent(dir, 'test.score', serviceOf('score'));
    writeComponent(dir, 'test.other');
  }, [extra]);
  // 取出上次取出之后写的不加载的日志
  const taken = (): string[] => r.logs.splice(0).filter(line => line.includes('not loaded'));
  const old = 'needs lyrics 1.2.0 or later, but test.lyrics provides 1.0.0';
  r.manager.start();
  assert.deepEqual(taken(), [`warn dev.display not loaded: ${old}; needs score ^1.0.0, but test.score does not state a version`]);
  // 改动与它无关：原因不变，不写
  r.manager.apply({ kind: 'on', id: 'test.other', on: false });
  assert.deepEqual(taken(), []);
  r.manager.apply({ kind: 'on', id: 'test.score', on: false });
  assert.deepEqual(taken(), [`warn dev.display not loaded: ${old}`]);
  // 提供者换为相符的版本：加载，不写；再次不符时重新写
  const lyrics = (version: string): Promise<void> => installZip(r, 'test.lyrics', serviceOf('lyrics', { provides: { lyrics: { version } } }));
  await lyrics('1.3.0');
  assert.deepEqual([taken(), r.manager.active.providers('panels')], [[], ['dev.display']]);
  await lyrics('2.0.0');
  assert.deepEqual(taken(), ['warn dev.display not loaded: only supports lyrics ^1.2.0, but test.lyrics provides 2.0.0']);
  await lyrics('1.0.0');
  assert.deepEqual(taken(), [`warn dev.display not loaded: ${old}`]);
});

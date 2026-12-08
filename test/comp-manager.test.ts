import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { electron, FakeProcess, invoke, invokeFrom, ipc, refused, resetElectron, senders, settled, until, writeComponent } from './comp-helpers.ts';
import { POLICY } from '../src/main/ipc.ts';
import { readComponents } from '../src/main/components/settings.ts';
import { TAR } from '../src/main/components/store.ts';
import { BUS_COMPONENT_REMOVED, IPC, type ComponentList, type ComponentPatch, type ComponentSettings } from '../src/shared/types.ts';

// manager.ts 导入 electron：在假接口装好之后加载
const { ComponentManager } = await import('../src/main/components/manager.ts');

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
    pkg.dependencies[arg.slice(0, at)] = arg.slice(at + 1);
    writeComponent(path.join(cwd, 'node_modules'), id, manifest, arg.slice(0, at));
    fs.writeFileSync(file, JSON.stringify(pkg));
    setImmediate(() => p.emit('exit', 0));
    return p;
  };
}

// 仓库里 PACKAGE 的包信息(发布满一天)
const registryDoc = (id: string): object => ({
  name: PACKAGE, 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': new Date(Date.now() - 3 * 86_400_000).toISOString() },
  versions: { '1.0.0': { version: '1.0.0', license: 'MIT', foxpanel: { id, form: 'part', of: 'sidepage', name: 'X' } } },
});

interface Rig {
  root: string;
  dir: string;                       // 组件目录
  manager: InstanceType<typeof ComponentManager>;
  settings(): ComponentSettings;
  saves(): number;                   // 保存过几次设置
  scans(): number;                   // 扫描过几次
  changed: number[];                 // 每通知宿主一次「组件变了」记一项
  sent: [string, unknown][];         // 发给主窗口的消息
  bus: [string, unknown][];
  hostErrors: Map<string, string>;   // 组件进程里加载出错的组件(测试里可以改)
  pageErrors: Map<string, string>;   // 面板页面出错的组件(测试里可以改)
  standby: Map<string, string[]>;    // 登记了远程服务、正待命的组件(测试里可以改)
  list(): Promise<ComponentList>;
}

// 一套临时数据文件夹上的组件管理；prepare 在启动前往组件目录(dir)和预装组件的目录(pre)里放东西；
// extra 是只在这次运行加载的组件文件夹；workspace = 从源码运行(预装组件直接读 pre)
function rig(t: TestContext, prepare: (dir: string, pre: string) => void = () => undefined, extra: string[] = [], workspace = false): Rig {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-manager-'));
  const pre = path.join(root, 'pre');
  const dir = path.join(root, 'data', 'components');
  fs.mkdirSync(pre);
  fs.mkdirSync(dir, { recursive: true });
  prepare(dir, pre);
  let settings = readComponents(undefined, pre);
  let saves = 0;
  const changed: number[] = [];
  const sent: [string, unknown][] = [];
  const bus: [string, unknown][] = [];
  const hostErrors = new Map<string, string>();
  const pageErrors = new Map<string, string>();
  const standby = new Map<string, string[]>();
  // 主窗口只用到这两个成员
  const win = { isDestroyed: () => false, webContents: { send: (channel: string, data: unknown) => sent.push([channel, data]) } } as unknown as BrowserWindow;
  const manager = new ComponentManager({
    userData: path.join(root, 'data'), preinstalled: pre, workspace, extra, yarn: 'yarn.cjs', yarnHost: 'yarn-host.cjs', version: '0.1.0',
    get: () => settings, changed: () => { changed.push(changed.length); }, bus: (channel, data) => bus.push([channel, data]),
    save: s => {
      settings = s;
      saves++;
    },
    host: () => ({ status: 'idle', errors: hostErrors, restart: () => undefined }), standby: () => standby,
    window: () => win, pageErrors: () => pageErrors, log: () => undefined,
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
  return { root, dir, manager, settings: () => settings, saves: () => saves, scans: () => scans, changed, sent, bus, hostErrors, pageErrors, standby, list: () => invoke(IPC.compList) as Promise<ComponentList> };
}

const listEvents = (r: Rig): number => r.sent.filter(([channel]) => channel === IPC.compListEvent).length;
// 推给主窗口的各次页面组件计划
const windowPlans = (r: Rig): unknown[] => r.sent.filter(([channel]) => channel === IPC.windowPlanEvent).map(([, plan]) => plan);
const nextTurn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

test('until：等到条件为真就返回；超时的报错带上等了多久和当时的情况', async () => {
  let n = 0;
  await until(() => ++n >= 3);
  assert.equal(n, 3);
  await assert.rejects(until(() => false, () => 'version 1.0.0', 60), /^Error: timed out after \d+ ms: version 1\.0\.0$/);
  await assert.rejects(until(() => false, undefined, 60), /^Error: timed out after \d+ ms$/);
});

test('启动扫描一次；secret 解密完只把列表推给主窗口', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.a', { config: config() }));
  r.manager.start();
  assert.equal(r.scans(), 1);
  await until(() => listEvents(r) === 1);
  assert.equal(r.scans(), 1);
  assert.equal(r.changed.length, 0);
});

test('改设置、存 secret 不重新扫描，照样发布；格式不对的改动不动设置', async t => {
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
    { kind: 'order', ids: ['test.a'] },
    { kind: 'groups', groups: [{ id: 'g', name: '组', ids: ['test.a'] }] },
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
  assert.deepEqual(await invoke(IPC.compSecret, 'test.a', 'n', 'x'), { ok: false, error: '没有这个设置项' });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.a', 'apiKey', 5), { ok: false, error: '参数不对' });
  assert.equal(r.changed.length, quiet.length + 1);
  assert.equal(r.scans(), 1);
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
  assert.equal(r.manager.store.get('test.dev')?.dev, true);
  assert.deepEqual(r.settings().order, ['test.dev']);
  // 文件夹里的文件改了：监视触发重载
  writeComponent(path.join(r.root, 'work'), 'test.dev', { version: '1.1.0' });
  await until(() => r.manager.store.get('test.dev')?.manifest.version === '1.1.0', () => `version ${r.manager.store.get('test.dev')?.manifest.version ?? 'none'}, ${r.scans()} scans`);
  assert.ok(r.scans() > 3);
  // 等连续的文件事件过去
  await settled(() => r.scans());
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
  // 选的文件夹清单不合格：不登记
  electron.picked = { canceled: false, filePaths: [r.root] };
  assert.equal((await invoke(IPC.compDevAdd) as { ok: boolean }).ok, false);
  electron.picked = { canceled: true, filePaths: [] };
  assert.deepEqual(await invoke(IPC.compDevAdd), { ok: true });
  assert.deepEqual(r.settings().dev, []);
});

test('开发文件夹里面板的入口文件保存后：监视触发、通知宿主组件变了，这块面板的计划(页面的重载签名)跟着换，别的面板的计划不变', async t => {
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
  const planOf = (id: string): string => JSON.stringify(r.manager.store.panelPlans(r.settings()).find(p => p.id === id) ?? '');
  const before = { kb: planOf('test.kb'), clock: planOf('test.clock') };
  assert.match(before.kb, /fox:\/\/component\/test\.kb\/panel\.js\?t=\d+/);
  assert.match(before.clock, /fox:\/\/component\/test\.clock\/panel\.js\?t=1700000"/);
  // 等加载文件夹时的文件事件过去
  await settled(() => r.changed.length);
  const notified = r.changed.length;
  fs.writeFileSync(entry, '// clock, saved');
  fs.utimesSync(entry, 1800, 1800);
  await until(() => r.changed.length > notified, () => `${r.changed.length} notifications, ${notified} before the save`);
  assert.match(planOf('test.clock'), /fox:\/\/component\/test\.clock\/panel\.js\?t=1800000"/);
  assert.notEqual(planOf('test.clock'), before.clock);
  assert.equal(planOf('test.kb'), before.kb);
});

test('装 zip、卸载、删不能加载的文件夹都重新扫描；卸载后清掉设置并经总线通知', async t => {
  const r = rig(t, dir => {
    fs.mkdirSync(path.join(dir, 'test.bad'));
    fs.writeFileSync(path.join(dir, 'test.bad', 'component.json'), '{');
  });
  r.manager.start();
  const src = writeComponent(path.join(r.root, 'src'), 'test.zip', { config: config() });
  const zip = path.join(r.root, 'a.zip');
  execFileSync(TAR, ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
  electron.picked = { canceled: false, filePaths: [zip] };
  const preview = await invoke(IPC.compPick) as { ok: boolean };
  assert.equal(preview.ok, true);
  assert.equal(r.scans(), 1);
  assert.deepEqual(await invoke(IPC.compInstall, true), { ok: true });
  assert.equal(r.scans(), 2);
  assert.deepEqual((await r.list()).rows.map(x => x.id), ['test.zip']);
  assert.deepEqual(r.settings().order, ['test.zip']);
  // 没有选好的包时确认安装报错(失败的安装也扫描)，放弃不报错
  assert.equal((await invoke(IPC.compInstall, true) as { ok: boolean }).ok, false);
  assert.equal(r.scans(), 3);
  assert.deepEqual(await invoke(IPC.compInstall, false), { ok: true });
  assert.equal(r.scans(), 3);

  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.zip', values: { n: 7 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.zip', 'apiKey', 'sk-1'), { ok: true });
  await invoke(IPC.storageCall, 'test.zip', { op: 'set', key: 'k', value: 1 });
  await assert.rejects(invoke(IPC.storageCall, 'test.zip', { op: 'x', key: 'k' }), /操作不对/);
  await assert.rejects(invoke(IPC.storageCall, 5, { op: 'get', key: 'k' }), /参数不对/);
  assert.equal(await invoke(IPC.storageCall, 'test.zip', { op: 'get', key: 'k' }), 1);

  // 只打开登记过的组件文件夹
  await invoke(IPC.compOpenFolder, r.root);
  await invoke(IPC.compOpenFolder, path.join(r.dir, 'test.zip'));
  assert.deepEqual(electron.opened, [path.join(r.dir, 'test.zip')]);

  // id 不是「作者.名字」格式：不删任何东西
  assert.equal((await invoke(IPC.compRemove, '../../src/test.zip') as { ok: boolean }).ok, false);
  assert.ok(fs.existsSync(path.join(src, 'component.json')));
  assert.equal(r.scans(), 4);
  assert.deepEqual(await invoke(IPC.compRemove, 5), { ok: false, error: '参数不对' });
  assert.equal(r.scans(), 4);

  assert.deepEqual(await invoke(IPC.compRemove, 'test.zip'), { ok: true });
  assert.equal(r.scans(), 5);
  assert.ok(!fs.existsSync(path.join(r.dir, 'test.zip')));
  assert.deepEqual([r.settings().order, r.settings().config], [[], {}]);
  assert.equal(r.manager.secrets.has('test.zip', 'apiKey'), false);
  assert.equal(await invoke(IPC.storageCall, 'test.zip', { op: 'get', key: 'k' }), null);
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.zip']]);

  const bad = path.join(r.dir, 'test.bad');
  assert.deepEqual((await r.list()).broken.map(b => b.folder), [bad]);
  assert.deepEqual(await invoke(IPC.compRemoveBroken, bad), { ok: true });
  assert.equal(r.scans(), 6);
  assert.ok(!fs.existsSync(bad));
  assert.deepEqual((await r.list()).broken, []);
  assert.equal((await invoke(IPC.compRemoveBroken, r.root) as { ok: boolean }).ok, false);
  assert.ok(fs.existsSync(r.root));
});

test('改磁盘的操作失败：重新扫描并发布，列表和磁盘一致', async t => {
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
  // 文件夹被外部删掉：卸载报错，这一行从列表里消失
  fs.rmSync(path.join(r.dir, 'test.a'), { recursive: true });
  assert.deepEqual(await invoke(IPC.compRemove, 'test.a'), { ok: false, error: '没有这个组件' });
  assert.equal(r.scans(), 2);
  assert.equal(r.changed.length, 1);
  assert.deepEqual(await ids(), ['test.b', 'test.npm']);

  // zip 覆盖安装时复制失败：旧文件夹已删，列表里没有它
  const src = writeComponent(path.join(r.root, 'src'), 'test.b', { version: '2.0.0' });
  const zip = path.join(r.root, 'b.zip');
  execFileSync(TAR, ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
  electron.picked = { canceled: false, filePaths: [zip] };
  assert.equal((await invoke(IPC.compPick) as { ok: boolean }).ok, true);
  const copy = t.mock.method(fs, 'cpSync', () => { throw new Error('ENOSPC: no space left on device'); });
  assert.deepEqual(await invoke(IPC.compInstall, true), { ok: false, error: 'ENOSPC: no space left on device' });
  copy.mock.restore();
  assert.equal(r.scans(), 3);
  assert.equal(r.changed.length, 2);
  assert.deepEqual(await ids(), ['test.npm']);

  // 卸 npm 包时包的文件夹删不掉(文件被占用)：报错，包还在依赖清单里，这一行还在
  const busy = t.mock.method(fs, 'rmSync', () => { throw new Error('EBUSY: resource busy or locked'); });
  assert.deepEqual(await invoke(IPC.compRemove, 'test.npm'), { ok: false, error: 'EBUSY: resource busy or locked' });
  busy.mock.restore();
  assert.equal(r.scans(), 4);
  assert.equal(r.changed.length, 3);
  assert.deepEqual(await ids(), ['test.npm']);
  assert.deepEqual(r.manager.yarn.dependencies(), { [PACKAGE]: '1.0.0' });
  assert.deepEqual((await r.list()).broken.map(b => b.name).sort(), ['test.bad']);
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

  // 删不掉的坏文件夹：报错，仍列在 broken 里
  const bad = path.join(r.dir, 'test.bad');
  const rm = t.mock.method(fs, 'rmSync', () => { throw new Error('EBUSY: resource busy or locked'); });
  assert.deepEqual(await invoke(IPC.compRemoveBroken, bad), { ok: false, error: 'EBUSY: resource busy or locked' });
  rm.mock.restore();
  assert.equal(r.scans(), 6);
  assert.equal(r.changed.length, 5);
  assert.ok((await r.list()).broken.some(b => b.folder === bad));
  assert.deepEqual(r.bus, []);
});

test('npm 装上、卸载都重新扫描；参数不对的不执行', async t => {
  const r = rig(t);
  r.manager.start();
  electron.fork = fakeYarn('test.npm', {});
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  for (const bad of [null, { op: 'add', name: PACKAGE }, { op: 'x', name: PACKAGE }, { op: 'remove' }]) {
    assert.deepEqual(await invoke(IPC.compNpm, bad), { ok: false, error: '参数不对' });
  }
  assert.equal((await invoke(IPC.compNpm, { op: 'remove', name: 'left-pad' }) as { ok: boolean }).ok, false);
  assert.equal(r.scans(), 1);
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }), { ok: true });
  assert.equal(r.scans(), 2);
  assert.equal(r.manager.store.get('test.npm')?.npm, PACKAGE);
  assert.deepEqual(r.settings().order, ['test.npm']);
  assert.equal(r.changed.length, 1);
  // 按组件 id 卸载 npm 装的组件：卸包
  assert.deepEqual(await invoke(IPC.compRemove, 'test.npm'), { ok: true });
  assert.equal(r.scans(), 3);
  assert.deepEqual([r.manager.store.all.length, r.manager.yarn.dependencies(), r.settings().order], [0, {}, []]);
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
  assert.equal(r.manager.store.get('test.npm')?.workspace, true);
  assert.equal(r.manager.store.get('test.npm')?.npm, undefined);
  assert.deepEqual(r.manager.yarn.dependencies(), { [PACKAGE]: '1.0.0' });
  assert.equal(fs.existsSync(path.join(r.dir, 'node_modules', PACKAGE, 'component.json')), true);
  assert.deepEqual(await invoke(IPC.compNpm, { op: 'remove', name: PACKAGE }), { ok: true });
  assert.equal(r.manager.store.get('test.npm')?.workspace, true);
  assert.equal(r.settings().config['test.npm']?.['n'], 7);
  assert.equal(r.manager.secrets.has('test.npm', 'apiKey'), true);
  assert.equal(await invoke(IPC.storageCall, 'test.npm', { op: 'get', key: 'k' }), 1);
  assert.deepEqual(r.bus, []);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.npm'), { ok: false, error: '从源码运行时，随程序带的组件不能卸载' });
});

test('npm 装完发现包里组件的 id 和 package.json 写的不一致：卸掉并报错', async t => {
  const r = rig(t);
  r.manager.start();
  electron.fork = fakeYarn('test.other', {});
  t.mock.method(globalThis, 'fetch', () => Promise.resolve(new Response(JSON.stringify(registryDoc('test.npm')))));
  const result = await invoke(IPC.compNpm, { op: 'add', name: PACKAGE, version: '1.0.0' }) as { ok: boolean; error?: string };
  assert.match(result.error ?? '', /不一致/);
  assert.deepEqual([r.manager.store.all.length, r.manager.yarn.dependencies(), r.settings().order], [0, {}, []]);
});

test('卸掉盖在同 id 文件夹组件上面的 npm 包：设置、secret、数据留给文件夹组件', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.x', { config: config() });
    writeComponent(path.join(dir, 'node_modules'), 'test.x', { version: '3.0.0', config: config() }, PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '3.0.0' } }));
  });
  r.manager.start();
  electron.fork = fakeYarn('test.x', {});
  assert.equal(r.manager.store.get('test.x')?.npm, PACKAGE);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'configs', id: 'test.x', values: { n: 5 } }), { ok: true });
  assert.deepEqual(await invoke(IPC.compSecret, 'test.x', 'apiKey', 'sk-1'), { ok: true });
  await invoke(IPC.storageCall, 'test.x', { op: 'set', key: 'k', value: 1 });

  assert.deepEqual(await invoke(IPC.compRemove, 'test.x'), { ok: true });
  const left = r.manager.store.get('test.x');
  assert.deepEqual([left?.npm, left?.manifest.version], [undefined, '1.0.0']);
  assert.deepEqual(r.settings().config, { 'test.x': { n: 5 } });
  assert.equal(r.manager.secrets.has('test.x', 'apiKey'), true);
  assert.equal(await invoke(IPC.storageCall, 'test.x', { op: 'get', key: 'k' }), 1);
  assert.deepEqual(r.bus, []);
  assert.deepEqual((await r.list()).rows.map(x => [x.id, x.version]), [['test.x', '1.0.0']]);

  // 文件夹组件也卸掉：这时才清
  assert.deepEqual(await invoke(IPC.compRemove, 'test.x'), { ok: true });
  assert.deepEqual(r.settings().config, {});
  assert.equal(r.manager.secrets.has('test.x', 'apiKey'), false);
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.x']]);
});

test('主窗口的页面组件计划：变了才推给主窗口', async t => {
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
});

// 随程序带的两个预装组件：test.on，和清单写了不开的 test.held；各带一份 npm 包的 package.json
function writePreinstalled(pre: string): void {
  writeComponent(pre, 'test.on');
  writeComponent(pre, 'test.held', { enabled: false });
  for (const id of ['test.on', 'test.held']) {
    fs.writeFileSync(path.join(pre, id, 'package.json'), JSON.stringify({ name: `foxpanel-component-${id.replace('.', '-')}`, version: '1.0.0' }));
  }
  fs.writeFileSync(path.join(pre, 'preinstalled.json'), JSON.stringify(['test.on', 'test.held']));
}

test('启动时预装组件装进组件项目，新装上的排到顺序最后，清单写了 enabled: false 的关着；卸掉的下次启动不装回来', async t => {
  const r = rig(t, (dir, pre) => {
    writeComponent(dir, 'test.old');
    writePreinstalled(pre);
  });
  r.manager.start();
  assert.deepEqual([r.settings().order, r.settings().off], [['test.on', 'test.held'], ['test.held']]);
  assert.deepEqual(r.manager.store.active(r.settings()).map(c => c.manifest.id), ['test.on', 'test.old']);
  assert.deepEqual(r.manager.yarn.dependencies(), { 'foxpanel-component-test-held': '1.0.0', 'foxpanel-component-test-on': '1.0.0' });
  assert.equal(r.manager.store.get('test.on')?.npm, 'foxpanel-component-test-on');
  assert.equal(r.manager.store.get('test.on')?.dir, path.join(r.dir, 'node_modules', 'foxpanel-component-test-on'));
  // 卸掉一个预装组件：不跑 yarn；再启动一次不装回来
  electron.fork = () => { throw new Error('卸包不该跑 yarn'); };
  assert.deepEqual(await invoke(IPC.compRemove, 'test.on'), { ok: true });
  assert.deepEqual(r.manager.yarn.dependencies(), { 'foxpanel-component-test-held': '1.0.0' });
  assert.deepEqual(r.bus, [[BUS_COMPONENT_REMOVED, 'test.on']]);
  r.manager.start();
  assert.equal(r.manager.store.get('test.on'), undefined);
  assert.deepEqual(r.settings().order, ['test.held']);
});

test('从源码运行：预装组件不装进组件项目，直接读构建产物，顺序和开关照常；卸载不了', async t => {
  const r = rig(t, (_dir, pre) => writePreinstalled(pre), [], true);
  r.manager.start();
  assert.deepEqual([r.settings().order, r.settings().off], [['test.on', 'test.held'], ['test.held']]);
  assert.deepEqual(r.manager.yarn.dependencies(), {});
  const on = r.manager.store.get('test.on');
  assert.deepEqual([on?.workspace, on?.npm, on?.dir], [true, undefined, path.join(r.root, 'pre', 'test.on')]);
  assert.deepEqual(await invoke(IPC.compRemove, 'test.on'), { ok: false, error: '从源码运行时，随程序带的组件不能卸载' });
  assert.ok(r.manager.store.get('test.on'));
  assert.deepEqual(r.bus, []);
});

test('组件进程状态变了：同一轮里的多次只推一次列表；停了之后不推', async t => {
  const r = rig(t, dir => writeComponent(dir, 'test.a'));
  r.manager.start();
  await until(() => listEvents(r) === 1);
  for (let i = 0; i < 3; i++) r.manager.hostChanged();
  assert.equal(listEvents(r), 1);
  await nextTurn();
  assert.equal(listEvents(r), 2);
  // 排着的一次遇上发布：发布时推过，不另推
  r.manager.hostChanged();
  r.manager.apply({ kind: 'on', id: 'test.a', on: false });
  assert.equal(listEvents(r), 3);
  await nextTurn();
  assert.equal(listEvents(r), 3);
  r.manager.hostChanged();
  r.manager.stop();
  await nextTurn();
  assert.equal(listEvents(r), 3);
});

test('主进程组件的设置：提供者交出的设置连同解密后的 secret 在 exposed 里那个服务名下，config 里只有自己的；同一个 secret 一次加载只解密一次', async t => {
  const out = { page: undefined, main: 'main.js', provides: ['output'], requires: ['cloud'] };
  const r = rig(t, dir => {
    writeComponent(dir, 'test.cloud', { page: undefined, provides: ['cloud'], config: config('cloud', true) });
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
  // 条目里只有这几栏；写了同一个进程名的 group 相同，没写 process 的是空串
  for (const c of list) assert.deepEqual(Object.keys(c).sort(), ['config', 'exposed', 'file', 'group', 'id', 'mtime'], c.id);
  assert.deepEqual(list.map(c => c.group), ['outs', 'outs', '']);
});

test('主进程组件的设置：自己的设置项和提供者交出的 secret 同名时各是各的值；提供者没写 expose 的服务不在 exposed 里，它的 secret 不解密', async t => {
  const out = { page: undefined, main: 'main.js', provides: ['output'], requires: ['cloud', 'vault'] };
  // 自己的 apiKey 是普通的文字设置
  const plain = { type: 'object', dict: { apiKey: { type: 'string', meta: { description: 'k', default: 'plain-text' } } } };
  const r = rig(t, dir => {
    writeComponent(dir, 'test.cloud', { page: undefined, provides: ['cloud'], config: config(undefined, true) });
    writeComponent(dir, 'test.vault', { page: undefined, provides: ['vault'], config: config('vault') });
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

test('列表里的错误：组件进程里加载出错的和面板页面出错的都显示在那个组件上，两样都有时用加载的错误', async t => {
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
  const closed = [...electron.handlers.keys()].filter(channel => !names.some(n => IPC[n] === channel && POLICY[n].includes('panel')));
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

test('正在提供的功能：开着且声明了面板的组件有 panel；在用的部件、皮肤、数据是它的形式；服务、关着的、要的服务没开的没有', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.kb', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200, slots: { sidepage: {} } } });
    writeComponent(dir, 'test.both', { page: undefined, main: 'main.js', provides: ['clock'], panel: { page: 'panel.js', width: 480, height: 200 } });
    writeComponent(dir, 'test.side');
    writeComponent(dir, 'test.needy', { requires: ['cloud'] });
    writeComponent(dir, 'test.off', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200 } });
    fs.writeFileSync(path.join(writeComponent(dir, 'test.skin', { page: undefined, skin: 'skin.css' }), 'skin.css'), '');
    writeComponent(dir, 'test.zone', { page: undefined, contributes: { clock: { zone: 'UTC' } } });
    writeComponent(dir, 'test.lost', { page: undefined, contributes: { cloud: {} } });
    writeComponent(dir, 'test.tool', { slot: 'sidepage', panel: { page: 'panel.js', width: 480, height: 200 } });
    writeComponent(dir, 'test.svc', { page: undefined, main: 'main.js', provides: ['notes'] });
  });
  r.manager.start();
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.off', on: false }), { ok: true });
  const features = Object.fromEntries((await r.list()).rows.map(row => [row.id, row.features]));
  assert.deepEqual(features, {
    'test.both': ['panel'], 'test.kb': ['panel'], 'test.needy': undefined, 'test.off': undefined, 'test.side': ['part'],
    'test.skin': ['skin'], 'test.zone': ['data'], 'test.lost': undefined, 'test.tool': ['panel'], 'test.svc': undefined,
  });
  // 都不用皮肤之后没有这一栏
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'none', key: 'skin:' }), { ok: true });
  assert.ok(!('features' in ((await r.list()).rows.find(row => row.id === 'test.skin') ?? assert.fail('test.skin'))));
});

test('列表里的待命一栏：登记了远程服务、正待命的组件带上那些服务名，别的组件没有这一栏', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.a');
    writeComponent(dir, 'test.b');
  });
  r.manager.start();
  const standby = async (): Promise<Record<string, string[] | undefined>> => Object.fromEntries((await r.list()).rows.map(row => [row.id, row.standby]));
  assert.deepEqual(await standby(), { 'test.a': undefined, 'test.b': undefined });
  r.standby.set('test.b', ['dictation', 'translation']);
  r.standby.set('test.a', []);
  assert.deepEqual(await standby(), { 'test.a': undefined, 'test.b': ['dictation', 'translation'] });
  assert.ok((await r.list()).rows.every(row => row.id === 'test.b' || !('standby' in row)));
  r.standby.clear();
  assert.deepEqual(await standby(), { 'test.a': undefined, 'test.b': undefined });
});

// 只有主进程入口的服务组件的清单
const serviceOf = (provides: string, more: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ page: undefined, main: 'main.js', provides: [provides], ...more });

// 设置的 Schema：选用 synth 服务的 provider 设置项和一个数字
const pickConfig = {
  type: 'object',
  dict: {
    provider: { type: 'string', meta: { description: 'p', role: 'provider', service: 'synth' } },
    n: { type: 'number', meta: { description: 'n', default: 1 } },
  },
};

test('主窗口发来的改动连带打开依赖：打开、选用一个组件，或它开着时保存 provider 设置项，同一次保存里打开它依赖的组件；主进程组件要的开关只动那一个', async t => {
  const ids = ['test.cand', 'test.cloud', 'test.ime', 'test.synth', 'test.synth-b', 'test.tts'];
  const r = rig(t, dir => {
    writeComponent(dir, 'test.tts', serviceOf('output', { config: pickConfig }));
    writeComponent(dir, 'test.synth', serviceOf('synth', { requires: ['cloud'] }));
    writeComponent(dir, 'test.synth-b', serviceOf('synth'));
    writeComponent(dir, 'test.cloud', serviceOf('cloud'));
    writeComponent(dir, 'test.cand', { slot: 'candidates', requires: ['keyboard'] });
    writeComponent(dir, 'test.ime', serviceOf('keyboard'));
    // 候选栏的插槽只放一个部件的面板，一直开着
    writeComponent(dir, 'test.kb', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200, slots: { candidates: { single: true } } } });
  });
  r.manager.start();
  for (const id of ids) r.manager.apply({ kind: 'on', id, on: false });
  const off = (): string[] => [...r.settings().off].sort();
  // 除了这几个都关着
  const allBut = (...open: string[]): string[] => ids.filter(id => !open.includes(id));
  const set = (patch: ComponentPatch): Promise<unknown> => invoke(IPC.compSet, patch);
  assert.deepEqual(off(), ids);

  // 设置的主人关着时保存选用的组件：只记选用的提供者
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { provider: 'test.synth' } }), { ok: true });
  assert.deepEqual([r.settings().chosen, off()], [{ synth: 'test.synth' }, ids]);
  // 主进程组件要的开关：只动那一个，它选用的组件、必需的服务不打开
  r.manager.apply({ kind: 'on', id: 'test.tts', on: true });
  assert.deepEqual(off(), allBut('test.tts'));
  r.manager.apply({ kind: 'on', id: 'test.tts', on: false });
  // 主窗口打开它：选用的组件和那个组件必需的服务一起打开，只保存一次、发布一次
  const [saves, published] = [r.saves(), r.changed.length];
  assert.deepEqual(await set({ kind: 'on', id: 'test.tts', on: true }), { ok: true });
  assert.deepEqual(off(), allBut('test.tts', 'test.synth', 'test.cloud'));
  assert.deepEqual([r.saves(), r.changed.length], [saves + 1, published + 1]);
  // 它开着时换一家：新选的打开，前一家还开着
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { provider: 'test.synth-b' } }), { ok: true });
  assert.deepEqual(off(), allBut('test.tts', 'test.synth', 'test.cloud', 'test.synth-b'));
  // 保存的设置里没有 provider 设置项时不连带，有时连带
  r.manager.apply({ kind: 'on', id: 'test.synth-b', on: false });
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { n: 2 } }), { ok: true });
  assert.deepEqual(off(), allBut('test.tts', 'test.synth', 'test.cloud'));
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { n: 3, provider: 'test.synth-b' } }), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().config['test.tts'], off()], [{ synth: 'test.synth-b' }, { n: 3 }, allBut('test.tts', 'test.synth', 'test.cloud', 'test.synth-b')]);
  // 选用单选插槽的部件：记进选用记录，它必需的服务一起打开
  assert.deepEqual(await set({ kind: 'use', id: 'test.cand' }), { ok: true });
  assert.deepEqual([r.settings().chosen, off()], [{ synth: 'test.synth-b', 'slot:candidates': 'test.cand' }, []]);
  // 可以和同类同时开着的组件不能选用
  assert.deepEqual(await set({ kind: 'use', id: 'test.tts' }), { ok: false, error: '这个组件可以和同类的同时开着' });
  // 关掉一个组件不带上别的；不合格的改动不动设置
  assert.deepEqual(await set({ kind: 'on', id: 'test.cloud', on: false }), { ok: true });
  assert.deepEqual(off(), ['test.cloud']);
  const before = r.settings();
  assert.deepEqual(await set({ kind: 'configs', id: 'test.tts', values: { provider: 'test.cloud' } }), { ok: false, error: '设置的值不对：provider' });
  assert.equal(r.settings(), before);
});

test('主窗口打开一个组件：它必需的服务有只在这次运行加载的组件提供时，装着的同名提供者不打开', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-manager-extra-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extra = writeComponent(root, 'dev.display', serviceOf('panels'));
  const r = rig(t, dir => {
    writeComponent(dir, 'test.pan', { requires: ['panels'] });
    writeComponent(dir, 'test.vr', serviceOf('panels'));
  }, [extra]);
  r.manager.start();
  for (const id of ['test.pan', 'test.vr']) r.manager.apply({ kind: 'on', id, on: false });
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.pan', on: true }), { ok: true });
  assert.deepEqual(r.settings().off, ['test.vr']);
  assert.deepEqual(r.manager.store.active(r.settings()).map(c => c.manifest.id), ['dev.display', 'test.pan']);
});

test('装上皮肤、单选插槽的部件：先关着；可以和同类同时开着的部件装上就开着', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.kb', { page: undefined, panel: { page: 'panel.js', width: 480, height: 200, slots: { candidates: { single: true }, sidepage: {} } } });
  });
  r.manager.start();
  const install = async (id: string, extra: Record<string, unknown> = {}): Promise<void> => {
    const src = writeComponent(path.join(r.root, 'src'), id, extra);
    fs.writeFileSync(path.join(src, 'skin.css'), '');
    const zip = path.join(r.root, `${id}.zip`);
    execFileSync(TAR, ['-a', '-cf', zip, '-C', src, '.'], { windowsHide: true });
    electron.picked = { canceled: false, filePaths: [zip] };
    assert.equal((await invoke(IPC.compPick) as { ok: boolean }).ok, true, id);
    assert.deepEqual(await invoke(IPC.compInstall, true), { ok: true }, id);
  };
  await install('test.cand', { slot: 'candidates' });
  await install('test.skin', { page: undefined, skin: 'skin.css' });
  await install('test.side');
  assert.deepEqual([r.settings().off, r.settings().chosen], [['test.cand', 'test.skin'], {}]);
  // 选用之后在用；都不用时关掉并去掉记录
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'use', id: 'test.skin' }), { ok: true });
  assert.deepEqual([r.settings().off, r.settings().chosen], [['test.cand'], { 'skin:': 'test.skin' }]);
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'none', key: 'skin:' }), { ok: true });
  assert.deepEqual([[...r.settings().off].sort(), r.settings().chosen], [['test.cand', 'test.skin'], {}]);
  // 键不是装着的皮肤、单选插槽的：改动不收，设置不动
  for (const key of ['slot:sidepage', 'skin']) assert.equal((await invoke(IPC.compSet, { kind: 'none', key }) as { ok: boolean }).ok, false, key);
  assert.deepEqual([...r.settings().off].sort(), ['test.cand', 'test.skin']);
});

test('一个服务在用的提供者从一个变成几个：保存这次改动时把原来那个记成选用的', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.a', serviceOf('synth'));
    writeComponent(dir, 'test.b', serviceOf('synth'));
  });
  r.manager.start();
  // 两个都在用、没有记录：关掉一个不记
  r.manager.apply({ kind: 'on', id: 'test.b', on: false });
  assert.deepEqual(r.settings().chosen, {});
  // 再打开：原来唯一在用的那个记成选用的
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'on', id: 'test.b', on: true }), { ok: true });
  assert.deepEqual([r.settings().chosen, r.settings().off], [{ synth: 'test.a' }, []]);
  // 选用另一个
  assert.deepEqual(await invoke(IPC.compSet, { kind: 'choose', service: 'synth', id: 'test.b' }), { ok: true });
  assert.deepEqual(r.settings().chosen, { synth: 'test.b' });
});

test('卸载一个组件(文件夹里的、npm 包)：选用它的记录去掉，列表里是剩下的唯一提供者、一个都不剩时按没选；别的设置不动', async t => {
  const r = rig(t, dir => {
    writeComponent(dir, 'test.tts', serviceOf('output', { config: pickConfig }));
    writeComponent(dir, 'test.other', serviceOf('output', { config: pickConfig }));
    writeComponent(dir, 'test.synth', serviceOf('synth'));
    writeComponent(path.join(dir, 'node_modules'), 'test.npm', serviceOf('synth'), PACKAGE);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { [PACKAGE]: '1.0.0' } }));
  });
  r.manager.start();
  electron.fork = () => { throw new Error('卸包不该跑 yarn'); };
  // 各组件的 provider 设置项的值和列表里选中的组件；一个服务选用的提供者只有一个，有这个设置项的组件看到的都是它
  const picked = async (): Promise<Record<string, unknown>> => Object.fromEntries((await r.list()).rows.flatMap(row => (
    row.picks ? [[row.id, [row.config['provider'], row.picks[0]?.id]]] : []
  )));
  // 两个提供者都在用、没有选用记录：按没选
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

test('只在这次运行加载的组件：不在列表里，卸载不了，组件进程照常加载它', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-manager-extra-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extra = writeComponent(root, 'dev.display', { page: undefined, main: 'main.js', provides: ['panels'] });
  const r = rig(t, dir => writeComponent(dir, 'test.a'), [extra]);
  r.manager.start();
  assert.deepEqual((await r.list()).rows.map(row => row.id), ['test.a']);
  assert.deepEqual((await r.manager.mainComponents()).map(c => c.id), ['dev.display']);
  assert.deepEqual(r.manager.store.providers('panels', r.settings()), ['dev.display']);
  const removed = await invoke(IPC.compRemove, 'dev.display') as { ok: boolean };
  assert.equal(removed.ok, false);
  assert.ok(fs.existsSync(path.join(extra, 'component.json')));
  assert.ok(!r.settings().order.includes('dev.display'));
});

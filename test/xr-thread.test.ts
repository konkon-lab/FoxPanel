import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  CRASH_MAX, CRASH_WINDOW_MS, readFromRuntime, RESTART_MS, STOP_MS, XrThread,
  type XrHost, type XrLink, type XrPort, type XrWorker,
} from '../src/main/xr-thread.ts';
import type { ToProcess } from '../src/shared/host-protocol.ts';
import { readWants, type ToRuntime, type XrWanted, type XrWants } from '../src/shared/xr-thread.ts';

const WANTS: XrWants = { spaces: ['standing'], frames: true, eyes: false };

// 假的工作线程：退出由测试调 exit 触发，terminate 记次数
class FakeWorker extends EventEmitter implements XrWorker {
  terminated = 0;
  terminate(): Promise<number> {
    this.terminated++;
    return Promise.resolve(1);
  }
  exit(code: number): void {
    this.emit('exit', code);
  }
}

// 假的端口：记下发给线程的消息，线程的回话由测试调 reply 送来
class FakePort extends EventEmitter implements XrPort {
  readonly sent: ToRuntime[] = [];
  closed = false;
  postMessage(m: ToRuntime): void { this.sent.push(m); }
  close(): void { this.closed = true; }
  reply(m: unknown): void { this.emit('message', m); }
  // 取走已经发出的消息的类型
  take(): string[] {
    return this.sent.splice(0).map(m => m.t);
  }
}

// 假的组件进程
class FakeHost implements XrHost {
  pid: number | undefined;
  readonly ids: Set<string>;
  readonly sent: ToProcess[] = [];
  constructor(pid: number | undefined, ids: string[]) {
    this.pid = pid;
    this.ids = new Set(ids);
  }
  post(m: ToProcess): void { this.sent.push(m); }
  runs(id: string): boolean { return this.ids.has(id); }
}

interface Timer {
  fn: () => void;
  ms: number;
  cancelled: boolean;
}

interface Rig {
  xr: XrThread;
  links: { worker: FakeWorker; port: FakePort }[];   // 起过的线程，按先后
  timers: Timer[];
  logs: string[];                                     // 「级别 来源: 内容」
  wanted: XrWanted[][];
  released: string[];                                 // 「页面 id 序号」
  state: { lost: number; changed: number; now: number; spawnError: string; created: string | null };
  last(): { worker: FakeWorker; port: FakePort };     // 最近起的线程
  fire(ms: number): void;                             // 执行没取消的、时长为 ms 的计时
}

function rig(): Rig {
  const links: Rig['links'] = [];
  const timers: Timer[] = [];
  const logs: string[] = [];
  const wanted: XrWanted[][] = [];
  const released: string[] = [];
  const state: Rig['state'] = { lost: 0, changed: 0, now: 1_000_000, spawnError: '', created: '133000000000000000' };
  const xr = new XrThread({
    spawn: (): XrLink => {
      if (state.spawnError) throw new Error(state.spawnError);
      const link = { worker: new FakeWorker(), port: new FakePort() };
      links.push(link);
      return link;
    },
    start: () => ({ appKey: 'app.key', dataDir: 'D:/data', exe: 'D:/app/a.exe', args: '', dll: 'D:/app/openvr_api.dll', sim: null }),
    created: () => state.created,
    wanted: pages => void wanted.push(pages),
    release: (id, seq) => void released.push(`${id} ${seq}`),
    lost: () => { state.lost++; },
    changed: () => { state.changed++; },
    setTimer: (fn, ms) => {
      const timer: Timer = { fn, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    },
    now: () => state.now,
    log: (text, level = 'info', source = '') => void logs.push(`${level} ${source}: ${text}`),
  });
  const last: Rig['last'] = () => {
    const link = links.at(-1);
    assert.ok(link, '没有起线程');
    return link;
  };
  const fire: Rig['fire'] = ms => {
    for (const t of timers.splice(0)) if (!t.cancelled && t.ms === ms) t.fn();
  };
  return { xr, links, timers, logs, wanted, released, state, last, fire };
}

test('取用选项的收窄：空间去重并按固定次序；缺少一项、不认识的空间、不是布尔的开关不合格，不补默认值', () => {
  assert.deepEqual(readWants({ spaces: ['raw', 'standing', 'raw'], frames: false, eyes: true, other: 1 }), { spaces: ['standing', 'raw'], frames: false, eyes: true });
  assert.deepEqual(readWants({ ...WANTS, spaces: [] }), { ...WANTS, spaces: [] });
  for (const key of ['spaces', 'frames', 'eyes'] as const) assert.equal(readWants({ ...WANTS, [key]: undefined }), null, key);
  assert.equal(readWants({ ...WANTS, spaces: ['raw', 'world'] }), null);
  assert.equal(readWants({ ...WANTS, spaces: 'raw' }), null);
  assert.equal(readWants({ ...WANTS, eyes: 1 }), null);
  assert.equal(readWants(null), null);
});

test('线程消息的收窄：各种消息逐字段检查，wanted 里格式不对的项跳过', () => {
  assert.deepEqual(readFromRuntime({ t: 'linked', component: 'a.x', lease: 2, pid: 41, mapping: '12', event: '16', size: 4096 }),
    { t: 'linked', component: 'a.x', lease: 2, pid: 41, mapping: '12', event: '16', size: 4096 });
  assert.equal(readFromRuntime({ t: 'linked', component: 'a.x', lease: 2, pid: 41, mapping: 12, event: '16', size: 4096 }), null);
  assert.equal(readFromRuntime({ t: 'linked', component: 'a.x', pid: 41, mapping: '12', event: '16', size: 4096 }), null);
  assert.equal(readFromRuntime({ t: 'linked', component: 'a.x', lease: 2, mapping: '12', event: '16', size: 4096 }), null);
  assert.deepEqual(readFromRuntime({ t: 'failed', component: 'a.x', lease: 2, pid: 41, reason: 'x' }), { t: 'failed', component: 'a.x', lease: 2, pid: 41, reason: 'x' });
  assert.deepEqual(readFromRuntime({ t: 'released', component: 'a.x', lease: 1, pid: 41 }), { t: 'released', component: 'a.x', lease: 1, pid: 41 });
  assert.equal(readFromRuntime({ t: 'released', component: 'a.x', pid: 41 }), null);
  assert.deepEqual(readFromRuntime({ t: 'wanted', pages: [{ component: 'a.x', id: 'a.clock' }, { id: 3 }] }), { t: 'wanted', pages: [{ component: 'a.x', id: 'a.clock' }] });
  assert.deepEqual(readFromRuntime({ t: 'release', id: 'a.clock', seq: 3 }), { t: 'release', id: 'a.clock', seq: 3 });
  assert.equal(readFromRuntime({ t: 'release', id: 'a.clock', seq: -1 }), null);
  assert.deepEqual(readFromRuntime({ t: 'log', component: '', text: 'x', level: 'warn' }), { t: 'log', component: '', text: 'x', level: 'warn' });
  assert.equal(readFromRuntime({ t: 'log', component: '', text: 'x', level: 'debug' }), null);
  assert.equal(readFromRuntime({ t: 'log', text: 'x', level: 'warn' }), null);
  assert.equal(readFromRuntime({ t: 'nope' }), null);
});

test('第一个组件取用时起线程：先发 start(带动作声明的名单)，再发 acquire(带进程的 pid 和创建时间)；之后的取用不再起线程', () => {
  const r = rig();
  r.xr.fragments([{ component: 'a.x', dir: 'D:/c/a.x' }]);
  assert.equal(r.links.length, 0);
  const host = new FakeHost(41, ['a.x', 'a.y']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: { ...WANTS, spaces: ['raw'] } }, host);
  const { port } = r.last();
  assert.deepEqual(port.sent, [
    { t: 'start', start: { appKey: 'app.key', dataDir: 'D:/data', exe: 'D:/app/a.exe', args: '', dll: 'D:/app/openvr_api.dll', sim: null, fragments: [{ component: 'a.x', dir: 'D:/c/a.x' }] } },
    { t: 'acquire', component: 'a.x', lease: 1, pid: 41, created: '133000000000000000', options: { ...WANTS, spaces: ['raw'] } },
  ]);
  port.sent.splice(0);
  r.xr.message({ t: 'xrAcquire', component: 'a.y', lease: 2, options: WANTS }, host);
  assert.equal(r.links.length, 1);
  assert.deepEqual(port.take(), ['acquire']);
  // 名单没变不发，变了发整份
  r.xr.fragments([{ component: 'a.x', dir: 'D:/c/a.x' }]);
  r.xr.fragments([]);
  assert.deepEqual(port.sent, [{ t: 'fragments', fragments: [] }]);
});

test('取用的核对：组件不在发消息的进程里时不理，选项不合格或缺项、进程打不开时回 xrFailed', () => {
  const r = rig();
  const host = new FakeHost(41, ['a.x']);
  r.xr.message({ t: 'xrAcquire', component: 'a.other', lease: 1, options: WANTS }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: -1, options: WANTS }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 2, options: { ...WANTS, spaces: ['nowhere'] } }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 3, options: { spaces: ['raw'] } }, host);
  r.state.created = null;
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 4, options: WANTS }, host);
  assert.equal(r.links.length, 0);
  assert.deepEqual(host.sent, [
    { t: 'xrFailed', component: 'a.x', lease: 2, reason: 'bad options' },
    { t: 'xrFailed', component: 'a.x', lease: 3, reason: 'bad options' },
    { t: 'xrFailed', component: 'a.x', lease: 4, reason: 'cannot open the process' },
  ]);
});

test('放掉和进程退出：只有取用它的进程、当前的取用能放掉，组件已移出进程的组件列表时仍可放掉；进程退出时发 left，它的取用不再重新取用', () => {
  const r = rig();
  const a = new FakeHost(41, ['a.x', 'a.y']);
  const b = new FakeHost(42, ['a.z']);
  const other = new FakeHost(43, ['a.z']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, a);
  r.xr.message({ t: 'xrAcquire', component: 'a.y', lease: 2, options: WANTS }, a);
  r.xr.message({ t: 'xrAcquire', component: 'a.z', lease: 1, options: WANTS }, b);
  const { worker, port } = r.last();
  port.sent.splice(0);
  r.xr.message({ t: 'xrRelease', component: 'a.z', lease: 1 }, other);
  r.xr.message({ t: 'xrRelease', component: 'a.z', lease: 7 }, b);
  assert.deepEqual(port.sent, []);
  // 组件卸载中、进程在停止：组件已不在进程的组件列表里，它的放掉仍转给运行时；这时的取用不理
  b.ids.delete('a.z');
  r.xr.message({ t: 'xrRelease', component: 'a.z', lease: 1 }, b);
  r.xr.message({ t: 'xrAcquire', component: 'a.z', lease: 2, options: WANTS }, b);
  // 别的进程发来的放掉不改变迟到的段交给谁：仍交给取用它的进程
  r.xr.message({ t: 'xrRelease', component: 'a.z', lease: 1 }, other);
  port.reply({ t: 'linked', component: 'a.z', lease: 1, pid: 42, mapping: '12', event: '16', size: 4096 });
  assert.deepEqual([b.sent.map(m => m.t), other.sent], [['xrLink'], []]);
  r.xr.hostExited(a);
  r.xr.hostExited(a);
  r.xr.hostExited(b);
  assert.deepEqual(port.sent, [{ t: 'release', component: 'a.z', lease: 1, pid: 42 }, { t: 'left', pid: 41 }]);
  // 重起后没有要重新取用的组件，计时到了也不起线程
  worker.exit(1);
  r.fire(RESTART_MS);
  assert.equal(r.links.length, 1);
});

test('线程的回话：段复制好了转给取用它的进程，失败的取用不再算；要的页面、回执、日志交给对应的部分', () => {
  const r = rig();
  const host = new FakeHost(41, ['a.x', 'a.y']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.y', lease: 2, options: WANTS }, host);
  const { port } = r.last();
  port.reply({ t: 'linked', component: 'a.x', lease: 1, pid: 41, mapping: '12', event: '16', size: 4096 });
  port.reply({ t: 'linked', component: 'a.none', lease: 1, pid: 41, mapping: '12', event: '16', size: 4096 });
  port.reply({ t: 'failed', component: 'a.y', lease: 9, pid: 41, reason: 'old' });
  port.reply({ t: 'failed', component: 'a.y', lease: 2, pid: 41, reason: 'no memory' });
  port.reply({ t: 'failed', component: 'a.y', lease: 2, pid: 41, reason: 'again' });
  assert.deepEqual(host.sent, [
    { t: 'xrLink', component: 'a.x', lease: 1, mapping: '12', event: '16', size: 4096 },
    { t: 'xrFailed', component: 'a.y', lease: 2, reason: 'no memory' },
  ]);
  port.reply({ t: 'wanted', pages: [{ component: 'a.x', id: 'a.clock' }] });
  port.reply({ t: 'release', id: 'a.clock', seq: 7 });
  port.reply({ t: 'log', component: '', text: 'connected', level: 'info' });
  port.reply({ t: 'log', component: 'a.x', text: 'bad layer', level: 'warn' });
  port.reply({ t: 'what' });
  assert.deepEqual(r.wanted, [[{ component: 'a.x', id: 'a.clock' }]]);
  assert.deepEqual(r.released, ['a.clock 7']);
  assert.deepEqual(r.logs, ['info : vr: connected', 'warn a.x: vr: bad layer', 'warn : vr: bad message from the runtime thread']);
});

test('取用编号：再取用时先放掉原来的；已放掉的取用的段照样交回那个进程(由组件关掉句柄)', () => {
  const r = rig();
  const host = new FakeHost(41, ['a.x']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, host);
  const { port } = r.last();
  port.sent.splice(0);
  r.xr.message({ t: 'xrRelease', component: 'a.x', lease: 1 }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 2, options: WANTS }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 3, options: WANTS }, host);
  assert.deepEqual(port.sent.map(m => (m.t === 'acquire' || m.t === 'release' ? `${m.t} ${m.lease}` : m.t)), ['release 1', 'acquire 2', 'release 2', 'acquire 3']);
  port.reply({ t: 'linked', component: 'a.x', lease: 1, pid: 41, mapping: '12', event: '16', size: 4096 });
  port.reply({ t: 'failed', component: 'a.x', lease: 2, pid: 41, reason: 'late' });
  port.reply({ t: 'linked', component: 'a.x', lease: 3, pid: 41, mapping: '13', event: '17', size: 4096 });
  assert.deepEqual(host.sent.map(m => (m.t === 'xrLink' ? `link ${m.lease}` : m.t)), ['link 1', 'link 3']);
  // 放掉处理完的回话转给这个组件所在的进程
  port.reply({ t: 'released', component: 'a.x', lease: 1, pid: 41 });
  assert.deepEqual(host.sent.at(-1), { t: 'xrReleased', component: 'a.x', lease: 1 });
  host.sent.pop();
  // 进程退出之后，迟到的段不交
  r.xr.hostExited(host);
  port.reply({ t: 'linked', component: 'a.x', lease: 3, pid: 41, mapping: '14', event: '18', size: 4096 });
  assert.equal(host.sent.length, 2);
});

test('组件换了进程、前后两次取用的编号相同：运行时迟到的回话按进程区分，段只交给它复制进的进程，前一次的失败不结束新的取用', () => {
  const linked = (pid: number): unknown => ({ t: 'linked', component: 'a.x', lease: 1, pid, mapping: String(pid), event: '16', size: 4096 });
  const kinds = (host: FakeHost): string[] => host.sent.splice(0).map(m => (m.t === 'xrLink' ? `link ${m.mapping}` : m.t));
  const setup = (): { r: Rig; before: FakeHost; after: FakeHost } => {
    const r = rig();
    const before = new FakeHost(41, ['a.x']);
    r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, before);
    return { r, before, after: new FakeHost(42, ['a.x']) };
  };
  // 前一个进程卸载期间，后一个进程取用并随即释放：两次取用均在等待释放的回话
  const both = setup();
  both.r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, both.after);
  both.r.xr.message({ t: 'xrRelease', component: 'a.x', lease: 1 }, both.after);
  const { port } = both.r.last();
  assert.deepEqual(port.sent.flatMap(m => (m.t === 'acquire' || m.t === 'release' ? [`${m.t} ${m.pid}`] : [])), ['acquire 41', 'release 41', 'acquire 42', 'release 42']);
  for (const pid of [41, 42]) {
    port.reply(linked(pid));
    port.reply({ t: 'released', component: 'a.x', lease: 1, pid });
  }
  assert.deepEqual([kinds(both.before), kinds(both.after)], [['link 41', 'xrReleased'], ['link 42', 'xrReleased']]);
  // 前一个进程退出后，后一个进程取用
  const restarted = setup();
  restarted.r.xr.hostExited(restarted.before);
  restarted.r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, restarted.after);
  const link = restarted.r.last();
  link.port.reply(linked(41));
  link.port.reply({ t: 'failed', component: 'a.x', lease: 1, pid: 41, reason: 'cannot open process 41' });
  link.port.reply(linked(42));
  assert.deepEqual([kinds(restarted.before), kinds(restarted.after)], [[], ['link 42']]);
});

test('线程意外退出：立刻释放没回执的帧、告诉取用着的组件(xrDown)，隔 5 秒重起并为它们重新取用；旧线程的回话不算', () => {
  const r = rig();
  const host = new FakeHost(41, ['a.x']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 4, options: { ...WANTS, eyes: true } }, host);
  const first = r.last();
  first.worker.exit(1);
  assert.deepEqual([r.state.lost, first.port.closed], [1, true]);
  assert.deepEqual(host.sent, [{ t: 'xrDown', component: 'a.x', lease: 4 }]);
  assert.ok(r.logs.includes('error : vr: runtime thread exited (1)'));
  // 期间的消息不发给谁
  r.xr.send({ t: 'gone', id: 'a.clock' });
  r.fire(RESTART_MS);
  const second = r.last();
  assert.notEqual(second, first);
  assert.deepEqual(second.port.sent.map(m => m.t), ['start', 'acquire']);
  assert.deepEqual(second.port.sent[1], { t: 'acquire', component: 'a.x', lease: 4, pid: 41, created: '133000000000000000', options: { ...WANTS, eyes: true } });
  first.port.reply({ t: 'linked', component: 'a.x', lease: 4, pid: 41, mapping: '1', event: '2', size: 1 });
  first.worker.exit(1);
  assert.deepEqual([host.sent.length, r.state.lost], [1, 1]);
});

test('放掉的回话：运行时回 released 时转给发放掉的进程，各回一次；线程在回话之前退出时由主线程回；进程退出了的不回；线程没在跑时再取用，原来的取用直接回', () => {
  const r = rig();
  const host = new FakeHost(41, ['a.x', 'a.y']);
  const gone = new FakeHost(42, ['a.z']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.y', lease: 2, options: WANTS }, host);
  r.xr.message({ t: 'xrAcquire', component: 'a.z', lease: 3, options: WANTS }, gone);
  const { port, worker } = r.last();
  r.xr.message({ t: 'xrRelease', component: 'a.x', lease: 1 }, host);
  port.reply({ t: 'released', component: 'a.x', lease: 1, pid: 41 });
  port.reply({ t: 'released', component: 'a.x', lease: 1, pid: 41 });
  port.reply({ t: 'released', component: 'a.x', lease: 8, pid: 41 });
  assert.deepEqual(host.sent, [{ t: 'xrReleased', component: 'a.x', lease: 1 }]);
  // a.y 再取用：原来的取用等回话；a.z 放掉后进程退出
  r.xr.message({ t: 'xrAcquire', component: 'a.y', lease: 5, options: WANTS }, host);
  r.xr.message({ t: 'xrRelease', component: 'a.z', lease: 3 }, gone);
  r.xr.hostExited(gone);
  host.sent.splice(0);
  worker.exit(1);
  assert.deepEqual(host.sent, [{ t: 'xrReleased', component: 'a.y', lease: 2 }, { t: 'xrDown', component: 'a.y', lease: 5 }]);
  assert.deepEqual(gone.sent, []);
  // 线程没在跑(等着重起)时再取用：原来的取用没有运行时在写，直接回
  host.sent.splice(0);
  r.xr.message({ t: 'xrAcquire', component: 'a.y', lease: 6, options: WANTS }, host);
  assert.deepEqual(host.sent, [{ t: 'xrReleased', component: 'a.y', lease: 5 }]);
});

test('一分钟里退出 3 次就停下：取用照旧记着(每次退出各发一次 xrDown)，停下期间的取用也记下、不起线程；手动重启时为它们重新取用', () => {
  const r = rig();
  const host = new FakeHost(41, ['a.x', 'a.y']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, host);
  for (let i = 0; i < CRASH_MAX; i++) {
    r.last().worker.exit(1);
    r.state.now += 1000;
    if (i < CRASH_MAX - 1) r.fire(RESTART_MS);
  }
  assert.equal(r.links.length, CRASH_MAX);
  assert.deepEqual([r.xr.halted, r.state.changed], [true, 1]);
  assert.equal(r.logs.at(-1), 'error : vr: runtime thread exited 3 times in 60 s, not restarting');
  assert.deepEqual(host.sent, Array.from({ length: CRASH_MAX }, () => ({ t: 'xrDown', component: 'a.x', lease: 1 })));
  r.fire(RESTART_MS);
  r.xr.message({ t: 'xrAcquire', component: 'a.y', lease: 2, options: WANTS }, host);
  assert.equal(r.links.length, CRASH_MAX);
  assert.equal(host.sent.length, CRASH_MAX, '停下期间的取用不回 xrFailed');
  r.xr.restart();
  assert.deepEqual([r.xr.halted, r.state.changed, r.links.length], [false, 2, CRASH_MAX + 1]);
  assert.deepEqual(r.last().port.sent.map(m => (m.t === 'acquire' ? `${m.component} ${m.lease}` : m.t)), ['start', 'a.x 1', 'a.y 2']);
  // 运行时交回的段照常转给组件
  r.last().port.reply({ t: 'linked', component: 'a.x', lease: 1, pid: 41, mapping: '12', event: '16', size: 4096 });
  assert.deepEqual(host.sent.at(-1), { t: 'xrLink', component: 'a.x', lease: 1, mapping: '12', event: '16', size: 4096 });
  // 停下期间组件全放掉了：重启时不起线程，等下一次取用
  const q = rig();
  q.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, host);
  for (let i = 0; i < CRASH_MAX; i++) {
    q.last().worker.exit(1);
    q.state.now += 1000;
    if (i < CRASH_MAX - 1) q.fire(RESTART_MS);
  }
  q.xr.message({ t: 'xrRelease', component: 'a.x', lease: 1 }, host);
  assert.deepEqual(host.sent.at(-1), { t: 'xrReleased', component: 'a.x', lease: 1 }, '线程没在跑时放掉，直接回话');
  q.xr.restart();
  assert.equal(q.links.length, CRASH_MAX);
  q.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 2, options: WANTS }, host);
  assert.equal(q.links.length, CRASH_MAX + 1);
});

test('间隔超过一分钟的退出不累计；起不了线程时按退出算', () => {
  const r = rig();
  const host = new FakeHost(41, ['a.x']);
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, host);
  for (let i = 0; i < CRASH_MAX + 1; i++) {
    r.last().worker.exit(1);
    r.state.now += CRASH_WINDOW_MS / 2;
    r.fire(RESTART_MS);
  }
  assert.equal(r.xr.halted, false);
  r.state.spawnError = 'no file';
  r.state.now += CRASH_WINDOW_MS;
  r.last().worker.exit(1);
  r.fire(RESTART_MS);
  assert.ok(r.logs.includes('error : vr: cannot start the runtime thread: no file'));
  assert.equal(r.timers.filter(t => !t.cancelled && t.ms === RESTART_MS).length, 1);
});

test('退出程序：发 stop 等线程退出，不再重起；超过时限就终止线程', async () => {
  const r = rig();
  r.xr.message({ t: 'xrAcquire', component: 'a.x', lease: 1, options: WANTS }, new FakeHost(41, ['a.x']));
  const { worker, port } = r.last();
  const stopped = r.xr.stop();
  assert.deepEqual(port.sent.at(-1), { t: 'stop' });
  r.fire(STOP_MS);
  assert.equal(worker.terminated, 1);
  worker.exit(1);
  await stopped;
  r.fire(RESTART_MS);
  assert.equal(r.links.length, 1);
  assert.ok(!r.logs.some(l => l.includes('exited (1)')));
  await r.xr.stop();
});

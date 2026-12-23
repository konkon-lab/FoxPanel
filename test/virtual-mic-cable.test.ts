// VB-CABLE 的后端(src/main/virtual-mic/cable.ts)和把软件线送进流的渲染(render.ts)：线在系统里的情况怎么归类，
// 流什么时候开始、补多少、线空了多久停下，流出错之后怎么经 scan 让核心断开再接上；没有驱动可用时的后端(none.ts)。端点和流都用假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import type { RenderStream } from '../src/main/virtual-mic/audio-client.ts';
import { CABLE_NAME, cableBackend, cableMic, cablePresent, isCable, isCablePlayback } from '../src/main/virtual-mic/cable.ts';
import type { AudioEndpoint, Flow } from '../src/main/virtual-mic/endpoints.ts';
import { Feed, GUARD_SAMPLES, PREROLL_SAMPLES } from '../src/main/virtual-mic/feed.ts';
import { noBackend } from '../src/main/virtual-mic/none.ts';
import { AHEAD_SAMPLES, IDLE_MS, LineRender } from '../src/main/virtual-mic/render.ts';
import { SoftLine } from '../src/main/virtual-mic/soft-line.ts';

const CABLE = 'VB-Audio Virtual Cable';

// 一个端点：flow 方向，设备接口的名字 itf，外形 form
const endpoint = (flow: Flow, itf: string | null, form: number, state: AudioEndpoint['state'] = 'active', name = 'x'): AudioEndpoint => ({
  flow, state, interfaceName: itf, name, description: name, formFactor: form,
  db: state === 'active' ? 0 : null, mute: state === 'active' ? false : null,
});
const input = (state: AudioEndpoint['state'] = 'active'): AudioEndpoint => endpoint('render', CABLE, 1, state, 'CABLE Input (VB-Audio Virtual Cable)');
const wide = endpoint('render', CABLE, 2, 'active', 'CABLE In 16ch (VB-Audio Virtual Cable)');
const output = (state: AudioEndpoint['state'] = 'active'): AudioEndpoint => endpoint('capture', CABLE, 2, state, 'CABLE Output (VB-Audio Virtual Cable)');

// 假的流：记下写进去的采样和调用；drain(n) 当作系统取走了 n 个
class FakeStream implements RenderStream {
  readonly frames = 9600;
  readonly written: number[] = [];
  readonly calls: string[] = [];
  queued = 0;
  fail: Error | null = null;
  padding(): number {
    if (this.fail) throw this.fail;
    return this.queued;
  }
  write(samples: Int16Array): void {
    if (this.fail) throw this.fail;
    assert.ok(samples.length <= this.frames - this.queued, '写的不超过空位');
    this.written.push(...samples);
    this.queued += samples.length;
  }
  start(): void { this.calls.push('start'); }
  stop(): void { this.calls.push('stop'); }
  reset(): void {
    this.calls.push('reset');
    this.queued = 0;
  }
  close(): void { this.calls.push('close'); }
  drain(n: number): void { this.queued = Math.max(0, this.queued - n); }
}

// 往线里写一段声音(n 个值为 v 的采样)
function say(feed: Feed, clip: number, n: number, v: number): void {
  feed.begin('a', clip, 0);
  feed.audio('a', clip, new Int16Array(n).fill(v), 0);
  feed.end('a', clip);
  feed.pump(0);
}

test('认端点：按设备接口的名字认(去掉 Windows 加的序号)；写声音用外形是扬声器的那个播放端点', () => {
  assert.equal(isCable(input()), true);
  assert.equal(isCable(endpoint('render', '2- VB-Audio Virtual Cable', 1)), true);
  assert.equal(isCable(endpoint('render', 'VB-Audio Voicemeeter VAIO', 1)), false);
  assert.equal(isCable(endpoint('render', null, 1)), false);
  assert.equal(isCablePlayback(input()), true);
  assert.equal(isCablePlayback(wide), false);
  assert.equal(isCablePlayback(output()), false);
});

test('线在系统里的情况：两个端点都在用是 running，名字和录音端点的情况取自录音端点', () => {
  assert.deepEqual(cableMic([wide, input()], [output()]), {
    index: 0, name: 'CABLE Output (VB-Audio Virtual Cable)', device: { kind: 'running' }, driver: '',
    endpoint: { state: 'active', db: 0, mute: false },
  });
});

test('线在系统里的情况：没有这条线的端点、或只有不在系统里的端点时为 null；别的驱动的端点不算', () => {
  assert.equal(cableMic([], []), null);
  assert.equal(cableMic([endpoint('render', 'VB-Audio Voicemeeter VAIO', 1)], [endpoint('capture', 'VB-Audio Voicemeeter VAIO', 2)]), null);
  assert.equal(cableMic([input('notpresent')], [output('notpresent')]), null);
});

test('线在系统里的情况：录音端点不在用时是 disabled，没有录音端点时名字是默认的；录音端点在用而播放端点不在用时是 playbackoff，带播放端点的名称', () => {
  const DISABLED = { kind: 'disabled' };
  const PLAYBACK_OFF = { kind: 'playbackoff', playback: 'CABLE Input' };
  for (const off of ['disabled', 'unplugged', 'notpresent'] as const) {
    assert.deepEqual(cableMic([input()], [output(off)])?.device, DISABLED, off);
    assert.deepEqual(cableMic([input(off)], [output()])?.device, PLAYBACK_OFF, off);
  }
  assert.deepEqual(cableMic([input('disabled')], [output('disabled')])?.device, DISABLED, '两侧均不在用');
  assert.deepEqual(cableMic([wide], [output()])?.device, PLAYBACK_OFF, '只有 16 声道的播放端点');
  const lone = cableMic([input()], []);
  assert.deepEqual([lone?.device, lone?.name, lone?.endpoint], [DISABLED, CABLE_NAME, null]);
  assert.deepEqual(cableMic([input('notpresent'), input()], [output('notpresent'), output()])?.device, { kind: 'running' }, '同一方向有几个时取能用的');
});

test('渲染：线里有采样才开始，先垫 AHEAD_SAMPLES 个静音再 start，这时不从线里取；之后设备取走多少就从线里取多少，线里不够的是静音', () => {
  const line = new SoftLine();
  const feed = new Feed();
  feed.attach(line, 1);
  const stream = new FakeStream();
  const render = new LineRender(line, stream);
  render.tick(0);
  assert.deepEqual([stream.calls, stream.written.length, render.active], [[], 0, false]);
  say(feed, 1, 4800, 1000);
  const queuedInLine = line.pending;
  render.tick(20);
  assert.deepEqual([stream.calls, stream.queued, render.active], [['start'], AHEAD_SAMPLES, true]);
  assert.ok(stream.written.every(v => v === 0));
  assert.equal(line.pending, queuedInLine, '垫的静音不是从线里取的');
  render.tick(30);
  assert.equal(line.pending, queuedInLine, '设备没取走时不从线里取');
  stream.drain(960);
  render.tick(40);
  assert.deepEqual([stream.queued, line.pending], [AHEAD_SAMPLES, queuedInLine - 960]);
  for (let t = 60; t < 400; t += 20) {
    stream.drain(960);
    feed.pump(0);
    render.tick(t);
  }
  const start = stream.written.findIndex(v => v !== 0);
  const last = stream.written.findLastIndex(v => v !== 0);
  assert.equal(start, AHEAD_SAMPLES + GUARD_SAMPLES + PREROLL_SAMPLES);
  assert.equal(last + 1 - start, 4800, '写进线里的一个不少、先后不变');
  assert.equal(stream.queued, AHEAD_SAMPLES, '线空了之后补的是静音');
});

test('渲染：线空了 IDLE_MS 之后停下并清空流；之后又有采样时重新开始', () => {
  const line = new SoftLine();
  const feed = new Feed();
  feed.attach(line, 1);
  const stream = new FakeStream();
  const render = new LineRender(line, stream);
  say(feed, 1, 480, 500);
  render.tick(0);
  let emptyAt = -1;   // 线头一次在 tick 时是空的那个时刻
  for (let t = 20; t <= 300; t += 20) {
    stream.drain(960);
    feed.pump(0);
    if (emptyAt < 0 && line.pending === 0) emptyAt = t;
    render.tick(t);
  }
  assert.ok(emptyAt > 0);
  render.tick(emptyAt + IDLE_MS - 1);
  assert.equal(render.active, true);
  render.tick(emptyAt + IDLE_MS + 20);
  assert.deepEqual([render.active, stream.calls, stream.queued], [false, ['start', 'stop', 'reset'], 0]);
  say(feed, 2, 480, 500);
  render.tick(emptyAt + IDLE_MS + 40);
  assert.deepEqual([render.active, stream.calls.at(-1)], [true, 'start']);
});

// 一个后端：系统里的端点、能不能开流由测试定
function rig(setup: { render?: AudioEndpoint[]; capture?: AudioEndpoint[] } = {}) {
  const world = { render: setup.render ?? [wide, input()], capture: setup.capture ?? [output()], streams: [] as FakeStream[], noStream: false, gains: 0 };
  const backend = cableBackend({
    included: true,
    list: flow => (flow === 'render' ? world.render : world.capture),
    openStream: () => {
      if (world.noStream) return null;
      const stream = new FakeStream();
      world.streams.push(stream);
      return stream;
    },
    resetGain: () => {
      world.gains++;
      return true;
    },
    install: () => Promise.resolve({ kind: 'cancelled' }),
    uninstall: () => Promise.resolve({ kind: 'done', reboot: false }),
  });
  return { backend, world };
}

test('后端：只有编号 0 这一支，读不到有没有程序在录；系统里没有这条线时 scan 是空的', () => {
  const { backend, world } = rig();
  assert.deepEqual([backend.readsCapture, backend.name(0)], [false, CABLE_NAME]);
  assert.deepEqual(backend.scan().map(m => [m.index, m.device]), [[0, { kind: 'running' }]]);
  world.render = [];
  world.capture = [];
  assert.deepEqual(backend.scan(), []);
  assert.equal(backend.open(1), null);
  assert.equal(backend.resetGain(1), false);
  assert.equal(backend.resetGain(0), true);
  assert.equal(world.gains, 1);
});

test('后端：给出驱动的名称、出品方、网站、分发方式和是否附带安装包；网站是 https 的主页', () => {
  const { driver } = rig().backend;
  assert.deepEqual(driver, { name: 'VB-CABLE', vendor: 'VB-Audio', site: 'https://vb-cable.com', terms: 'donationware', included: true });
  const site = new URL(driver.site);
  assert.deepEqual([site.protocol, site.pathname], ['https:', '/']);
});

test('后端：open 给出一条头部合布局、capturing 为 1 的线；service 把续写进去的采样送进流；close 放掉流', () => {
  const { backend, world } = rig();
  const line = backend.open(0);
  assert.ok(line);
  const feed = new Feed();
  feed.attach(line, 1);
  say(feed, 1, 4800, 1000);
  backend.service(0);
  const stream = world.streams[0];
  assert.deepEqual([stream?.calls, stream?.queued], [['start'], AHEAD_SAMPLES]);
  backend.close(0);
  assert.deepEqual(stream?.calls, ['start', 'stop', 'close']);
  backend.service(20);
  assert.equal(stream?.queued, AHEAD_SAMPLES, '断开之后不再送');
});

test('后端：install、uninstall 交给依赖；reinstall 不提供，按失败回', async () => {
  const { backend } = rig();
  assert.deepEqual(await backend.install('install'), { kind: 'cancelled' });
  assert.deepEqual(await backend.uninstall(), { kind: 'done', reboot: false });
  assert.deepEqual(await backend.install('reinstall'), { kind: 'failed', step: 'unsupported', error: 'reinstalling this driver is not supported', code: 0 });
});

test('没有驱动可用时的后端：没有驱动信息和麦克风，安装、重新安装、卸载都按不提供该操作失败', async () => {
  const backend = noBackend();
  assert.deepEqual([backend.driver, backend.scan(), backend.open(0), backend.resetGain(0)], [null, [], null, false]);
  const unsupported = { kind: 'failed', step: 'unsupported', error: 'no driver is available', code: 0 };
  assert.deepEqual(await Promise.all([backend.install('install'), backend.install('reinstall'), backend.uninstall()]), [unsupported, unsupported, unsupported]);
});

test('系统里有没有这条线：有它的端点、并且不全是不在系统里的才算', () => {
  assert.equal(cablePresent(flow => (flow === 'render' ? [input()] : [output()])), true);
  assert.equal(cablePresent(flow => (flow === 'capture' ? [output('disabled')] : [])), true);
  assert.equal(cablePresent(flow => (flow === 'render' ? [input('notpresent')] : [output('notpresent')])), false);
  assert.equal(cablePresent(() => [endpoint('render', 'VB-Audio Voicemeeter VAIO', 1)]), false);
});

test('后端：流出错之后线从系统里没了，再回来时照常报，不多报一次 reconnecting', () => {
  const { backend, world } = rig();
  const line = backend.open(0);
  assert.ok(line);
  const feed = new Feed();
  feed.attach(line, 1);
  say(feed, 1, 480, 1000);
  backend.service(0);
  const stream = world.streams[0];
  assert.ok(stream);
  stream.fail = new Error('IAudioClient.GetCurrentPadding 失败 0x88890004');
  assert.throws(() => backend.service(20));
  world.render = [];
  world.capture = [];
  assert.deepEqual(backend.scan(), []);
  world.render = [input()];
  world.capture = [output()];
  assert.deepEqual(backend.scan().map(m => m.device.kind), ['running']);
});

test('后端：没有在用的播放端点时 open 为 null', () => {
  const { backend, world } = rig();
  world.noStream = true;
  assert.equal(backend.open(0), null);
});

test('后端：流出错时 service 抛出一次，之后不再碰流；下一次 scan 报 reconnecting，再下一次照常报', () => {
  const { backend, world } = rig();
  const line = backend.open(0);
  assert.ok(line);
  const feed = new Feed();
  feed.attach(line, 1);
  say(feed, 1, 4800, 1000);
  backend.service(0);
  const stream = world.streams[0];
  assert.ok(stream);
  stream.fail = new Error('IAudioClient.GetCurrentPadding 失败 0x88890004');
  assert.throws(() => backend.service(20), /cannot write to the playback endpoint.*0x88890004/);
  backend.service(40);
  assert.deepEqual(backend.scan().map(m => m.device.kind), ['reconnecting']);
  backend.close(0);
  assert.equal(stream.calls.at(-1), 'close');
  assert.deepEqual(backend.scan().map(m => m.device.kind), ['running']);
  assert.ok(backend.open(0));
  assert.equal(world.streams.length, 2);
});

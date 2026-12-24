// 冒烟脚本(scripts/smoke.ts)里不用启动程序的部分：命令行参数、调试协议的请求和事件、
// 页面返回值和报错的收窄、页面列表、运行日志的分拣、步骤的打印和退出码、离屏方式的模拟脚本和它的记录、读回的画面、检查用的面板组件、
// 窗口方式中显示方的设置，以及收起按钮、总开关等步骤的预期结果。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import type { PanelInfo } from '@konkon-lab/foxpanel-sdk';
import { applyCommand, type LayoutCommand } from '../components/_shared/panels/calls.ts';
import { emptyLayout, sharedSettings, shownSet, withCatalog } from '../components/_shared/panels/layout.ts';
import { anchorDefault, anchorPose, arrange, glanceShown, ray, rayQuad } from '../components/steamvr/src/geometry.ts';
import { axis, mul, position, type Mat34 } from '../components/_shared/mat.ts';
import { aimPose, encodePng, parseScript, simEyeColor } from '../src/xr/sim.ts';
import { COLORS, SIDE } from '../dev/canvas-probe/src/main.ts';
import {
  canvasProblems, Cdp, clickedCenter, consoleError, displayConfig, evalValue, exceptionText, eyeCopyTimes, eyeProblems, launchArgs, logProblems, pageCount, pageTargets, panelUrls, parseArgs, pngAlpha, seedPanels, simOffset, simProblems, simScript,
  stepLines, summary, wristPoses,
} from '../scripts/smoke.ts';
import { parseManifest, shapeOf } from '../src/shared/manifest.ts';
import { sortByOrder } from '../src/main/components/settings.ts';
import type { LogEntry } from '../src/shared/public/base.ts';
import { configOf } from './component-config.ts';
import { displaySettings } from './display-settings.ts';

// 一条连接和它发出去的消息(已解析)
function wire(timeoutMs?: number): { cdp: Cdp; sent: { id: number; method: string; params: unknown }[] } {
  const sent: { id: number; method: string; params: unknown }[] = [];
  const cdp = new Cdp(text => { sent.push(JSON.parse(text) as { id: number; method: string; params: unknown }); }, timeoutMs);
  return { cdp, sent };
}

test('命令行：不带参数不查边界，--boundary 查，别的参数报错', () => {
  assert.deepEqual(parseArgs([]), { boundary: false, exe: '' });
  assert.deepEqual(parseArgs(['--boundary']), { boundary: true, exe: '' });
  assert.throws(() => parseArgs(['--boundary', '--fast']), /--fast/);
});

test('命令行：--exe 给打包后的程序(取成绝对路径)；后面没有路径、和 --boundary 一起给时报错', () => {
  assert.deepEqual(parseArgs(['--exe', 'release/win-unpacked/FoxPanel.exe']), { boundary: false, exe: path.resolve('release/win-unpacked/FoxPanel.exe') });
  assert.throws(() => parseArgs(['--exe']), /--exe/);
  assert.throws(() => parseArgs(['--exe', '--boundary']), /--exe/);
  assert.throws(() => parseArgs(['--exe', 'FoxPanel.exe', '--boundary']), /--boundary/);
  assert.throws(() => parseArgs(['--boundary', '--exe', 'FoxPanel.exe']), /--boundary/);
  assert.throws(() => parseArgs(['FoxPanel.exe']), /FoxPanel\.exe/);
});

test('启动参数：仓库中的 Electron 附带仓库根目录，打包后的程序不附带；均使用指定的数据文件夹和系统分配的调试端口', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const dev = launchArgs(false, 'D:\\tmp\\data');
  const packed = launchArgs(true, 'D:\\tmp\\data');
  assert.deepEqual(dev.slice(0, 3), [root, '--user-data-dir=D:\\tmp\\data', '--remote-debugging-port=0']);
  assert.deepEqual(packed, dev.slice(1));
  assert.ok(!packed.includes(root));
});

test('请求带递增的 id、方法名和参数，答复按 id 匹配(不依赖到达顺序)', async () => {
  const { cdp, sent } = wire();
  const a = cdp.call('Runtime.enable');
  const b = cdp.call('Runtime.evaluate', { expression: '1 + 1' });
  assert.deepEqual(sent, [
    { id: 1, method: 'Runtime.enable', params: {} },
    { id: 2, method: 'Runtime.evaluate', params: { expression: '1 + 1' } },
  ]);
  cdp.receive(JSON.stringify({ id: 2, result: { result: { type: 'number', value: 2 } } }));
  cdp.receive(JSON.stringify({ id: 1, result: {} }));
  assert.deepEqual(await a, {});
  assert.deepEqual(await b, { result: { type: 'number', value: 2 } });
});

test('对方报错时请求失败，错误里有方法名和原因', async () => {
  const { cdp } = wire();
  const p = cdp.call('Input.dispatchMouseEvent', { type: 'bad' });
  cdp.receive(JSON.stringify({ id: 1, error: { code: -32602, message: 'Invalid parameters' } }));
  await assert.rejects(p, /Input\.dispatchMouseEvent：Invalid parameters/);
});

test('事件仅分发给监听该方法的函数；非 JSON、非对象、id 不匹配的消息予以丢弃', async () => {
  const { cdp } = wire();
  const seen: unknown[] = [];
  cdp.on('Runtime.exceptionThrown', params => seen.push(params));
  cdp.on('Runtime.exceptionThrown', params => seen.push(params));
  cdp.receive(JSON.stringify({ method: 'Runtime.consoleAPICalled', params: { type: 'log' } }));
  cdp.receive(JSON.stringify({ method: 'Runtime.exceptionThrown', params: { n: 1 } }));
  assert.deepEqual(seen, [{ n: 1 }, { n: 1 }]);
  const p = cdp.call('Runtime.enable');
  cdp.receive('not json');
  cdp.receive('[1]');
  cdp.receive(JSON.stringify({ id: 7, result: 'stray' }));
  cdp.receive(JSON.stringify({ id: 1, result: 'mine' }));
  assert.equal(await p, 'mine');
});

test('连接断开：未收到答复的请求失败，之后的请求不发送并立即失败', async () => {
  const { cdp, sent } = wire();
  const p = cdp.call('Runtime.evaluate');
  cdp.closed('连接已断开');
  await assert.rejects(p, /Runtime\.evaluate：连接已断开/);
  await assert.rejects(cdp.call('Runtime.enable'), /Runtime\.enable：连接已断开/);
  assert.equal(sent.length, 1);
});

test('发不出去的请求失败', async () => {
  const cdp = new Cdp(() => { throw new Error('socket closed'); });
  await assert.rejects(cdp.call('Runtime.enable'), /Runtime\.enable：socket closed/);
});

test('超时未答复的请求失败，超时后到达的答复予以丢弃', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { cdp } = wire(2000);
  const p = cdp.call('Runtime.evaluate');
  const failed = assert.rejects(p, /Runtime\.evaluate：2 秒没有答复/);
  t.mock.timers.tick(2000);
  await failed;
  cdp.receive(JSON.stringify({ id: 1, result: {} }));
});

test('页面返回值：按值取出，无值时为 undefined；页面抛出异常时抛出，答复格式错误时同样抛出', () => {
  assert.deepEqual(evalValue({ result: { type: 'object', value: { a: [1, '二'] } } }), { a: [1, '二'] });
  assert.equal(evalValue({ result: { type: 'undefined' } }), undefined);
  assert.throws(
    () => evalValue({ result: { type: 'object', subtype: 'error' }, exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: x is not a function\n    at <anonymous>:1:1' } } }),
    /^Error: Uncaught TypeError: x is not a function$/,
  );
  assert.throws(() => evalValue(null), /格式不对/);
});

test('异常转文字：说明加异常的第一行；抛出的不是 Error 时使用其值；均缺失时返回固定文字', () => {
  assert.equal(exceptionText({ text: 'Uncaught (in promise)', exception: { description: 'Error: boom\n    at f (fox://host/a.js:1:2)' } }), 'Uncaught (in promise) Error: boom');
  assert.equal(exceptionText({ text: 'Uncaught', exception: { type: 'number', value: 42 } }), 'Uncaught 42');
  assert.equal(exceptionText({ text: 'Uncaught', exception: { type: 'string', value: '坏了' } }), 'Uncaught 坏了');
  assert.equal(exceptionText({}), '页面抛出了异常');
});

test('控制台：仅接收 error 和 assert，各参数取值或描述的第一行', () => {
  const args = [{ type: 'string', value: 'bus yanuo.ime/x' }, { type: 'object', subtype: 'error', description: 'Error: 坏了\n    at g' }, { type: 'number', value: 3 }];
  assert.equal(consoleError({ type: 'error', args }), 'bus yanuo.ime/x Error: 坏了 3');
  assert.equal(consoleError({ type: 'assert', args: [{ type: 'string', value: 'no' }] }), 'no');
  assert.equal(consoleError({ type: 'error', args: [] }), 'console.error');
  assert.equal(consoleError({ type: 'warning', args }), null);
  assert.equal(consoleError({ type: 'log', args }), null);
  assert.equal(consoleError('error'), null);
});

test('页面列表：仅保留 fox:// 的页面，其他类型、其他地址、缺少字段的予以排除', () => {
  const list = [
    { type: 'page', url: 'fox://host/window/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/A' },
    { type: 'page', url: 'fox://yanuo.shell-classic.panel/panel.html', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/B' },
    { type: 'page', url: 'devtools://devtools/bundled/inspector.html', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/C' },
    { type: 'worker', url: 'fox://host/worker.js', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/D' },
    { type: 'page', url: 'fox://host/media.html' },
    'junk',
  ];
  assert.deepEqual(pageTargets(list), [
    { url: 'fox://host/window/index.html', socket: 'ws://127.0.0.1:1/devtools/page/A' },
    { url: 'fox://yanuo.shell-classic.panel/panel.html', socket: 'ws://127.0.0.1:1/devtools/page/B' },
  ]);
  assert.deepEqual(pageTargets({ error: 'x' }), []);
});

test('页面列表：页面计数不区分地址(打开外部站点的新窗口也计入)，非页面不计入；面板页面按地址中的 .panel 主机名识别', () => {
  const page = (url: string): Record<string, string> => ({ type: 'page', url, webSocketDebuggerUrl: `ws://127.0.0.1:1/devtools/page/${url}` });
  const list = [
    page('fox://host/window/index.html'), page('fox://yanuo.shell-classic.panel/panel.html'), page('fox://yanuo.panel-clock.panel/panel.html'),
    page('fox://host/media.html'), page('https://smoke.invalid/'), page('fox://host/panel.html'),
    { type: 'worker', url: 'fox://host/worker.js' }, 'junk',
  ];
  assert.equal(pageCount(list), 6);
  assert.equal(pageCount({ error: 'x' }), 0);
  assert.deepEqual(panelUrls(pageTargets(list)), ['fox://yanuo.panel-clock.panel/panel.html', 'fox://yanuo.shell-classic.panel/panel.html']);
  assert.deepEqual(panelUrls([]), []);
});

test('运行日志：error 和 warn 各成一组，info 不算；组件的行带来源', () => {
  const entry = (level: LogEntry['level'], source: string, text: string): LogEntry => ({ id: 0, time: 0, level, source, text });
  assert.deepEqual(logProblems([
    entry('info', '', 'loaded 30 components'),
    entry('warn', 'yanuo.osc', 'port busy'),
    entry('error', '', 'main process exception: x'),
    entry('error', 'yanuo.keys', 'layout is invalid'),
  ]), {
    errors: ['main process exception: x', 'yanuo.keys：layout is invalid'],
    warns: ['yanuo.osc：port busy'],
  });
  assert.deepEqual(logProblems([]), { errors: [], warns: [] });
});

test('步骤的打印：通过或失败、名字、说明，附注缩进排在下面', () => {
  assert.deepEqual(stepLines({ name: '启动程序', ok: true, detail: '', notes: [] }), ['通过  启动程序']);
  assert.deepEqual(stepLines({ name: '运行日志', ok: true, detail: '有 1 行 warn', notes: ['warn  yanuo.osc：port busy'] }), ['通过  运行日志：有 1 行 warn', '      warn  yanuo.osc：port busy']);
  assert.deepEqual(stepLines({ name: '打字', ok: false, detail: '找不到 n 键', notes: [] }), ['失败  打字：找不到 n 键']);
});

test('退出码：全部通过为 0，存在失败或未执行任何步骤为 1', () => {
  const ok = { name: 'a', ok: true, detail: '', notes: [] };
  const bad = { name: 'b', ok: false, detail: 'x', notes: [] };
  assert.deepEqual(summary([ok, ok]), { line: '2 步全部通过', code: 0 });
  assert.deepEqual(summary([ok, bad, bad]), { line: '3 步里 2 步失败', code: 1 });
  assert.equal(summary([]).code, 1);
});

test('离屏方式的模拟脚本：符合 VR 运行时模拟模式的格式；依次设置头部和左手指尖、以总开关显示面板、右手点击键盘中心、左手点击时钟中心后抓取并向右移动、右手指着时钟中心按住扳机往上拖、抬起左手、左手扣扳机、右手点击手腕时钟中心、放下左手，按时间顺序排列，结果写入指定文件夹', () => {
  const out = path.resolve('sim-out');
  const script = parseScript(simScript(out), path.resolve('elsewhere'));
  assert.equal(script.out, out);
  const short = (action: string): string => action.replace('/actions/main/in/', '');
  const line = (s: (typeof script.steps)[number]): string => {
    if (s.kind === 'head') return 'head';
    if (s.kind === 'press') return `${s.hand} ${short(s.action)} ${s.down}`;
    if (s.kind === 'aim') return `${s.hand} aim ${s.layer} ${s.x},${s.y}`;
    if (s.kind === 'tip') return `${s.hand} tip`;
    if (s.kind === 'tilt') return `${s.hand} tilt ${s.x},${s.y}`;
    if (s.kind === 'snap') return `snap ${s.name}`;
    return s.kind === 'move' ? `${s.hand} move ${s.by.join(',')}` : `${s.hand} pose${s.pose ? '' : ' none'}`;
  };
  assert.deepEqual(script.steps.map(line), [
    'head', 'left tip',
    'right OverlayToggle true', 'right OverlayToggle false',
    'right aim panel.yanuo.shell-classic 0.5,0.5', 'right OverlayInteract true', 'right OverlayInteract false',
    'left aim panel.yanuo.panel-clock 0.5,0.5', 'left OverlayInteract true', 'left OverlayInteract false',
    'left OverlayGrab true', 'left move 0.3,0,0', 'left OverlayGrab false',
    'right aim panel.yanuo.panel-clock 0.5,0.5', 'right OverlayInteract true', 'right move 0,0.05,0', 'right OverlayInteract false',
    'left pose', 'left OverlayInteract true', 'left OverlayInteract false',
    'right aim panel.yanuo.panel-wrist 0.5,0.5', 'right OverlayInteract true', 'right OverlayInteract false', 'right pose none',
    'left pose',
  ]);
  assert.ok(script.end > (script.steps.at(-1)?.at ?? 0));
  // 头部和左手指尖在第一帧提供
  assert.deepEqual(script.steps.slice(0, 2).map(s => s.at), [0, 0]);
  const at = (text: string): number => script.steps.find(s => line(s) === text)?.at ?? NaN;
  // 显示面板后预留页面加载和连接页面的时间
  assert.ok(at('right aim panel.yanuo.shell-classic 0.5,0.5') - at('right OverlayToggle true') >= 5000);
  // 握把按住半秒以上才移动手柄(超过抓取延迟)，移动完成后保持一秒以上再松开
  assert.ok(at('left move 0.3,0,0') - at('left OverlayGrab true') >= 500);
  assert.ok(at('left OverlayGrab false') - at('left move 0.3,0,0') >= 1000);
  // 往上拖：松开握把之后指着时钟，按住扳机之后才抬手，抬手之后才松开，都在抬起左手之前
  const from = script.steps.findIndex(s => line(s) === 'right aim panel.yanuo.panel-clock 0.5,0.5');
  const drag = script.steps.slice(from, from + 4).map(s => s.at);
  assert.ok(drag.every((t, i) => t > (i === 0 ? at('left OverlayGrab false') : drag[i - 1] ?? NaN)));
  assert.ok((drag[3] ?? NaN) < (script.steps.find(s => s.kind === 'hand' && s.hand === 'left')?.at ?? NaN));
  // 抬手在松手之后；左手扳机在右手指向之前完成按压；右手点击并移开后才放下左手；放下后保持一秒以上脚本才结束
  const poses = script.steps.filter(s => s.kind === 'hand' && s.hand === 'left').map(s => s.at);
  const [raised = NaN, lowered = NaN] = poses;
  assert.equal(poses.length, 2);
  assert.ok(raised > at('left OverlayGrab false'));
  const click = '/actions/main/in/OverlayInteract';
  const leftClicks = script.steps.filter(s => s.kind === 'press' && s.hand === 'left' && s.action === click && s.at > raised).map(s => s.at);
  assert.equal(leftClicks.length, 2);
  assert.ok(leftClicks.every(t => t > raised && t < at('right aim panel.yanuo.panel-wrist 0.5,0.5')));
  const rightClicks = script.steps.filter(s => s.kind === 'press' && s.hand === 'right' && s.action === click && s.at > raised).map(s => s.at);
  assert.ok(rightClicks.length === 2 && rightClicks.every(t => t - at('right aim panel.yanuo.panel-wrist 0.5,0.5') >= 500 && t < at('right pose none')));
  assert.ok(lowered - at('right pose none') >= 500 && script.end - lowered >= 1000);
});

test('眼睛图像探针的结果：模拟脚本带两只眼的大尺寸镜像纹理；状态里的大小、字节的和、两角的颜色、帧号、同一帧逐项核对；日志里取一帧拷像素最久的用时', () => {
  const big = parseScript(simScript(path.resolve('sim-out')), path.resolve('elsewhere')).eyes;
  assert.deepEqual(big, { width: 5200, height: 5200, formats: [27, 87] });
  const eyes = { width: 300, height: 7, formats: [27, 87] as [number, number] };
  const report = (eye: 0 | 1, frame: number) => {
    let sum = 0;
    for (let y = 0; y < eyes.height; y++) for (let x = 0; x < eyes.width; x++) sum += simEyeColor(eye, frame, x, y).reduce((a, b) => a + b, 0);
    return { width: 300, height: 7, bytes: 8400, sum, first: simEyeColor(eye, frame, 0, 0), last: simEyeColor(eye, frame, 299, 6) };
  };
  const good = { phase: 'done', eyes: [report(0, 9), report(1, 9)], steady: true, ms: 80 };
  assert.deepEqual(eyeProblems(good, eyes), []);
  assert.match(eyeProblems({ phase: 'failed', reason: 'no eye image' }, eyes).join(), /没有读到/);
  assert.match(eyeProblems({ ...good, steady: false }, eyes).join(), /正中的一行/);
  assert.match(eyeProblems({ ...good, eyes: [report(0, 9), report(1, 10)] }, eyes).join(), /不是同一帧的：帧号 9 和 10/);
  assert.match(eyeProblems({ ...good, eyes: [report(0, 9), { ...report(1, 9), sum: 1 }] }, eyes).join(), /右眼读回的是/);
  const [r, g, b, a] = simEyeColor(0, 9, 299, 6);
  assert.match(eyeProblems({ ...good, eyes: [{ ...report(0, 9), last: [b, g, r, a] }, report(1, 9)] }, eyes).join(), /左眼读回的是/);
  assert.deepEqual(eyeCopyTimes([
    { source: 'a.b', text: 'vr: eye 0 image 5200x5200, 108492800 bytes: queued 0.0 ms, setup 0.3 ms, gpu 12.0 ms, map 0.1 ms, copy 51.0 ms in 7 frames (longest 8.5 ms), publish 0.2 ms' },
    { source: 'a.b', text: 'vr: eye 1 image 5200x5200, 108492800 bytes: queued 0.0 ms, setup 0.3 ms, gpu 12.0 ms, map 0.1 ms, copy 49.0 ms in 7 frames (longest 7.25 ms), publish 0.2 ms' },
    { source: 'a.b', text: 'vr: eye image: copying 8388608 bytes took 8.5 ms in one frame' },
    { source: 'c.d', text: 'vr: eye 1 image 64x64, 16384 bytes: queued 0.0 ms, setup 0.3 ms, gpu 1.0 ms, map 0.1 ms, copy 1.0 ms in 1 frames (longest 99.0 ms), publish 0.2 ms' },
    { source: '', text: 'vr: eye image 5200x5200, format 27 (rgba); each eye has its own texture; a second request returns the same texture' },
  ], 'a.b'), [8.5, 7.25]);
});

test('画布页面探针的结果：各版均完成，悬浮层读回的画面大小和页面相同、正中是最后一版的颜色', () => {
  const image = (side: number, [r, g, b]: readonly [number, number, number]): Buffer =>
    encodePng(side, side, Uint8Array.from({ length: side * side * 4 }, (_, i) => [r, g, b, 255][i % 4] ?? 0), false);
  const last = COLORS.at(-1) ?? assert.fail('没有颜色');
  const good = { phase: 'done', ms: COLORS.map(() => 120) };
  assert.deepEqual(canvasProblems(good, image(SIDE, last)), []);
  assert.deepEqual(canvasProblems(good, image(SIDE, [last[0] + 2, last[1] - 2, last[2]])), []);
  assert.match(canvasProblems(good, image(SIDE, COLORS[0] ?? last)).join(), /正中是 200 40 40，该是最后一版的 200 160 40/);
  assert.match(canvasProblems(good, image(SIDE * 2, last)).join(), /画面是 128×128，该是 64×64/);
  assert.match(canvasProblems({ phase: 'done', ms: [120] }, image(SIDE, last)).join(), /没有完成 4 版/);
  assert.match(canvasProblems({ phase: 'failed', reason: 'version 0 was not drawn' }, image(SIDE, last)).join(), /version 0 was not drawn/);
});

test('模拟脚本中手腕时钟的姿态：左手抬起时面板正对眼睛(显示)，放下时背对(不显示)；左手射线始终从正面命中自身手上面板的中心；左手指向时钟及抓取移动期间面板均不朝向眼睛', () => {
  const script = parseScript(simScript(path.resolve('sim-out')), path.resolve('elsewhere'));
  const head = script.steps.find(s => s.kind === 'head')?.pose ?? assert.fail('脚本里没有头的姿态');
  assert.deepEqual(head, [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0]);
  const tip = script.steps.find(s => s.kind === 'tip')?.pose ?? assert.fail('脚本里没有指尖');
  const [raised, lowered] = script.steps.flatMap(s => (s.kind === 'hand' && s.hand === 'left' && s.pose ? [s.pose] : []));
  assert.ok(raised && lowered);
  assert.deepEqual([tip, raised, lowered], [wristPoses().tip, wristPoses().raised, wristPoses().lowered]);
  const relative = anchorDefault('left');
  // 手腕时钟 240×120、宽 0.12 米
  const hit = (device: Mat34) => {
    const { source, dir } = ray(mul(device, tip));
    return rayQuad(source, dir, anchorPose(device, relative), 0.12, 240, 120);
  };
  for (const device of [raised, lowered]) {
    const h = hit(device);
    assert.deepEqual([h?.inside, h?.front], [true, true]);
    // 中心位于四个像素的交界处：命中其中任一像素均可
    assert.ok(Math.abs((h?.x ?? NaN) - 119.5) < 1 && Math.abs((h?.y ?? NaN) - 59.5) < 1, `${h?.x},${h?.y}`);
    assert.ok(Math.abs((h?.distance ?? NaN) - 0.3) < 1e-9);
  }
  // 抬起：面板在眼睛前下方 0.4 米左右、法线正对着眼睛；放下：正面朝下
  const up = anchorPose(raised, relative);
  const eye = [0, 1.6, 0];
  const toEye = position(up).map((v, i) => (eye[i] ?? 0) - v);
  const reach = Math.hypot(...toEye);
  assert.ok(reach > 0.3 && reach < 0.5);
  axis(up, 2).forEach((v, i) => assert.ok(Math.abs(v - (toEye[i] ?? NaN) / reach) < 1e-9));
  assert.deepEqual([glanceShown(head, up, false), glanceShown(head, anchorPose(lowered, relative), true)], [true, false]);
  assert.ok(axis(anchorPose(lowered, relative), 2)[1] < -0.999);
  // 抬起的左手射线穿过自身手上的面板后，不会命中键盘和移至右侧的时钟(各按 2 米见方计算，预留充足余量)：左手扣扳机时其他面板不会收到按下
  const clockAt = arrange(head, 'front', []);
  const clockMoved: Mat34 = [...clockAt];
  clockMoved[3] += 0.3;
  const leftRay = ray(mul(raised, tip));
  for (const panel of [arrange(head, 'low', []), clockAt, clockMoved]) {
    const beyond = rayQuad(leftRay.source, leftRay.dir, panel, 2, 100, 100);
    assert.ok(!beyond || !beyond.inside, JSON.stringify(beyond));
  }
  // 左手指向时钟中心(时钟位于前方、正面朝向眼睛，宽 0.3 米、480×200)：手柄姿态使指尖位于落点正前方。此时及抓取并向右移动 0.3 米之后，
  // 手腕时钟的正面离眼睛的方向都在 40° 以上，不会显示出来
  const clock = clockAt;
  const inverse = (m: Mat34): Mat34 => {
    const [a, b, c, x, d, e, f, y, g, h, i, z] = m;
    return [a, d, g, -(a * x + d * y + g * z), b, e, h, -(b * x + e * y + h * z), c, f, i, -(c * x + f * y + i * z)];
  };
  const aiming = mul(aimPose(clock, 0.3, 200 / 480, 0.5, 0.5), inverse(tip));
  const moved: Mat34 = [...aiming];
  moved[3] += 0.3;
  for (const device of [aiming, moved]) {
    const wrist = anchorPose(device, relative);
    const to = position(wrist).map((v, i) => (eye[i] ?? 0) - v);
    const cos = axis(wrist, 2).reduce((sum, v, i) => sum + v * (to[i] ?? 0), 0) / Math.hypot(...to);
    assert.ok(cos < Math.cos(42 * Math.PI / 180), `夹角 ${(Math.acos(cos) * 180 / Math.PI).toFixed(1)}°`);
    assert.equal(glanceShown(head, wrist, false), false);
  }
});

test('检查用的面板组件：三块均为合格的面板清单，仅一块在清单中声明了 panels；组件顺序中检查面板位于时钟之前，填充面板位于时钟之后', () => {
  const seeds = seedPanels();
  const manifests = seeds.map(seed => {
    const r = parseManifest(seed.manifest);
    if (!r.ok) assert.fail(r.errors.join('；'));
    return r.manifest;
  });
  assert.deepEqual(manifests.map(m => [m.id, shapeOf(m).form, m.requires, m.panel?.page]), [
    ['smoke.probe', 'panel', { panels: {} }, 'panel.js'],
    ['zsmoke.fill-a', 'panel', undefined, 'panel.js'],
    ['zsmoke.fill-b', 'panel', undefined, 'panel.js'],
  ]);
  assert.deepEqual(seeds.map(seed => seed.id), manifests.map(m => m.id));
  // 页面是一个默认导出插件的模块，名字是组件 id
  for (const seed of seeds) assert.match(seed.page, new RegExp(`^export default \\{\\n  name: '${seed.id}',`));
  // 未列入设置顺序的组件按 id 排序：同时显示上限为 4 时，键盘之后依次为检查面板、时钟、第一块填充面板，第二块填充面板排在上限之后
  const clock = parseManifest({ id: 'yanuo.panel-clock', name: 'Clock', version: '1.0.0', author: 'a', license: 'MIT', panel: { page: 'panel.js', width: 480, height: 200 } });
  if (!clock.ok) assert.fail(clock.errors.join('；'));
  const sorted = sortByOrder([clock.manifest, ...manifests].reverse().map(manifest => ({ manifest })), []);
  assert.deepEqual(sorted.map(c => c.manifest.id), ['smoke.probe', 'yanuo.panel-clock', 'zsmoke.fill-a', 'zsmoke.fill-b']);
});

test('窗口方式中收起按钮和总开关各步骤的预期结果：显示方上限为 4、1 号快捷位为键盘；时钟经收起按钮收起、键盘关闭后，总开关恢复两者，原先关闭的第五块随之打开但排在上限之后不显示；再执行五块整组收起，恢复后显示前四块', () => {
  const settings = { ...displaySettings(), ...sharedSettings(configOf('dev/display-desktop', displayConfig())) };
  assert.deepEqual([settings.limit, settings.quick], [4, ['yanuo.shell-classic', null]]);
  // 面板目录的顺序：键盘、检查面板、时钟、两块填充面板
  const ids = ['yanuo.shell-classic', 'smoke.probe', 'yanuo.panel-clock', 'zsmoke.fill-a', 'zsmoke.fill-b'];
  const list = ids.map((id): PanelInfo => ({
    id, name: id, width: 320, height: 240, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2, anchor: 'world', spawn: 'front', glance: false, keep: false, pieces: [],
  }));
  let layout = withCatalog(emptyLayout(false), list);
  // 做一次调用，给出显示着的面板、有没有面板被总开关收起着、各块打开没有
  const after = (command: LayoutCommand): [string[], boolean, boolean[]] => {
    layout = applyCommand(layout, list, settings, command);
    return [shownSet(layout, settings), layout.stash.length > 0, ids.map(id => layout.panels[id]?.open === true)];
  };
  const four = ids.slice(0, 4);
  const hidden = ['yanuo.shell-classic', 'smoke.probe', 'zsmoke.fill-a'];
  // 冒烟脚本执行到收起按钮步骤时第五块处于关闭状态
  assert.deepEqual(after({ kind: 'open', id: 'zsmoke.fill-b', on: false }), [four, false, [true, true, true, true, false]]);
  // 时钟经收起按钮收起(页面的 hide 即 open 为 false)，调至面前时重新打开
  assert.deepEqual(after({ kind: 'open', id: 'yanuo.panel-clock', on: false }), [hidden, false, [true, true, false, true, false]]);
  assert.deepEqual(after({ kind: 'summon', id: 'yanuo.panel-clock' }), [four, false, [true, true, true, true, false]]);
  // 时钟再次收起、键盘关闭后，总开关打开三块已关闭的面板：键盘和时钟恢复显示，第五块排在上限之后
  assert.deepEqual(after({ kind: 'open', id: 'yanuo.panel-clock', on: false }), [hidden, false, [true, true, false, true, false]]);
  assert.deepEqual(after({ kind: 'open', id: 'yanuo.shell-classic', on: false }), [['smoke.probe', 'zsmoke.fill-a'], false, [false, true, false, true, false]]);
  assert.deepEqual(after({ kind: 'toggleAll' }), [four, false, [true, true, true, true, true]]);
  // 整组收起、恢复
  assert.deepEqual(after({ kind: 'toggleAll' }), [[], true, [true, true, true, true, true]]);
  assert.deepEqual(after({ kind: 'toggleAll' }), [four, false, [true, true, true, true, true]]);
  // 常显的时钟不跟着收起
  after({ kind: 'set', id: 'yanuo.panel-clock', patch: { pinned: true } });
  assert.deepEqual(after({ kind: 'toggleAll' }), [['yanuo.panel-clock'], true, [true, true, true, true, true]]);
  assert.deepEqual(after({ kind: 'toggleAll' }), [four, false, [true, true, true, true, true]]);
});

// 运行时的模拟模式记下的一个悬浮层
const simLayerOf = (id: string, patch: Record<string, unknown>): Record<string, unknown> => ({
  key: `yanuo.foxpanel:yanuo.steamvr:panel.${id}`, visible: true, meters: 0.3, sort: 0, pose: [1, 0, 0, 0, 0, 1, 0, 1.5, 0, 0, 1, -0.6],
  origin: 'raw', device: null, size: { width: 480, height: 200 }, image: `C:/out/${id}.png`, shows: [{ at: 3020, on: true }], ...patch,
});

test('模拟脚本的记录：每块面板的悬浮层都有画面，纹理与清单尺寸相差不超过 1 像素，显示着(以绝对位置放置、仅显示一次)方为正确；各类错误均能指出对应面板', () => {
  const kb = simLayerOf('a.kb', { meters: 0.8, pose: [1, 0, 0, 0, 0, 1, 0, 1.3, 0, 0, 1, -0.55], size: { width: 1400, height: 490 } });
  const clock = simLayerOf('a.clock', { pose: [1, 0, 0, 0.29, 0, 1, 0, 1.55, 0, 0, 1, -0.65] });
  const dot = { ...simLayerOf('a.kb', {}), key: 'yanuo.foxpanel:yanuo.steamvr:pointer.left' };
  const wants = [{ id: 'a.kb', width: 1400, height: 490 }, { id: 'a.clock', width: 480, height: 200 }];
  const good = { layers: [dot, kb, clock] };
  assert.deepEqual(simProblems(good, wants), []);
  assert.deepEqual(simProblems({ layers: [clock, { ...kb, size: { width: 1401, height: 489 } }] }, wants), []);
  const bad = (patch: Record<string, unknown>): string => simProblems({ layers: [{ ...kb, ...patch }, clock] }, wants).join('|');
  assert.match(bad({ image: null }), /^a\.kb：没有读回画面$/);
  assert.match(bad({ size: null }), /^a\.kb：悬浮层没有纹理/);
  assert.match(bad({ size: { width: 1402, height: 490 } }), /^a\.kb：悬浮层的纹理是 1402×490/);
  assert.match(bad({ size: { width: 480, height: 200 } }), /^a\.kb：悬浮层的纹理是 480×200/);
  assert.match(bad({ visible: false }), /^a\.kb：悬浮层没有显示着$/);
  assert.match(bad({ device: 0 }), /^a\.kb：悬浮层不是用绝对位置放的\(相对 0 号设备\)$/);
  assert.match(bad({ shows: [{ at: 3020, on: true }, { at: 9000, on: false }, { at: 9100, on: true }] }), /^a\.kb：悬浮层该只显示一次、不隐藏：show 3020、hide 9000、show 9100$/);
  assert.match(bad({ shows: [] }), /^a\.kb：悬浮层该只显示一次、不隐藏：没显示过$/);
  assert.match(bad({ key: 'yanuo.foxpanel:yanuo.steamvr:panel.a.kbd' }), /^a\.kb：记录里没有这块面板的悬浮层$/);
  assert.deepEqual(simProblems({ layers: [kb] }, wants), ['a.clock：记录里没有这块面板的悬浮层']);
  assert.equal(simProblems({}, wants).length, 2);
  assert.deepEqual(simProblems(null, wants), ['记录不是对象']);

  // 一块面板比另一块偏右多少
  assert.ok(Math.abs((simOffset(good, 'a.clock', 'a.kb') ?? NaN) - 0.29) < 1e-12);
  assert.equal(simOffset({ layers: [kb] }, 'a.clock', 'a.kb'), null);
  assert.equal(simOffset(null, 'a.clock', 'a.kb'), null);
});

test('模拟脚本记录中附着在手上、抬手才显示的面板：悬浮层相对该设备放置，抬手后、另一只手指上来之前显示一次，放下后隐藏方为正确', () => {
  const wrist = simLayerOf('a.wrist', { visible: false, meters: 0.12, origin: null, device: 1, size: { width: 240, height: 120 }, shows: [{ at: 22011, on: true }, { at: 25511, on: false }] });
  const wants = [{ id: 'a.wrist', width: 240, height: 120, worn: { device: 1, raised: 22000, aimed: 23000, lowered: 25500 } }];
  assert.deepEqual(simProblems({ layers: [wrist] }, wants), []);
  const bad = (patch: Record<string, unknown>): string => simProblems({ layers: [{ ...wrist, ...patch }] }, wants).join('|');
  assert.match(bad({ device: null }), /^a\.wrist：悬浮层不是相对 1 号设备放的\(绝对位置\)$/);
  assert.match(bad({ device: 2 }), /^a\.wrist：悬浮层不是相对 1 号设备放的\(2 号设备\)$/);
  assert.match(bad({ visible: true }), /^a\.wrist：手放下以后悬浮层还显示着$/);
  for (const shows of [
    [], [{ at: 3000, on: true }, { at: 25511, on: false }], [{ at: 23500, on: true }, { at: 25511, on: false }], [{ at: 22011, on: true }],
    [{ at: 22011, on: true }, { at: 24500, on: false }], [{ at: 22011, on: true }, { at: 22500, on: false }, { at: 22600, on: true }, { at: 25511, on: false }],
  ]) assert.match(bad({ shows }), /^a\.wrist：悬浮层该在抬手\(22000 毫秒\)之后显示、放下\(25500 毫秒\)之后隐藏，各一次：/, JSON.stringify(shows));
  assert.match(bad({ image: null }), /^a\.wrist：没有读回画面$/);
  // 按留在空间中的规则检查附着面板：不通过
  assert.match(simProblems({ layers: [wrist] }, [{ id: 'a.wrist', width: 240, height: 120 }]).join('|'), /悬浮层没有显示着.*悬浮层该只显示一次、不隐藏/);
});

test('页面收到的鼠标事件：中心附近的按下及其后的松开方视为点击成功', () => {
  assert.ok(clickedCenter(['mousedown 700,245', 'mouseup 700,245'], 1400, 490));
  assert.ok(clickedCenter(['mouseup 1,1', 'mousedown 702.5,243', 'mouseup 698,247.5'], 1400, 490));
  assert.ok(!clickedCenter(['mousedown 700,245'], 1400, 490));
  assert.ok(!clickedCenter(['mouseup 700,245', 'mousedown 700,245'], 1400, 490));
  assert.ok(!clickedCenter(['mousedown 704,245', 'mouseup 704,245'], 1400, 490));
  assert.ok(!clickedCenter(['mousedown 350,122', 'mouseup 350,122'], 1400, 490));
  assert.ok(!clickedCenter(['mousedown 700,245', 'mouseup 10,10'], 1400, 490));
  assert.ok(!clickedCenter([], 1400, 490));
});

test('读回的画面：量出宽高和不透明的像素数；全透明的是 0；不是 PNG、被截断的抛出', () => {
  // 3×2：一行不透明、一行透明(BGRA，预乘)
  const bgra = Buffer.from([10, 20, 30, 255, 0, 0, 0, 255, 5, 5, 5, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(pngAlpha(encodePng(3, 2, bgra, true)), { width: 3, height: 2, opaque: 3 });
  assert.deepEqual(pngAlpha(encodePng(4, 4, Buffer.alloc(64), true)), { width: 4, height: 4, opaque: 0 });
  assert.deepEqual(pngAlpha(encodePng(2, 1, Buffer.alloc(8, 255), true)), { width: 2, height: 1, opaque: 2 });
  assert.throws(() => pngAlpha(Buffer.from('not a png at all')), /无法解码 PNG：/);
  assert.throws(() => pngAlpha(encodePng(3, 2, bgra, true).subarray(0, 40)), /无法解码 PNG：/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { arrange, dotPose, facing, filteredPose, filterPose, uvToPixel, withinReach, type PoseFilter } from '../components/steamvr/src/geometry.ts';
import { axis, IDENTITY, invert, mul, position, type Mat34 } from '../components/_shared/openvr/mat.ts';
import { decodePng } from '../components/steamvr/src/png.ts';
import { needTip, nextDotShown, tipNote } from '../components/steamvr/src/pointer.ts';
import { encodePng } from '../components/steamvr/src/sim.ts';

const shifted = (m: Mat34, dx: number, dy: number, dz: number): Mat34 => [m[0], m[1], m[2], m[3] + dx, m[4], m[5], m[6], m[7] + dy, m[8], m[9], m[10], m[11] + dz];
const near = (a: readonly number[], b: readonly number[], eps = 1e-6): void =>
  a.forEach((v, i) => assert.ok(Math.abs(v - (b[i] ?? NaN)) < eps, `${a.map(x => x.toFixed(4)).join(',')} ≠ ${b.join(',')}`));

// 绕 Y 转 90°(看向 -X)，平移 (1, 2, 3)
const M: Mat34 = [0, 0, 1, 1, 0, 1, 0, 2, -1, 0, 0, 3];
const HEAD: Mat34 = [1, 0, 0, 0, 0, 1, 0, 1.6, 0, 0, 1, 0];   // 原点，眼高 1.6，看向 -Z
// 键盘的出现位置(清单的 spawn 是 low)，周围没有别的面板
const spawnPose = (head: Mat34): Mat34 => arrange(head, 'low', []);

test('矩阵：乘自己的逆得单位阵', () => {
  near(mul(M, invert(M)), IDENTITY);
  near(mul(invert(M), M), IDENTITY);
});

test('出现位置：头前方 0.55 米、眼睛下方 0.3 米，正面朝向眼睛', () => {
  const k = spawnPose(HEAD);
  near(position(k), [0, 1.3, -0.55]);
  const toEye: [number, number, number] = [0, 0.3, 0.55];
  const n = Math.hypot(...toEye);
  near(axis(k, 2), toEye.map(v => v / n));
  near([axis(k, 0)[1]], [0]);   // 不侧倾
  assert.ok(withinReach(k, HEAD));
});

test('出现位置只看水平朝向：低头、侧倾都一样', () => {
  const c = Math.cos(0.6), s = Math.sin(0.6);
  const down: Mat34 = [1, 0, 0, 0, 0, c, -s, 1.6, 0, s, c, 0];     // 低头
  const roll: Mat34 = [c, -s, 0, 0, s, c, 0, 1.6, 0, 0, 1, 0];     // 侧倾
  near(spawnPose(down), spawnPose(HEAD), 1e-9);
  near(spawnPose(roll), spawnPose(HEAD), 1e-9);
});

test('还在面前：身后、太远、背对着都不算', () => {
  const eye: [number, number, number] = [0, 1.6, 0];
  assert.equal(withinReach(facing([0, 1.6, 1], eye), HEAD), false);        // 身后
  assert.equal(withinReach(facing([0, 1.6, -3], eye), HEAD), false);       // 太远
  assert.equal(withinReach(facing([0, 1.6, -0.6], [0, 1.6, -2]), HEAD), false);   // 背对
  assert.equal(withinReach(facing([0.3, 1.3, -0.6], eye), HEAD), true);
});

test('1€ 滤波：第一帧原样采用；dt 不大于 0 时不变；结果仍是纯旋转', () => {
  const a = spawnPose(HEAD);
  const b = facing([1, 1, -1], [0, 1.6, 0]);
  const first = filterPose(null, a, 0.01);
  near(filteredPose(first), a, 1e-9);
  assert.equal(filterPose(first, b, 0), first);
  const m = filteredPose(filterPose(first, b, 0.01));
  for (const c of [0, 1, 2] as const) near([Math.hypot(...axis(m, c))], [1], 1e-9);
});

// 100 Hz 下逐帧滤一串姿态，返回各帧滤过的姿态
function filtered(poses: readonly Mat34[]): Mat34[] {
  let state: PoseFilter | null = null;
  return poses.map(p => filteredPose(state = filterPose(state, p, 0.01)));
}

test('1€ 滤波：手静止时的抖动大大减小，指向的角度抖动同样', () => {
  // 位置在 ±1 毫米、朝向在 ±0.3° 之间来回跳
  const jitter = (i: number): Mat34 => {
    const s = i % 2 ? 1 : -1;
    const turned = facing([0, 1.3, -1], [s * 0.005, 1.3, 0]);
    return shifted(turned, s * 0.001, 0, 0);
  };
  const out = filtered(Array.from({ length: 200 }, (_, i) => jitter(i))).slice(100);
  const spread = (values: readonly number[]): number => Math.max(...values) - Math.min(...values);
  assert.ok(spread(out.map(m => position(m)[0])) < 0.0002, String(spread(out.map(m => position(m)[0]))));
  assert.ok(spread(out.map(m => axis(m, 2)[0])) < 0.001, String(spread(out.map(m => axis(m, 2)[0]))));
});

test('1€ 滤波：手快速移动时滞后很小，慢慢移动时滤得多', () => {
  const lag = (speed: number): number => {
    const poses = Array.from({ length: 100 }, (_, i) => shifted(IDENTITY, speed * i * 0.01, 0, 0));
    const last = filtered(poses).at(-1) ?? IDENTITY;
    return (position(poses.at(-1) ?? IDENTITY)[0] - position(last)[0]) / speed;   // 落后的时间(秒)
  };
  // 很慢时截止约 2 Hz，100 Hz 下一阶低通落后约 0.05 秒；1 米/秒时截止约 22 Hz，落后约 0.01 秒
  assert.ok(lag(0.01) > 0.04, String(lag(0.01)));
  assert.ok(lag(1) < 0.012, String(lag(1)));
  // 停下后收敛到最后的位置
  const stop = filtered([...Array.from({ length: 50 }, (_, i) => shifted(IDENTITY, i * 0.01, 0, 0)), ...Array<Mat34>(200).fill(shifted(IDENTITY, 0.49, 0, 0))]);
  near(position(stop.at(-1) ?? IDENTITY), [0.49, 0, 0], 1e-5);
});

test('指针圆点：沿面板正面抬起 2 毫米，朝向和面板相同', () => {
  const k = spawnPose(HEAD);
  const d = dotPose(k, position(k));
  const n = axis(k, 2);
  near(position(d), position(k).map((v, i) => v + (n[i] ?? 0) * 0.002));
  near(axis(d, 2), n);
});

test('射线落点：v 按正方形算，2:1 的面板只占中间一半', () => {
  assert.deepEqual(uvToPixel(0.5, 0.5, 1400, 700), { x: 700, y: 350 });   // 正中
  assert.deepEqual(uvToPixel(0, 0.75, 1400, 700), { x: 0, y: 0 });        // 左上角
  assert.deepEqual(uvToPixel(1, 0.25, 1400, 700), { x: 1399, y: 699 });   // 右下角：最后一列、最后一行，不超出页面
  assert.deepEqual(uvToPixel(1, 0.75, 1400, 700), { x: 1399, y: 0 });     // 右上角
  assert.deepEqual(uvToPixel(0, 0.25, 1400, 700), { x: 0, y: 699 });      // 左下角
  assert.deepEqual(uvToPixel(0.9995, 0.251, 1400, 700), { x: 1399, y: 698 });   // 紧挨着右边、下边
  assert.deepEqual(uvToPixel(0.25, 0.6, 1400, 700), { x: 350, y: 210 });
  assert.equal(uvToPixel(0.5, 0.8, 1400, 700), null);    // 面板上方
  assert.equal(uvToPixel(0.5, 0.2, 1400, 700), null);    // 面板下方
  assert.equal(uvToPixel(-0.01, 0.5, 1400, 700), null);
  assert.equal(uvToPixel(1.01, 0.5, 1400, 700), null);
});

test('射线落点：正方形面板 v 占满，尺寸为 0 时没有落点', () => {
  assert.deepEqual(uvToPixel(0.5, 1, 512, 512), { x: 256, y: 0 });
  assert.deepEqual(uvToPixel(0.5, 0, 512, 512), { x: 256, y: 511 });
  assert.deepEqual(uvToPixel(1, 0, 512, 512), { x: 511, y: 511 });
  assert.equal(uvToPixel(0.5, 0.5, 0, 0), null);
  assert.equal(uvToPixel(0.5, 0.5, 1400, 0), null);
});

// 逐帧喂「这一帧指没指着键盘」，记下对 SteamVR 的显示 / 隐藏调用；ok(第几次调用) 决定那次调用成不成功
function dotFrames(frames: readonly boolean[], ok: (call: number) => boolean = () => true): { calls: string[]; shown: boolean } {
  const calls: string[] = [];
  let shown = false;
  for (const on of frames) {
    shown = nextDotShown(shown, on, want => {
      calls.push(want ? 'show' : 'hide');
      return ok(calls.length);
    });
  }
  return { calls, shown };
}

test('圆点：连续指着只显示一次，移开只隐藏一次', () => {
  assert.deepEqual(dotFrames([false, false]), { calls: [], shown: false });   // 没指着过：不调用
  assert.deepEqual(dotFrames([true, true, true]), { calls: ['show'], shown: true });
  assert.deepEqual(dotFrames([true, true, false, false, false]), { calls: ['show', 'hide'], shown: false });
  assert.deepEqual(dotFrames([true, false, true, true, false]), { calls: ['show', 'hide', 'show', 'hide'], shown: false });
});

test('圆点：显示或隐藏没成功时下一帧重试，成功后停下', () => {
  // 第 1、2 次调用失败
  assert.deepEqual(dotFrames([true, true, true, true], n => n > 2), { calls: ['show', 'show', 'show'], shown: true });
  // 显示成功，随后隐藏的第 1 次(总第 2 次)失败
  assert.deepEqual(dotFrames([true, false, false, false], n => n !== 2), { calls: ['show', 'hide', 'hide'], shown: false });
  // 显示一直失败时记着的状态保持「没显示」，移开时不调隐藏
  assert.deepEqual(dotFrames([true, true, false], () => false), { calls: ['show', 'show'], shown: false });
});

// 一只手逐帧取指尖：frame(设备序号, 时间 ms, 手柄模型里有没有指尖) 照 needTip 的结论取，fetched 记下每次取的时间
function tipFrames(): { frame(device: number, now: number, available: boolean): void; fetched: number[]; hasTip(): boolean } {
  const fetched: number[] = [];
  let prev = -1, tip = false, tipAt = 0;
  return {
    fetched,
    hasTip: () => tip,
    frame(device, now, available) {
      const valid = device >= 1;
      if (!needTip(prev, device, valid, tip, now, tipAt)) return;
      prev = device;
      tip = valid && available;
      tipAt = now;
      fetched.push(now);
    },
  };
}

test('指尖：取不到时满 1 秒才重取，取到后停下', () => {
  const hand = tipFrames();
  for (const now of [5000, 5011, 5500, 5999]) hand.frame(3, now, false);
  assert.deepEqual(hand.fetched, [5000]);          // 序号变了取一次，之后 1 秒内不取
  hand.frame(3, 6000, false);
  hand.frame(3, 6999, false);
  assert.deepEqual(hand.fetched, [5000, 6000]);    // 间隔从最近一次取算起
  hand.frame(3, 7000, true);
  assert.equal(hand.hasTip(), true);
  for (const now of [7011, 8000, 20000]) hand.frame(3, now, false);
  assert.deepEqual(hand.fetched, [5000, 6000, 7000]);
});

test('指尖：取到了记模型名；模型里没有指尖、读不到模型名各记一行错误', () => {
  const mat = IDENTITY;
  assert.deepEqual(tipNote('left', { model: 'some_controller', mat }), { text: 'vr: left controller model some_controller', level: undefined });
  assert.deepEqual(tipNote('right', { model: 'some_controller', mat: null }), {
    text: 'vr: right controller model some_controller has no tip, this hand cannot point', level: 'error',
  });
  assert.deepEqual(tipNote('left', { model: '', mat: null }), {
    text: 'vr: left controller has no render model name, this hand cannot point', level: 'error',
  });
});

test('指尖：设备序号变了立即取，序号无效时不重取', () => {
  const hand = tipFrames();
  hand.frame(-1, 100, false);
  hand.frame(-1, 5000, false);
  assert.deepEqual(hand.fetched, []);              // 手柄没开：序号没变、也无效
  hand.frame(3, 5011, false);
  hand.frame(4, 5022, true);                       // 刚取过也立即取
  assert.deepEqual(hand.fetched, [5011, 5022]);
  hand.frame(4, 9000, true);
  hand.frame(5, 9011, true);                       // 已经有指尖，换了设备照样取
  hand.frame(-1, 9022, true);                      // 手柄关了：序号变了，清掉指尖
  assert.deepEqual(hand.fetched, [5011, 5022, 9011, 9022]);
  assert.equal(hand.hasTip(), false);
  hand.frame(-1, 60000, true);
  assert.deepEqual(hand.fetched, [5011, 5022, 9011, 9022]);
});

test('指尖：needTip 的各个分支', () => {
  assert.equal(needTip(-1, 3, true, false, 0, 0), true);         // 序号变了
  assert.equal(needTip(3, 3, true, true, 99999, 0), false);      // 有指尖
  assert.equal(needTip(3, 3, true, false, 1999, 1000), false);   // 差 1ms 不到 1 秒
  assert.equal(needTip(3, 3, true, false, 2000, 1000), true);    // 正好 1 秒
  assert.equal(needTip(0, 0, false, false, 99999, 0), false);    // 序号无效
});

test('指针圆点的图像：随程序带的 pointer.png 解出 128 × 128 的 RGBA 像素，白色实心圆加 #4f5bd5 描边，圆外透明', () => {
  const { width, height, rgba } = decodePng(fs.readFileSync(new URL('../resources/vr/pointer.png', import.meta.url)));
  assert.deepEqual([width, height, rgba.length], [128, 128, 128 * 128 * 4]);
  const at = (x: number, y: number): number[] => [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)];
  assert.deepEqual(at(64, 64), [255, 255, 255, 255]);   // 圆心
  assert.deepEqual(at(64, 6), [79, 91, 213, 255]);      // 描边里
  assert.deepEqual(at(121, 64), [79, 91, 213, 255]);
  assert.deepEqual([at(0, 0)[3], at(127, 127)[3]], [0, 0]);   // 四角在圆外
});

// 拼一个 PNG：header 是 IHDR 的 13 个字节，rows 是各行(每行前带过滤类型)压缩前的数据，extra 是放在像素数据前面的块(类型和数据)
function pngOf(header: number[], rows: number[], extra: [string, number[]][] = []): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const frame = Buffer.alloc(8 + body.length);
    frame.writeUInt32BE(data.length, 0);
    body.copy(frame, 4);
    frame.writeUInt32BE(zlib.crc32(body), 4 + body.length);
    return frame;
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.from(header)),
    ...extra.map(([type, data]) => chunk(type, Buffer.from(data))),
    chunk('IDAT', zlib.deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0)),
  ]);
}
// IHDR：宽、高(都不到 256)、位深、颜色类型、隔行
const ihdr = (width: number, height: number, depth = 8, color = 6, interlace = 0): number[] => [0, 0, 0, width, 0, 0, 0, height, depth, color, 0, 0, interlace];

test('PNG 解码：RGBA、RGB、灰度、调色板、16 位的图像都解成 8 位的 RGBA', () => {
  const rgbaOf = (png: Buffer): number[] => [...decodePng(png).rgba];
  // 2 × 1 的 RGBA：像素原样
  assert.deepEqual(decodePng(pngOf(ihdr(2, 1), [0, 10, 20, 30, 255, 200, 100, 50, 128])), { width: 2, height: 1, rgba: Uint8Array.from([10, 20, 30, 255, 200, 100, 50, 128]) });
  // 第二行按「减上面」过滤
  assert.deepEqual(rgbaOf(pngOf(ihdr(1, 2), [0, 10, 20, 30, 40, 2, 1, 2, 3, 4])), [10, 20, 30, 40, 11, 22, 33, 44]);
  // RGB、灰度：透明度都是 255
  assert.deepEqual(rgbaOf(pngOf(ihdr(2, 1, 8, 2), [0, 1, 2, 3, 4, 5, 6])), [1, 2, 3, 255, 4, 5, 6, 255]);
  assert.deepEqual(rgbaOf(pngOf(ihdr(2, 1, 8, 0), [0, 0, 200])), [0, 0, 0, 255, 200, 200, 200, 255]);
  // 调色板：颜色取 PLTE 块的，透明度取 tRNS 块的(没写的是 255)
  assert.deepEqual(rgbaOf(pngOf(ihdr(2, 1, 8, 3), [0, 0, 1], [['PLTE', [255, 0, 0, 0, 0, 255]], ['tRNS', [128]]])), [255, 0, 0, 128, 0, 0, 255, 255]);
  // 16 位：每个通道缩成 8 位
  assert.deepEqual(rgbaOf(pngOf(ihdr(1, 1, 16), [0, 0xff, 0xff, 0x80, 0x00, 0x00, 0x00, 0xff, 0xff])), [255, 128, 0, 255]);
});

test('PNG 解码：不是 PNG、文件不完整时抛出错误', () => {
  for (const bad of [Buffer.alloc(64, 7), Buffer.from('not an image'), new Uint8Array(0)]) assert.throws(() => decodePng(bad), /^Error: not a PNG file$/);
  // 文件断在像素数据里、少了最后的 IEND
  const whole = pngOf(ihdr(1, 1), [0, 1, 2, 3, 4]);
  for (const cut of [8, 40, whole.length - 12]) assert.throws(() => decodePng(whole.subarray(0, cut)), Error, `${cut} 字节`);
});

test('PNG 解码：模拟模式存的 PNG 解回来和存进去的像素一样', () => {
  // 存进去的是 BGRA(预乘透明度)：不透明的蓝、不透明的红
  const png = encodePng(2, 1, Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]));
  assert.deepEqual(decodePng(png), { width: 2, height: 1, rgba: Uint8Array.from([0, 0, 255, 255, 255, 0, 0, 255]) });
});

test('程序的描述：package.json 描述为组件平台，SteamVR 应用清单描述为面板平台；应用键、启动方式、动作清单不变', () => {
  const read = (file: string): unknown => JSON.parse(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  const pkg = read('package.json') as { description: string };
  assert.match(pkg.description, /组件平台/);
  assert.match(pkg.description, /VRChat/);
  const manifest = read('resources/vr/manifest.vrmanifest') as { applications: { app_key: string; launch_type: string; is_dashboard_overlay: boolean; action_manifest_path: string; strings: Record<string, { name: string; description: string }> }[] };
  assert.equal(manifest.applications.length, 1);
  const app = manifest.applications[0];
  assert.deepEqual([app?.app_key, app?.launch_type, app?.is_dashboard_overlay, app?.action_manifest_path], ['yanuo.foxpanel', 'binary', true, 'actions.json']);
  assert.deepEqual(Object.keys(app?.strings ?? {}), ['en_us', 'zh_cn']);
  assert.deepEqual([app?.strings['en_us']?.name, app?.strings['zh_cn']?.name], ['FoxPanel', 'FoxPanel']);
  assert.match(app?.strings['zh_cn']?.description ?? '', /面板平台/);
  assert.match(app?.strings['en_us']?.description ?? '', /panel platform/);
});

interface ActionManifest {
  actions: { name: string; requirement: string; type: string }[];
  action_sets: { name: string; usage: string }[];
  default_bindings: { controller_type: string; binding_url: string }[];
  localization: Record<string, string>[];
}
interface BindingFile {
  controller_type: string;
  app_key: string;
  description: string;
  bindings: Record<string, {
    sources: { path: string; mode: string; parameters?: Record<string, string>; inputs: Record<string, { output: string }> }[];
    poses?: { output: string; path: string }[];
    haptics?: { output: string; path: string }[];
  }>;
}
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(new URL(`../resources/vr/${file}`, import.meta.url), 'utf8'));

test('动作清单：原有四个动作的路径不变，加两个快捷位键(1 号建议绑、2 号可选)；两种语言的文案说的是面板', () => {
  const actions = readJson('actions.json') as ActionManifest;
  assert.deepEqual(actions.actions.map(a => `${a.name} ${a.requirement} ${a.type}`), [
    '/actions/main/in/OverlayToggle mandatory boolean', '/actions/main/in/OverlayInteract mandatory boolean', '/actions/main/in/OverlayGrab mandatory boolean',
    '/actions/main/in/PanelQuick1 suggested boolean', '/actions/main/in/PanelQuick2 optional boolean', '/actions/main/in/PadEnter optional boolean',
    '/actions/main/in/Pointer mandatory pose',
    '/actions/pad/in/Trigger optional boolean', '/actions/pad/in/Grip optional boolean',
    '/actions/pad/in/ButtonHigh optional boolean', '/actions/pad/in/ButtonLow optional boolean',
    '/actions/pad/in/StickPress optional boolean', '/actions/pad/in/Stick optional vector2', '/actions/pad/out/Haptic optional vibration',
  ]);
  assert.deepEqual(actions.action_sets, [{ name: '/actions/main', usage: 'leftright' }, { name: '/actions/pad', usage: 'leftright' }]);
  assert.deepEqual(actions.default_bindings, [
    { controller_type: 'knuckles', binding_url: 'bindings_knuckles.json' },
    { controller_type: 'oculus_touch', binding_url: 'bindings_oculus_touch.json' },
    { controller_type: 'vive_controller', binding_url: 'bindings_vive_controller.json' },
  ]);
  // 每个动作在两种语言里都有文案
  for (const text of actions.localization) for (const a of actions.actions) assert.ok(text[a.name], `${text['language_tag'] ?? ''} ${a.name}`);
  assert.deepEqual(actions.localization, [
    {
      language_tag: 'zh_cn', '/actions/main': 'FoxPanel',
      '/actions/main/in/OverlayToggle': '收起 / 恢复面板', '/actions/main/in/OverlayInteract': '点击', '/actions/main/in/OverlayGrab': '抓住面板',
      '/actions/main/in/PanelQuick1': '快捷面板 1', '/actions/main/in/PanelQuick2': '快捷面板 2', '/actions/main/in/PadEnter': '进入手柄输入(长按)', '/actions/main/in/Pointer': '指针',
      '/actions/pad': '手柄输入',
      '/actions/pad/in/Trigger': '扳机', '/actions/pad/in/Grip': '握把', '/actions/pad/in/ButtonHigh': '上方按键(Y / B)', '/actions/pad/in/ButtonLow': '下方按键(X / A)',
      '/actions/pad/in/StickPress': '按下摇杆(左手退出，右手删除)', '/actions/pad/in/Stick': '选择', '/actions/pad/out/Haptic': '振动',
    },
    {
      language_tag: 'en_us', '/actions/main': 'FoxPanel',
      '/actions/main/in/OverlayToggle': 'Stow / Restore Panels', '/actions/main/in/OverlayInteract': 'Click', '/actions/main/in/OverlayGrab': 'Grab Panel',
      '/actions/main/in/PanelQuick1': 'Quick Panel 1', '/actions/main/in/PanelQuick2': 'Quick Panel 2', '/actions/main/in/PadEnter': 'Start Controller Typing (Hold)', '/actions/main/in/Pointer': 'Pointer',
      '/actions/pad': 'Controller Typing',
      '/actions/pad/in/Trigger': 'Trigger', '/actions/pad/in/Grip': 'Grip', '/actions/pad/in/ButtonHigh': 'Upper Button (Y / B)', '/actions/pad/in/ButtonLow': 'Lower Button (X / A)',
      '/actions/pad/in/StickPress': 'Stick Press (Left Exits, Right Deletes)', '/actions/pad/in/Stick': 'Select', '/actions/pad/out/Haptic': 'Haptic',
    },
  ]);
});

// 三种手柄的默认绑定：总开关和 1 号快捷位各用哪个键。pad 为手柄输入所用的左手上方按键、下方按键和摇杆的名称；null 表示该手柄不绑定
const BOUND = [
  { file: 'bindings_knuckles.json', type: 'knuckles', toggle: 'b', quick: 'b', pad: { high: 'b', low: 'a', stick: 'thumbstick' } },
  { file: 'bindings_oculus_touch.json', type: 'oculus_touch', toggle: 'b', quick: 'y', pad: { high: 'y', low: 'x', stick: 'joystick' } },
  { file: 'bindings_vive_controller.json', type: 'vive_controller', toggle: 'application_menu', quick: 'application_menu', pad: null },
] as const;

// 各键绑定的动作：「手 键 输入方式 → 动作」
const boundKeys = (sources: BindingFile['bindings'][string]['sources']): string[] => (
  sources.flatMap(s => Object.entries(s.inputs).map(([input, to]) => `${s.path.replace('/user/hand/', '').replace('/input/', ' ')} ${input} → ${to.output}`)).sort()
);

for (const want of BOUND) {
  test(`默认绑定 ${want.type}：两手扳机点击、两手握把抓住；右手双击收起和恢复，左手双击开关 1 号快捷位，2 号不绑；指针用两手的指尖`, () => {
    const file = readJson(want.file) as BindingFile;
    assert.deepEqual([file.controller_type, file.app_key], [want.type, 'yanuo.foxpanel']);
    assert.match(file.description, /收起或恢复面板/);
    assert.match(file.description, /快捷面板 1/);
    assert.deepEqual(Object.keys(file.bindings), want.pad ? ['/actions/main', '/actions/pad'] : ['/actions/main']);
    const { sources, poses = [] } = file.bindings['/actions/main'] ?? { sources: [] };
    assert.deepEqual(boundKeys(sources), [
      ...(want.pad ? [`left ${want.pad.stick} click → /actions/main/in/padenter`] : []),
      'left grip click → /actions/main/in/overlaygrab',
      `left ${want.quick} double → /actions/main/in/panelquick1`,
      'left trigger click → /actions/main/in/overlayinteract',
      'right grip click → /actions/main/in/overlaygrab',
      `right ${want.toggle} double → /actions/main/in/overlaytoggle`,
      'right trigger click → /actions/main/in/overlayinteract',
    ].sort());
    assert.ok(sources.every(s => s.mode === 'button'));
    // 扳机：按下 0.7、松开 0.55
    for (const s of sources.filter(x => x.path.endsWith('/trigger'))) {
      assert.deepEqual(s.parameters, { click_activate_threshold: '0.7', click_deactivate_threshold: '0.55' });
    }
    assert.deepEqual(poses, [
      { output: '/actions/main/in/pointer', path: '/user/hand/left/pose/tip' },
      { output: '/actions/main/in/pointer', path: '/user/hand/right/pose/tip' },
    ]);
    // 绑定里写的动作都是动作清单里有的(绑定文件里是小写)
    const known = (readJson('actions.json') as ActionManifest).actions.map(a => a.name.toLowerCase());
    for (const to of [...sources.flatMap(s => Object.values(s.inputs).map(i => i.output)), ...poses.map(p => p.output)]) assert.ok(known.includes(to), to);

    if (!want.pad) return;
    // 手柄输入：双手各五个键；右摇杆的方向绑定到选择，左摇杆的方向不绑定
    const pad = file.bindings['/actions/pad'];
    assert.ok(pad);
    const { high, low, stick } = want.pad;
    assert.deepEqual(boundKeys(pad.sources), [
      ...(['left', 'right'] as const).flatMap(side => [
        `${side} trigger click → /actions/pad/in/trigger`, `${side} grip click → /actions/pad/in/grip`, `${side} ${stick} click → /actions/pad/in/stickpress`,
        `${side} ${side === 'left' ? high : 'b'} click → /actions/pad/in/buttonhigh`, `${side} ${side === 'left' ? low : 'a'} click → /actions/pad/in/buttonlow`,
      ]),
      `right ${stick} position → /actions/pad/in/stick`,
    ].sort());
    assert.deepEqual(pad.haptics, [
      { output: '/actions/pad/out/haptic', path: '/user/hand/left/output/haptic' },
      { output: '/actions/pad/out/haptic', path: '/user/hand/right/output/haptic' },
    ]);
    for (const to of [...pad.sources.flatMap(s => Object.values(s.inputs)), ...pad.haptics]) assert.ok(known.includes(to.output), to.output);
  });
}

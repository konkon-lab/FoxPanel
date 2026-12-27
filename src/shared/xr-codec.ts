// VR 通道里四种消息的编码和解码(FlatBuffers，见 xr-protocol.fbs)。
// 运行时写快照、事件和结果，读期望状态和一次性指令；组件进程反过来。组件写来的(期望状态、指令)解码时逐字段收窄、设上限，
// 不合格的整份抛出 BadMessage，运行时丢弃这一份并记录。

import * as flatbuffers from 'flatbuffers';
import type {
  XrActionSet, XrActionValue, XrBox, XrController, XrDevice, XrEvent, XrEye, XrFrame, XrHand, XrHit, XrLayer, XrLayerState, XrMat, XrPlace, XrPose, XrRoom, XrSource, XrSpace, XrVec3,
} from './public/xr.ts';
import { errorText } from './util.ts';
import {
  CMD_BINDINGS, CMD_COMMIT, CMD_EYE, CMD_HIT, CMD_IMAGE, CMD_PREVIEW, CMD_PULSE, CMD_REVERT, CMD_ROOM, codeOf, DEVICES, EVENT_KINDS, HANDS, ORDER_UNKNOWN, ORDERS, PLACE_DEVICE, PLACE_NONE, PLACE_SPACE,
  RESULT_COMMIT, RESULT_EYE, RESULT_HIT, RESULT_ROOM, SESSIONS, SOURCE_CANVAS, SOURCE_IMAGE, SOURCE_PANEL, SPACES, valueOf, type PixelOrder,
} from './xr-codes.ts';
import * as fb from './xr-protocol.ts';

const LAYERS_MAX = 64;                 // 一个组件最多这么多悬浮层
const SETS_MAX = 16;                   // 最多同时激活这么多动作集
const NAME_MAX = 256;                  // 键、名字、动作路径等字符串最多这么多字符
const IMAGE_SIDE_MAX = 256;            // 上传的图像宽高最多这么多像素(256 × 256 × 4 = 256 KB，小于一条指令的上限 512 KB)
export const IMAGES_MAX = 64;          // 一个组件最多这么多个图像名(按名字覆盖)
const BOUNDS_QUADS_MAX = 256;          // 安全边界最多这么多块
// 一块眼睛图像的像素最多这么多字节(区域宽 × 高 × 4；5200 × 5200 的一张约 108 MB)。运行时收到指令时、组件读出之前都按这个量核对；
// 段里每行可能比像素多出几个字节(行距)，段的字节数「行距 × 区域高」不受它约束
export const EYE_BYTES_MAX = 128 * 1024 * 1024;

// 组件写来的数据不合格
export class BadMessage extends Error {}

// 一块眼睛图像所在的共享内存段和它的参数。handle 是组件进程里的句柄值(只读的段，归组件，由组件关掉)；
// 段里自上而下逐行，每行占 pitch 字节、前「区域宽 × 4」字节是像素，共 bytes = pitch × 区域高 字节；
// order 是像素的通道次序，不认识时为 null
export interface EyeSection {
  eye: XrEye;
  box: XrBox;
  width: number;
  height: number;
  handle: bigint;
  bytes: number;
  pitch: number;
  order: PixelOrder | null;
  frustum: { left: number; right: number; top: number; bottom: number };
  eyeToHead: XrMat;
  head: XrPose;
}

// 一次性指令的结果
export type XrResult =
  | { kind: 'hit'; request: number; hit: XrHit | null }
  | { kind: 'room'; request: number; room: XrRoom | null }
  | { kind: 'commit'; request: number; ok: boolean }
  | { kind: 'eye'; request: number; eye: EyeSection | null };

// 事件队列里的一条
export type XrIncoming = XrEvent | XrResult;

// 一次性指令
export type XrCommand =
  | { kind: 'image'; name: string; width: number; height: number; pixels: Uint8Array }
  | { kind: 'pulse'; hand: XrHand; action: string; seconds: number; strength: number }
  | { kind: 'hit'; request: number; layer: string; source: XrVec3; dir: XrVec3; space: XrSpace }
  | { kind: 'bindings'; set: string }
  | { kind: 'room'; request: number }
  | { kind: 'preview'; room: XrRoom }
  | { kind: 'commit'; request: number }
  | { kind: 'revert' }
  | { kind: 'eye'; request: number; eye: XrEye; box: XrBox; space: XrSpace };

// 期望状态
export interface XrDesired {
  layers: readonly XrLayer[];
  sets: readonly XrActionSet[];
}

const IDENTITY: XrMat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
export const NO_POSE: XrPose = { valid: false, mat: IDENTITY };   // 设备不在时的姿态
export const NO_VALUE: XrActionValue = { bound: false, down: false, changed: false, x: 0, y: 0, origin: 0 };   // 取不到动作时的读数

// 没连 SteamVR 时的快照；time 是墙上时间(毫秒)
export const offFrame = (time: number): XrFrame => ({
  seq: 0, time, hz: 0, session: 'off', headset: '', dashboard: false, poses: {}, controllers: { left: null, right: null }, actions: {}, layers: {},
});

// ---------- 读写的小工具 ----------

function mat(m: fb.Mat34 | null): XrMat {
  if (!m) return IDENTITY;
  const out: number[] = [];
  for (let i = 0; i < 12; i++) out.push(m.m(i) ?? 0);
  return out;
}
const pose = (p: fb.Pose | null): XrPose => (p ? { valid: p.valid(), mat: mat(p.mat()) } : NO_POSE);
const vec = (v: fb.Vec3 | null): XrVec3 => (v ? [v.x(), v.y(), v.z()] : [0, 0, 0]);
const value = (v: fb.ActionValue | null): XrActionValue => (v ? { bound: v.bound(), down: v.down(), changed: v.changed(), x: v.x(), y: v.y(), origin: v.origin() } : NO_VALUE);
const text = (s: string | null): string => s ?? '';
const root = (bytes: Uint8Array): flatbuffers.ByteBuffer => new flatbuffers.ByteBuffer(bytes);

// 组件写来的消息：根表和它的字段表要落在数据里(FlatBuffers 的 JS 版没有校验器，越界的读取不一定抛出)
function checkedRoot(bytes: Uint8Array): flatbuffers.ByteBuffer {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.byteLength;
  if (n < 8) throw new BadMessage('消息太短');
  const table = view.getUint32(0, true);
  if (table < 4 || table + 4 > n) throw new BadMessage('消息的根表越界');
  const vtable = table - view.getInt32(table, true);
  if (vtable < 0 || vtable + 4 > n) throw new BadMessage('消息的字段表越界');
  const size = view.getUint16(vtable, true);
  if (size < 4 || vtable + size > n) throw new BadMessage('消息的字段表越界');
  return root(bytes);
}
const done = (b: flatbuffers.Builder, offset: flatbuffers.Offset): Uint8Array => {
  b.finish(offset);
  return b.asUint8Array();
};
const finite = (n: number): boolean => Number.isFinite(n);

// 收窄组件写来的字符串：非空、不超过上限
function name(s: string | null, what: string): string {
  if (!s || s.length > NAME_MAX) throw new BadMessage(`${what} 不合格`);
  return s;
}
// 收窄组件写来的矩阵：12 个有限的数
function checkedMat(m: fb.Mat34 | null, what: string): XrMat {
  const out = mat(m);
  if (!m || !out.every(finite)) throw new BadMessage(`${what} 不合格`);
  return out;
}
function checkedVec(v: fb.Vec3 | null, what: string): XrVec3 {
  const out = vec(v);
  if (!v || !out.every(finite)) throw new BadMessage(`${what} 不合格`);
  return out;
}
function code<T>(list: readonly T[], c: number, what: string): T {
  const v = valueOf(list, c);
  if (v === null) throw new BadMessage(`${what} 不合格`);
  return v;
}

function writeRoom(b: flatbuffers.Builder, room: XrRoom): flatbuffers.Offset {
  const corners = room.bounds.flat();
  fb.Room.startBoundsVector(b, corners.length);
  for (let i = corners.length - 1; i >= 0; i--) {
    const c = corners[i] ?? [0, 0, 0];
    fb.Vec3.createVec3(b, c[0], c[1], c[2]);
  }
  const bounds = b.endVector();
  fb.Room.startRoom(b);
  fb.Room.addStanding(b, fb.Mat34.createMat34(b, [...room.standing]));
  fb.Room.addBounds(b, bounds);
  return fb.Room.endRoom(b);
}

// 读安全边界；checked 为真时收窄(组件写来的)
function readRoom(r: fb.Room | null, checked: boolean): XrRoom | null {
  if (!r) return null;
  const n = r.boundsLength();
  if (checked && (n % 4 !== 0 || n / 4 > BOUNDS_QUADS_MAX)) throw new BadMessage('安全边界不合格');
  const corners: XrVec3[] = [];
  for (let i = 0; i < n; i++) corners.push(checked ? checkedVec(r.bounds(i), '安全边界') : vec(r.bounds(i)));
  const bounds: XrVec3[][] = [];
  for (let i = 0; i + 3 < corners.length; i += 4) bounds.push(corners.slice(i, i + 4));
  return { standing: checked ? checkedMat(r.standing(), '站立空间的原点') : mat(r.standing()), bounds };
}

// ---------- 快照(运行时 → 组件) ----------

export function encodeFrame(f: XrFrame): Uint8Array {
  const b = new flatbuffers.Builder(2048);
  const headset = b.createString(f.headset);
  const spaces = (Object.keys(f.poses) as XrSpace[]).map(space => {
    const p = f.poses[space];
    fb.SpacePoses.startSpacePoses(b);
    fb.SpacePoses.addSpace(b, codeOf(SPACES, space));
    for (const device of DEVICES) {
      const d = p?.[device] ?? NO_POSE;
      const add = device === 'head' ? fb.SpacePoses.addHead : device === 'left' ? fb.SpacePoses.addLeft : fb.SpacePoses.addRight;
      add(b, fb.Pose.createPose(b, d.valid, [...d.mat]));
    }
    return fb.SpacePoses.endSpacePoses(b);
  });
  const controllers = HANDS.flatMap(hand => {
    const c = f.controllers[hand];
    if (!c) return [];
    const model = b.createString(c.model);
    fb.Controller.startController(b);
    fb.Controller.addHand(b, codeOf(HANDS, hand));
    fb.Controller.addIndex(b, c.index);
    fb.Controller.addModel(b, model);
    fb.Controller.addHasTip(b, c.tip !== null);
    if (c.tip) fb.Controller.addTip(b, fb.Mat34.createMat34(b, [...c.tip]));
    return [fb.Controller.endController(b)];
  });
  const actions = Object.entries(f.actions).map(([path, v]) => {
    const n = b.createString(path);
    fb.Action.startAction(b);
    fb.Action.addName(b, n);
    const l = v.left;
    fb.Action.addLeft(b, fb.ActionValue.createActionValue(b, l.bound, l.down, l.changed, l.x, l.y, l.origin));
    const r = v.right;
    fb.Action.addRight(b, fb.ActionValue.createActionValue(b, r.bound, r.down, r.changed, r.x, r.y, r.origin));
    return fb.Action.endAction(b);
  });
  const layers = Object.entries(f.layers).map(([key, s]) => fb.LayerState.createLayerState(b, b.createString(key), s.width, s.height, s.span, s.shown, s.repaint));
  const frame = fb.Frame.createFrame(b, f.seq, f.time, f.hz, codeOf(SESSIONS, f.session), headset, f.dashboard,
    fb.Frame.createPosesVector(b, spaces), fb.Frame.createControllersVector(b, controllers), fb.Frame.createActionsVector(b, actions), fb.Frame.createLayersVector(b, layers));
  return done(b, frame);
}

export function decodeFrame(bytes: Uint8Array): XrFrame {
  const f = fb.Frame.getRootAsFrame(root(bytes));
  const poses: Partial<Record<XrSpace, Record<XrDevice, XrPose>>> = {};
  for (let i = 0; i < f.posesLength(); i++) {
    const p = f.poses(i);
    const space = p && valueOf(SPACES, p.space());
    if (p && space) poses[space] = { head: pose(p.head()), left: pose(p.left()), right: pose(p.right()) };
  }
  const controllers: Record<XrHand, XrController | null> = { left: null, right: null };
  for (let i = 0; i < f.controllersLength(); i++) {
    const c = f.controllers(i);
    const hand = c && valueOf(HANDS, c.hand());
    if (c && hand) controllers[hand] = { index: c.index(), model: text(c.model()), tip: c.hasTip() ? mat(c.tip()) : null };
  }
  const actions: Record<string, Record<XrHand, XrActionValue>> = {};
  for (let i = 0; i < f.actionsLength(); i++) {
    const a = f.actions(i);
    if (a) actions[text(a.name())] = { left: value(a.left()), right: value(a.right()) };
  }
  const layers: Record<string, XrLayerState> = {};
  for (let i = 0; i < f.layersLength(); i++) {
    const l = f.layers(i);
    if (l) layers[text(l.key())] = { width: l.width(), height: l.height(), span: l.span(), shown: l.shown(), repaint: l.repaint() };
  }
  return {
    seq: f.seq(), time: f.time(), hz: f.hz(), session: valueOf(SESSIONS, f.session()) ?? 'off', headset: text(f.headset()), dashboard: f.dashboard(),
    poses, controllers, actions, layers,
  };
}

// ---------- 事件和结果(运行时 → 组件) ----------

export function encodeIncoming(e: XrIncoming): Uint8Array {
  const b = new flatbuffers.Builder(256);
  let room = 0;
  let eye = 0;
  if (e.kind === 'room' && e.room) room = writeRoom(b, e.room);
  if (e.kind === 'eye' && e.eye) {
    const s = e.eye;
    fb.EyeInfo.startEyeInfo(b);
    fb.EyeInfo.addEye(b, s.eye);
    fb.EyeInfo.addBox(b, fb.Box.createBox(b, s.box.left, s.box.top, s.box.right, s.box.bottom));
    fb.EyeInfo.addWidth(b, s.width);
    fb.EyeInfo.addHeight(b, s.height);
    fb.EyeInfo.addHandle(b, s.handle);
    fb.EyeInfo.addBytes(b, s.bytes);
    fb.EyeInfo.addPitch(b, s.pitch);
    fb.EyeInfo.addOrder(b, s.order === null ? ORDER_UNKNOWN : codeOf(ORDERS, s.order));
    fb.EyeInfo.addFrustumLeft(b, s.frustum.left);
    fb.EyeInfo.addFrustumRight(b, s.frustum.right);
    fb.EyeInfo.addFrustumTop(b, s.frustum.top);
    fb.EyeInfo.addFrustumBottom(b, s.frustum.bottom);
    fb.EyeInfo.addEyeToHead(b, fb.Mat34.createMat34(b, [...s.eyeToHead]));
    fb.EyeInfo.addHead(b, fb.Pose.createPose(b, s.head.valid, [...s.head.mat]));
    eye = fb.EyeInfo.endEyeInfo(b);
  }
  fb.Event.startEvent(b);
  switch (e.kind) {
    case 'hit':
      fb.Event.addKind(b, RESULT_HIT);
      fb.Event.addRequest(b, e.request);
      fb.Event.addFound(b, e.hit !== null);
      if (e.hit) {
        fb.Event.addU(b, e.hit.u);
        fb.Event.addV(b, e.hit.v);
        fb.Event.addPoint(b, fb.Vec3.createVec3(b, e.hit.point[0], e.hit.point[1], e.hit.point[2]));
      }
      break;
    case 'room':
      fb.Event.addKind(b, RESULT_ROOM);
      fb.Event.addRequest(b, e.request);
      fb.Event.addFound(b, e.room !== null);
      if (room) fb.Event.addRoom(b, room);
      break;
    case 'commit':
      fb.Event.addKind(b, RESULT_COMMIT);
      fb.Event.addRequest(b, e.request);
      fb.Event.addFound(b, e.ok);
      break;
    case 'eye':
      fb.Event.addKind(b, RESULT_EYE);
      fb.Event.addRequest(b, e.request);
      fb.Event.addFound(b, e.eye !== null);
      if (eye) fb.Event.addEye(b, eye);
      break;
    default:
      fb.Event.addKind(b, codeOf(EVENT_KINDS, e.kind));
  }
  return done(b, fb.Event.endEvent(b));
}

// 解码一条事件；种类不认识时为 null
export function decodeIncoming(bytes: Uint8Array): XrIncoming | null {
  const e = fb.Event.getRootAsEvent(root(bytes));
  const kind = e.kind();
  const request = e.request();
  switch (kind) {
    case RESULT_HIT:
      return { kind: 'hit', request, hit: e.found() ? { u: e.u(), v: e.v(), point: vec(e.point()) } : null };
    case RESULT_ROOM:
      return { kind: 'room', request, room: e.found() ? readRoom(e.room(), false) : null };
    case RESULT_COMMIT:
      return { kind: 'commit', request, ok: e.found() };
    case RESULT_EYE: {
      const s = e.eye();
      if (!e.found() || !s) return { kind: 'eye', request, eye: null };
      const box = s.box();
      return {
        kind: 'eye', request, eye: {
          eye: s.eye() === 1 ? 1 : 0,
          box: { left: box?.left() ?? 0, top: box?.top() ?? 0, right: box?.right() ?? 0, bottom: box?.bottom() ?? 0 },
          width: s.width(), height: s.height(), handle: s.handle(), bytes: s.bytes(), pitch: s.pitch(), order: valueOf(ORDERS, s.order()),
          frustum: { left: s.frustumLeft(), right: s.frustumRight(), top: s.frustumTop(), bottom: s.frustumBottom() },
          eyeToHead: mat(s.eyeToHead()), head: pose(s.head()),
        },
      };
    }
    default: {
      const k = valueOf(EVENT_KINDS, kind);
      return k ? { kind: k } as XrEvent : null;
    }
  }
}

// ---------- 期望状态(组件 → 运行时) ----------

function writeSource(source: XrSource): [kind: number, value: string] {
  if ('panel' in source) return [SOURCE_PANEL, source.panel];
  if ('canvas' in source) return [SOURCE_CANVAS, source.canvas];
  return [SOURCE_IMAGE, source.image];
}

function writePlace(place: XrPlace | null): [kind: number, target: number, mat: XrMat] {
  if (!place) return [PLACE_NONE, 0, IDENTITY];
  if ('space' in place) return [PLACE_SPACE, codeOf(SPACES, place.space), place.mat];
  return [PLACE_DEVICE, codeOf(DEVICES, place.device), place.mat];
}

export function encodeDesired(d: XrDesired): Uint8Array {
  const b = new flatbuffers.Builder(1024);
  const layers = d.layers.map(l => {
    const key = b.createString(l.key);
    const nm = l.name === undefined ? 0 : b.createString(l.name);
    const [sourceKind, sourceValue] = writeSource(l.source);
    const source = b.createString(sourceValue);
    const [placeKind, target, m] = writePlace(l.place);
    fb.Layer.startLayer(b);
    fb.Layer.addKey(b, key);
    if (nm) fb.Layer.addName(b, nm);
    fb.Layer.addSourceKind(b, sourceKind);
    fb.Layer.addSource(b, source);
    fb.Layer.addHasBounds(b, l.bounds !== undefined);
    if (l.bounds) fb.Layer.addBounds(b, fb.Bounds.createBounds(b, l.bounds[0], l.bounds[1], l.bounds[2], l.bounds[3]));
    fb.Layer.addPlaceKind(b, placeKind);
    fb.Layer.addPlaceTarget(b, target);
    fb.Layer.addMat(b, fb.Mat34.createMat34(b, [...m]));
    fb.Layer.addMeters(b, l.meters);
    fb.Layer.addFullWidth(b, l.fullWidth ?? 0);
    fb.Layer.addSort(b, l.sort ?? 0);
    fb.Layer.addShown(b, l.shown);
    fb.Layer.addStandby(b, l.standby ?? false);
    fb.Layer.addEveryFrame(b, l.everyFrame ?? false);
    fb.Layer.addBackside(b, l.backside === true);
    return fb.Layer.endLayer(b);
  });
  const sets = d.sets.map(s => fb.ActionSet.createActionSet(b, b.createString(s.name), s.block));
  return done(b, fb.Desired.createDesired(b, fb.Desired.createLayersVector(b, layers), fb.Desired.createSetsVector(b, sets)));
}

// 期望状态的读取(不合格时抛出 BadMessage；外面经 guarded 调用)
function readDesired(bytes: Uint8Array): XrDesired {
  const d = fb.Desired.getRootAsDesired(checkedRoot(bytes));
  if (d.layersLength() > LAYERS_MAX) throw new BadMessage(`悬浮层超过 ${LAYERS_MAX} 个`);
  if (d.setsLength() > SETS_MAX) throw new BadMessage(`动作集超过 ${SETS_MAX} 个`);
  const layers: XrLayer[] = [];
  const keys = new Set<string>();
  for (let i = 0; i < d.layersLength(); i++) {
    const l = d.layers(i);
    if (!l) throw new BadMessage('悬浮层不合格');
    const key = name(l.key(), '悬浮层的键');
    if (keys.has(key)) throw new BadMessage(`悬浮层的键 ${key} 重复`);
    keys.add(key);
    const sourceValue = name(l.source(), '悬浮层的来源');
    const kind = l.sourceKind();
    const source: XrSource = kind === SOURCE_PANEL ? { panel: sourceValue } : kind === SOURCE_CANVAS ? { canvas: sourceValue } : kind === SOURCE_IMAGE ? { image: sourceValue } : bad('悬浮层的来源');
    const placeKind = l.placeKind();
    const m = placeKind === PLACE_NONE ? IDENTITY : checkedMat(l.mat(), '悬浮层的位置');
    const place: XrPlace | null = placeKind === PLACE_NONE ? null
      : placeKind === PLACE_SPACE ? { space: code(SPACES, l.placeTarget(), '悬浮层的空间'), mat: m }
      : placeKind === PLACE_DEVICE ? { device: code(DEVICES, l.placeTarget(), '悬浮层的设备'), mat: m }
      : bad('悬浮层的位置');
    const meters = l.meters();
    if (!finite(meters) || meters <= 0 || meters > 100) throw new BadMessage('悬浮层的宽度不合格');
    const layer: XrLayer = { key, source, place, meters, shown: l.shown(), standby: l.standby(), everyFrame: l.everyFrame(), sort: l.sort() };
    if (l.backside()) layer.backside = true;
    const nm = l.name();
    if (nm !== null) layer.name = nm.slice(0, NAME_MAX);
    if (l.fullWidth() > 0) layer.fullWidth = l.fullWidth();
    if (l.hasBounds()) {
      const bd = l.bounds();
      const bounds = [bd?.left() ?? 0, bd?.top() ?? 0, bd?.right() ?? 1, bd?.bottom() ?? 1] as const;
      if (!bounds.every(v => finite(v) && v >= 0 && v <= 1)) throw new BadMessage('悬浮层的显示范围不合格');
      layer.bounds = bounds;
    }
    layers.push(layer);
  }
  const sets: XrActionSet[] = [];
  for (let i = 0; i < d.setsLength(); i++) {
    const s = d.sets(i);
    if (!s) throw new BadMessage('动作集不合格');
    sets.push({ name: name(s.name(), '动作集'), block: s.block() });
  }
  return { layers, sets };
}

function bad(what: string): never {
  throw new BadMessage(`${what} 不合格`);
}

// ---------- 一次性指令(组件 → 运行时) ----------

export function encodeCommand(c: XrCommand): Uint8Array {
  const b = new flatbuffers.Builder(c.kind === 'image' ? c.pixels.length + 256 : 256);
  let nm = 0;
  let pixels = 0;
  let room = 0;
  if (c.kind === 'image') {
    nm = b.createString(c.name);
    pixels = fb.Command.createPixelsVector(b, c.pixels);
  } else if (c.kind === 'pulse') nm = b.createString(c.action);
  else if (c.kind === 'hit') nm = b.createString(c.layer);
  else if (c.kind === 'bindings') nm = b.createString(c.set);
  else if (c.kind === 'preview') room = writeRoom(b, c.room);
  fb.Command.startCommand(b);
  if (nm) fb.Command.addName(b, nm);
  switch (c.kind) {
    case 'image':
      fb.Command.addKind(b, CMD_IMAGE);
      fb.Command.addWidth(b, c.width);
      fb.Command.addHeight(b, c.height);
      fb.Command.addPixels(b, pixels);
      break;
    case 'pulse':
      fb.Command.addKind(b, CMD_PULSE);
      fb.Command.addHand(b, codeOf(HANDS, c.hand));
      fb.Command.addSeconds(b, c.seconds);
      fb.Command.addStrength(b, c.strength);
      break;
    case 'hit':
      fb.Command.addKind(b, CMD_HIT);
      fb.Command.addRequest(b, c.request);
      fb.Command.addSource(b, fb.Vec3.createVec3(b, c.source[0], c.source[1], c.source[2]));
      fb.Command.addDir(b, fb.Vec3.createVec3(b, c.dir[0], c.dir[1], c.dir[2]));
      fb.Command.addSpace(b, codeOf(SPACES, c.space));
      break;
    case 'bindings':
      fb.Command.addKind(b, CMD_BINDINGS);
      break;
    case 'room':
      fb.Command.addKind(b, CMD_ROOM);
      fb.Command.addRequest(b, c.request);
      break;
    case 'preview':
      fb.Command.addKind(b, CMD_PREVIEW);
      fb.Command.addRoom(b, room);
      break;
    case 'commit':
      fb.Command.addKind(b, CMD_COMMIT);
      fb.Command.addRequest(b, c.request);
      break;
    case 'revert':
      fb.Command.addKind(b, CMD_REVERT);
      break;
    case 'eye':
      fb.Command.addKind(b, CMD_EYE);
      fb.Command.addRequest(b, c.request);
      fb.Command.addEye(b, c.eye);
      fb.Command.addBox(b, fb.Box.createBox(b, c.box.left, c.box.top, c.box.right, c.box.bottom));
      fb.Command.addSpace(b, codeOf(SPACES, c.space));
      break;
  }
  return done(b, fb.Command.endCommand(b));
}

// 一条指令的读取(不合格时抛出 BadMessage；外面经 guarded 调用)
function readCommand(bytes: Uint8Array): XrCommand {
  const c = fb.Command.getRootAsCommand(checkedRoot(bytes));
  const unit = (n: number, what: string): number => {
    if (!finite(n) || n < 0) throw new BadMessage(`${what} 不合格`);
    return n;
  };
  switch (c.kind()) {
    case CMD_IMAGE: {
      const width = c.width();
      const height = c.height();
      const pixels = c.pixelsArray();
      if (width < 1 || height < 1 || width > IMAGE_SIDE_MAX || height > IMAGE_SIDE_MAX || !pixels || pixels.length !== width * height * 4) throw new BadMessage('图像不合格');
      return { kind: 'image', name: name(c.name(), '图像的名字'), width, height, pixels: pixels.slice() };
    }
    case CMD_PULSE:
      return { kind: 'pulse', hand: code(HANDS, c.hand(), '手'), action: name(c.name(), '振动动作'), seconds: Math.min(unit(c.seconds(), '振动时长'), 10), strength: Math.min(unit(c.strength(), '振动强度'), 1) };
    case CMD_HIT:
      return { kind: 'hit', request: c.request(), layer: name(c.name(), '悬浮层的键'), source: checkedVec(c.source(), '射线起点'), dir: checkedVec(c.dir(), '射线方向'), space: code(SPACES, c.space(), '空间') };
    case CMD_BINDINGS:
      return { kind: 'bindings', set: name(c.name(), '动作集') };
    case CMD_ROOM:
      return { kind: 'room', request: c.request() };
    case CMD_PREVIEW: {
      const room = readRoom(c.room(), true);
      if (!room) throw new BadMessage('预览的配置不合格');
      return { kind: 'preview', room };
    }
    case CMD_COMMIT:
      return { kind: 'commit', request: c.request() };
    case CMD_REVERT:
      return { kind: 'revert' };
    case CMD_EYE: {
      const bx = c.box();
      const box = { left: bx?.left() ?? 0, top: bx?.top() ?? 0, right: bx?.right() ?? 0, bottom: bx?.bottom() ?? 0 };
      if (box.right <= box.left || box.bottom <= box.top) throw new BadMessage('眼睛图像的区域不合格');
      const eye = c.eye();
      if (eye !== 0 && eye !== 1) throw new BadMessage('眼睛不合格');
      return { kind: 'eye', request: c.request(), eye, box, space: code(SPACES, c.space(), '空间') };
    }
    default:
      throw new BadMessage(`指令种类 ${c.kind()} 不认识`);
  }
}

// 读组件写来的消息：读取中的任何异常都算不合格，说明里保留原因
function guarded<T>(read: (bytes: Uint8Array) => T, bytes: Uint8Array): T {
  try {
    return read(bytes);
  } catch (e) {
    throw e instanceof BadMessage ? e : new BadMessage(`消息读不出来：${errorText(e)}`);
  }
}

// 解码组件写来的期望状态；不合格时抛出 BadMessage
export const decodeDesired = (bytes: Uint8Array): XrDesired => guarded(readDesired, bytes);
// 解码组件写来的一条指令；不合格时抛出 BadMessage
export const decodeCommand = (bytes: Uint8Array): XrCommand => guarded(readCommand, bytes);

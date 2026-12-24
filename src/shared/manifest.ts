// 组件清单 component.json 的校验，和由清单的字段推出的内容：组件的形式、选用记录里的键、提供的和用到的服务名、各语言的文案。

import { TOP_ENTRIES } from './entries.ts';
import type { Locale, Text } from './public/base.ts';
import {
  PANEL_ANCHORS, PANEL_SCALES, PANEL_SPAWNS, PIECE_ANCHORS, type ComponentShape, type Manifest, type Need, type Offer, type PanelDecl, type PanelPiece,
} from './public/manifest.ts';
import { isText, parseConfig, SLUG } from './schema.ts';
import { isObject } from './util.ts';

export { defaultConfig, isVisible } from './schema.ts';

// 由清单的字段定形式：写了 panel 的是面板，写了 slot 的是部件，写了 skin 的是皮肤；没有代码也不提供服务、只在 contributes 里给数据的算数据；
// 有主窗口入口、并且不提供服务或没有别的代码入口的算主窗口页面；其余算服务
export function shapeOf(m: Pick<Manifest, 'panel' | 'slot' | 'skin' | 'contributes' | 'window' | 'main' | 'page' | 'media' | 'provides'>): ComponentShape {
  if (m.panel) return { form: 'panel' };
  if (m.slot !== undefined) return { form: 'part', of: m.slot };
  if (m.skin !== undefined) return { form: 'skin' };
  const coded = m.main !== undefined || m.page !== undefined || m.media !== undefined;
  const provides = providesOf(m).length > 0;
  const given = Object.keys(m.contributes ?? {})[0];
  if (given !== undefined && !coded && !provides && m.window === undefined) return { form: 'data', of: given };
  if (m.window !== undefined && (!provides || !coded)) return { form: 'window' };
  return { form: 'service' };
}

// 选用记录里的键：单选插槽选用的部件、选用的皮肤、同名插槽所属的面板(服务名不含冒号，不会和它们相同)
export const slotKey = (slot: string): string => `slot:${slot}`;
export const SKIN_KEY = 'skin:';
export const ownerKey = (slot: string): string => `panel:${slot}`;

// 只放一个部件的插槽名：这些面板的清单里写了 single 的
export const singleSlots = (panels: readonly Pick<Manifest, 'panel'>[]): Set<string> => new Set(panels.flatMap(m => m.panel?.single ?? []));

// 同类里只用一个的组件在选用记录里的键：皮肤，或挂进单选插槽的部件；别的组件为 null
export function singleKey(m: Pick<Manifest, 'skin' | 'slot'>, single: ReadonlySet<string>): string | null {
  if (m.skin !== undefined) return SKIN_KEY;
  return m.slot !== undefined && single.has(m.slot) ? slotKey(m.slot) : null;
}

export const PANEL_PIECES_MAX = 8;          // 一块面板的切分块数上限
export const PIECE_REACH = 1;               // 一块与所跟随设备的最大距离(米，按每个坐标计)

// 清单最外层认的字段；sdk(适用的程序版本范围)在读包时校验(src/main/components/package.ts 的 loadPackage)
const FIELDS: ReadonlySet<string> = new Set([
  'id', 'name', 'version', 'author', 'license', 'sdk', 'description', 'repository', 'bugs', 'icon', 'enabled', 'accepts',
  'page', 'media', 'panel', 'window', 'main', 'process', 'slot', 'data', 'renderer', 'skin', 'contributes', 'config', 'provides', 'requires',
]);

// 组件提供的服务名，按清单里的次序
export const providesOf = (m: Pick<Manifest, 'provides'>): string[] => Object.keys(m.provides ?? {});

// 组件提供服务 name。服务名可以与对象的内置属性同名(如 constructor)，只认清单里写了的
export const isProviderOf = (m: Pick<Manifest, 'provides'>, name: string): boolean => Object.hasOwn(m.provides ?? {}, name);

// 组件必需的服务名：清单 requires 里没写 optional 的
export const needsOf = (m: Pick<Manifest, 'requires'>): string[] => Object.entries(m.requires ?? {}).flatMap(([name, need]) => (need.optional ? [] : [name]));

// 组件用到的全部服务名：必需的在前，可选的在后
export const wantsOf = (m: Pick<Manifest, 'requires'>): string[] => [...new Set([...needsOf(m), ...Object.keys(m.requires ?? {})])];

// 全部提供者都用的服务名：有组件在清单 requires 里给它写了 every。这类名字在用的提供者均生效，没有选用记录；
// 别的名字同名的提供者里只有一个生效
export const everyServices = (list: readonly Pick<Manifest, 'requires'>[]): Set<string> =>
  new Set(list.flatMap(m => Object.entries(m.requires ?? {}).flatMap(([name, need]) => (need.every ? [name] : []))));

export type ManifestResult = { ok: true; manifest: Manifest } | { ok: false; errors: string[] };

const ID = /^[a-z0-9-]+\.[a-z0-9-]+$/;
export const isComponentId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
export const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
// 清单里写组件包内相对路径的字段
const PATH_KEYS = [...TOP_ENTRIES, 'icon', 'data', 'skin'] as const;

// 网页地址：只认 http / https
export function isWebUrl(u: unknown): u is string {
  if (typeof u !== 'string') return false;
  try {
    const p = new URL(u).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}

// 组件包内的相对路径：不能是绝对路径，不能有 .. 段
export function isInnerPath(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.startsWith('\\') || /^[a-zA-Z]:/.test(p)) return false;
  return p.split(/[\\/]/).every(seg => seg !== '..' && seg !== '');
}

const isServiceName = (v: unknown): v is string => typeof v === 'string' && SLUG.test(v);

export const PANEL_SIDE_MIN = 64;             // 面板页面宽高的范围(CSS 像素)
export const PANEL_SIDE_MAX = 4096;
export const PANEL_TEXELS_MAX = 4_194_304;    // 一块面板的纹理像素数(宽 × 高 × 倍数²)上限
export const PANEL_FPS_MAX = 60;              // 面板帧率上限的最大值
const PANEL_FPS = 30;                         // 没写 fps 时的帧率上限
export const PANEL_METERS_MIN = 0.05;         // 面板宽度的范围(米)
export const PANEL_METERS_MAX = 3;
const PANEL_METERS = 0.5;                     // 没写 meters 时的默认宽度(米)
const PANEL_ZOOM_MIN = 0.1;                   // 没写 minMeters、maxMeters 时用户能缩放到的范围(米)；默认宽度在这个范围外时范围放到默认宽度
const PANEL_ZOOM_MAX = 2;

const isPanelSide = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= PANEL_SIDE_MIN && v <= PANEL_SIDE_MAX;
const isPanelMeters = (v: unknown): v is number => typeof v === 'number' && v >= PANEL_METERS_MIN && v <= PANEL_METERS_MAX;

// provides：提供的服务，每个服务名下是接口的版本(version)，没有声明版本时为 {}；没写时为空。
// 版本号的写法在读包时校验(src/main/components/package.ts)
function parseProvides(raw: unknown, errors: string[]): Record<string, Offer> {
  if (raw === undefined) return {};
  const isOffer = (v: unknown): v is Offer => isObject(v) && Object.entries(v).every(([key, value]) => key === 'version' && typeof value === 'string');
  if (isObject(raw) && Object.keys(raw).every(isServiceName) && Object.values(raw).every(isOffer)) return raw as Record<string, Offer>;
  errors.push('provides 应为 { 服务名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "version"(服务接口的版本，如 "1.0.0")');
  return {};
}

// requires：用到的服务，每个服务名下是写了的标记(optional、every)和接受的版本范围(version)，均未写时为 {}；没写时为空。
// 范围的写法在读包时校验(src/main/components/package.ts)
function parseRequires(raw: unknown, errors: string[]): Record<string, Need> {
  if (raw === undefined) return {};
  const isNeed = (v: unknown): v is Need => isObject(v) && Object.entries(v).every(([key, value]) => (
    key === 'version' ? typeof value === 'string' : (key === 'optional' || key === 'every') && value === true
  ));
  if (!isObject(raw) || !Object.keys(raw).every(isServiceName) || !Object.values(raw).every(isNeed)) {
    errors.push('requires 应为 { 服务名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "optional": true(没有提供者也能工作)、"every": true(全部提供者都用)和 "version"(接受的版本范围，如 "^1.2.0")');
    return {};
  }
  const requires = raw as Record<string, Need>;
  for (const [name, need] of Object.entries(requires)) {
    if (need.every && need.version !== undefined) errors.push(`requires 中 ${name} 的 every 与 version 不能同时声明`);
  }
  return requires;
}

// panel：组件提供的面板。没写时为 undefined；填写的值不合格时一律记录错误，不自动修正为合格值
export function parsePanel(raw: unknown, errors: string[]): PanelDecl | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) {
    errors.push('panel 应为对象');
    return undefined;
  }
  const given = (key: string): boolean => raw[key] !== undefined;
  // 记一条错误，给出 undefined
  const bad = (message: string): undefined => void errors.push(message);
  // 开关：没写用 fallback，写了不是 true / false 时为 undefined
  const flag = (key: string, fallback: boolean): boolean | undefined => {
    const v = raw[key];
    return v === undefined ? fallback : typeof v === 'boolean' ? v : bad(`panel.${key} 应为 true / false`);
  };

  const { page, width, height } = raw;
  if (!isInnerPath(page)) bad('panel.page 应为组件包内的相对路径');
  const sized = isPanelSide(width) && isPanelSide(height);
  if (!sized) bad(`panel.width 和 panel.height 应为 ${PANEL_SIDE_MIN}–${PANEL_SIDE_MAX} 的整数`);
  const scale = given('scale') ? PANEL_SCALES.find(x => x === raw['scale']) ?? bad(`panel.scale 只能是 ${PANEL_SCALES.join('、')}`) : 1;
  const fits = sized && scale !== undefined && width * height * scale * scale <= PANEL_TEXELS_MAX;
  if (sized && scale !== undefined && !fits) bad(`panel 的纹理(宽 × 高 × scale²)不能超过 ${PANEL_TEXELS_MAX} 像素`);
  const fps = given('fps') ? raw['fps'] : PANEL_FPS;
  const fpsOk = typeof fps === 'number' && Number.isInteger(fps) && fps >= 1 && fps <= PANEL_FPS_MAX;
  if (!fpsOk) bad(`panel.fps 应为 1–${PANEL_FPS_MAX} 的整数`);
  const meters = given('meters') ? raw['meters'] : PANEL_METERS;
  const around = isPanelMeters(meters) ? meters : PANEL_METERS;
  const minMeters = given('minMeters') ? raw['minMeters'] : Math.min(PANEL_ZOOM_MIN, around);
  const maxMeters = given('maxMeters') ? raw['maxMeters'] : Math.max(PANEL_ZOOM_MAX, around);
  const ranged = isPanelMeters(meters) && isPanelMeters(minMeters) && isPanelMeters(maxMeters) && minMeters <= meters && meters <= maxMeters;
  if (!ranged) bad(`panel.minMeters ≤ panel.meters ≤ panel.maxMeters，都在 ${PANEL_METERS_MIN}–${PANEL_METERS_MAX} 米`);
  const anchor = given('anchor') ? PANEL_ANCHORS.find(x => x === raw['anchor']) ?? bad(`panel.anchor 只能是 ${PANEL_ANCHORS.join(' / ')}`) : 'world';
  const spawn = given('spawn') ? PANEL_SPAWNS.find(x => x === raw['spawn']) ?? bad(`panel.spawn 只能是 ${PANEL_SPAWNS.join(' / ')}`) : 'front';
  const glance = flag('glance', anchor === 'left' || anchor === 'right');
  const keep = flag('keep', false);
  const sound = flag('sound', false);
  const focusable = flag('focusable', true);
  // 插槽：{ 插槽名: {} }，只放一个部件的写 "single": true，"name" 是给它起的名字
  const slots = given('slots') ? raw['slots'] : {};
  const isSlot = (d: unknown): d is Record<string, unknown> => isObject(d) && Object.keys(d).every(k => k === 'single' || k === 'name')
    && (d['single'] === undefined || d['single'] === true) && (d['name'] === undefined || isText(d['name']));
  const slotted = isObject(slots) && Object.entries(slots).every(([name, d]) => isServiceName(name) && isSlot(d));
  if (!slotted) bad('panel.slots 应为 { 插槽名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "single": true(仅放一个部件)和 "name"(插槽名称)');

  const pieces = given('pieces') ? parsePieces(raw['pieces'], sized ? { width, height } : null) : [];
  if (!pieces) bad(`panel.pieces 应为 1–${PANEL_PIECES_MAX} 块的数组，每块为 { rect: [左, 上, 宽, 高](位于页面内), anchor: ${PIECE_ANCHORS.join(' / ')}, at: [x, y, z](各在 ±${PIECE_REACH} 米以内), meters: ${PANEL_METERS_MIN}–${PANEL_METERS_MAX} }`);

  if (!isInnerPath(page) || !fits || !fpsOk || !ranged || !anchor || !spawn || !slotted || !pieces) return undefined;
  if (glance === undefined || keep === undefined || sound === undefined || focusable === undefined) return undefined;
  const list = Object.keys(slots);
  const single = list.filter(slot => isObject(slots[slot]) && slots[slot]['single'] === true);
  const names: Record<string, Text> = {};
  for (const slot of list) {
    const d = slots[slot];
    if (isObject(d) && isText(d['name'])) names[slot] = d['name'];
  }
  return { page, width, height, scale, fps, meters, minMeters, maxMeters, anchor, spawn, glance, keep, sound, focusable, slots: list, single, names, pieces };
}

// panel.pieces：页面切成的各块；page 是页面的宽高(宽高不合格时为 null，不检查范围)。格式无效时为 null
function parsePieces(raw: unknown, page: { width: number; height: number } | null): PanelPiece[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > PANEL_PIECES_MAX) return null;
  const list: PanelPiece[] = [];
  for (const item of raw as unknown[]) {
    if (!isObject(item) || Object.keys(item).some(k => !['rect', 'anchor', 'at', 'meters'].includes(k))) return null;
    const { rect, anchor, at, meters } = item;
    const side = PIECE_ANCHORS.find(a => a === anchor);
    if (!side || !isPanelMeters(meters)) return null;
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(v => typeof v === 'number' && Number.isInteger(v))) return null;
    const [x, y, w, h] = rect as number[];
    if (x === undefined || y === undefined || w === undefined || h === undefined || x < 0 || y < 0 || w < 1 || h < 1) return null;
    if (page && (x + w > page.width || y + h > page.height)) return null;
    if (!Array.isArray(at) || at.length !== 3 || !at.every(v => typeof v === 'number' && Math.abs(v) <= PIECE_REACH)) return null;
    const [ax, ay, az] = at as number[];
    if (ax === undefined || ay === undefined || az === undefined) return null;
    list.push({ rect: [x, y, w, h], anchor: side, at: [ax, ay, az], meters });
  }
  return list;
}

// 校验 component.json 的内容
export function parseManifest(raw: unknown): ManifestResult {
  if (!isObject(raw)) return { ok: false, errors: ['component.json 不是对象'] };
  const errors: string[] = [];
  // 记一条错误；placeholder 仅用于满足类型要求，有错误时不会组装清单
  const bad = <T>(message: string, placeholder: T): T => {
    errors.push(message);
    return placeholder;
  };
  const has = (key: string): boolean => raw[key] !== undefined;
  for (const key of Object.keys(raw)) if (!FIELDS.has(key)) errors.push(`未知字段 ${key}`);

  const id = isComponentId(raw['id']) ? raw['id'] : bad('id 应为「作者.名字」格式，仅可使用小写字母、数字和 -', '');
  const name = isText(raw['name']) ? raw['name'] : bad('name 缺失或格式无效', '');
  const version = typeof raw['version'] === 'string' && SEMVER.test(raw['version']) ? raw['version'] : bad('version 应为 x.y.z 格式', '');
  const author = typeof raw['author'] === 'string' && raw['author'] ? raw['author'] : bad('author 缺少', '');
  const license = typeof raw['license'] === 'string' && raw['license'] ? raw['license'] : bad('license 缺少', '');
  const { description, repository, bugs, enabled } = raw;
  if (description !== undefined && !isText(description)) errors.push('description 格式无效');

  const provides = parseProvides(raw['provides'], errors);
  const offers = providesOf({ provides }).length > 0;   // 提供服务
  const requires = parseRequires(raw['requires'], errors);
  if (repository !== undefined && !isWebUrl(repository)) errors.push('repository 应为 http / https 地址');
  if (bugs !== undefined && !isWebUrl(bugs)) errors.push('bugs 应为 http / https 地址');
  if (enabled !== undefined && typeof enabled !== 'boolean') errors.push('enabled 应为 true / false');

  // 入口和文件
  const proc = raw['process'];
  if (proc !== undefined && !isServiceName(proc)) errors.push('process 应为 own 或进程名(小写字母、数字和 -)');
  if (proc !== undefined && !has('main')) errors.push('process 须与 main 入口同时声明');
  const paths: Partial<Record<typeof PATH_KEYS[number], string>> = {};
  for (const key of PATH_KEYS) {
    const p = raw[key];
    if (isInnerPath(p)) paths[key] = p;
    else if (p !== undefined) errors.push(`${key} 应为组件包内的相对路径`);
  }

  // 各类别的必需项
  // 部件：slot 是它挂进的插槽，要有页面代码或数据；面板页面里的代码要么是部件，要么提供服务
  const slot = raw['slot'];
  if (slot !== undefined && !isServiceName(slot)) errors.push('slot 应为插槽名(小写字母、数字和 -)');
  if (slot !== undefined && !has('page') && !has('data')) errors.push('声明 slot 的组件须提供 page 入口或 data 数据文件');
  if (slot === undefined && has('data')) errors.push('data 须与 slot 同时声明');
  if (slot !== undefined && has('skin')) errors.push('皮肤不挂载到插槽，skin 与 slot 不能同时声明');
  if (slot === undefined && has('page') && !offers) errors.push('page 为面板页面代码：须与 slot 同时声明(部件)，或清单声明 provides(在面板页面中提供服务)；主窗口代码应声明于 window');
  // 没有页面代码的部件：数据交给 requires 里必需的一个服务来画
  const renderer = raw['renderer'];
  if (has('data') !== has('renderer')) errors.push('data 与 renderer 须同时声明');
  else if (has('data') && has('page')) errors.push('data 为无页面代码部件的数据，不能与 page 同时声明');
  else if (renderer !== undefined && !(isServiceName(renderer) && needsOf({ requires }).includes(renderer))) errors.push('renderer 应为清单 requires 中声明的必需服务名');
  const contributes = raw['contributes'];
  if (contributes !== undefined && !(isObject(contributes) && Object.keys(contributes).every(isServiceName))) errors.push('contributes 应为 { 服务名: 数据 }');
  else if (Object.keys(contributes ?? {}).some(name => !Object.hasOwn(requires, name))) errors.push('contributes 中的服务名须同时写在 requires 中');
  // 别的组件给本组件提供的服务的数据叫什么
  const accepts = raw['accepts'];
  const named = isObject(accepts) && Object.entries(accepts).every(([service, text]) => isProviderOf({ provides }, service) && isText(text));
  if (accepts !== undefined && !named) errors.push('accepts 应为 { 服务名: 名字 }，且服务名须在清单的 provides 中');
  const panel = parsePanel(raw['panel'], errors);
  // 清单须至少包含以下一项：面板、部件、皮肤、给服务的数据、代码入口、提供的服务或设置
  const CONTENT = ['panel', 'slot', 'skin', 'contributes', 'page', 'media', 'window', 'main', 'provides', 'config'];
  if (!CONTENT.some(has)) errors.push(`清单无有效内容：${CONTENT.join('、')} 至少须声明一项`);

  const { settings, sections } = parseConfig(raw['config'], errors);
  const exposed = settings.find(d => d.expose);
  if (exposed && !offers) errors.push(`config 中的 ${exposed.key} 声明了 expose，清单须声明 provides`);
  if (errors.length) return { ok: false, errors };

  const manifest: Manifest = { id, name, version, author, license, settings, sections, enabled: enabled !== false };
  if (isObject(accepts) && named) manifest.accepts = accepts as Record<string, Text>;
  if (isText(description)) manifest.description = description;
  if (isWebUrl(repository)) manifest.repository = repository;
  if (isWebUrl(bugs)) manifest.bugs = bugs;
  if (offers) manifest.provides = provides;
  if (Object.keys(requires).length) manifest.requires = requires;
  if (paths.page !== undefined) manifest.page = paths.page;
  if (paths.media !== undefined) manifest.media = paths.media;
  if (paths.window !== undefined) manifest.window = paths.window;
  if (paths.main !== undefined) manifest.main = paths.main;
  if (isServiceName(proc)) manifest.process = proc;
  if (paths.icon !== undefined) manifest.icon = paths.icon;
  if (panel) manifest.panel = panel;
  if (isServiceName(slot)) manifest.slot = slot;
  if (paths.data !== undefined && isServiceName(renderer)) Object.assign(manifest, { data: paths.data, renderer });
  if (paths.skin !== undefined) manifest.skin = paths.skin;
  if (isObject(contributes)) manifest.contributes = contributes;
  return { ok: true, manifest };
}

// 按界面语言取文案：没有这个语言时依次用简体中文、英文、第一个
export function textOf(text: Text, locale: Locale): string {
  if (typeof text === 'string') return text;
  return text[locale] ?? text['zh-Hans'] ?? text.en ?? Object.values(text)[0] ?? '';
}

// 组件清单 component.json：类型和校验。主进程读清单、页面显示名字都用这里的类型。

import type { Locale } from './types.ts';
import { TOP_ENTRIES } from './entries.ts';
import { isText, KEY, parseConfig, SLUG, type ConfigSection, type SettingDef, type Text } from './schema.ts';
import { isObject } from './util.ts';

export { defaultConfig, isVisible, type ConfigSection, type SettingDef, type Text } from './schema.ts';

// 组件的形式，界面上当类别显示，由清单写了哪些字段定：面板、挂进插槽的部件、皮肤、只给某个服务数据的、主窗口页面、服务
export const COMPONENT_FORMS = ['panel', 'part', 'skin', 'data', 'window', 'service'] as const;
export type ComponentForm = typeof COMPONENT_FORMS[number];

// 组件的形式；of 是部件挂进的插槽名、数据给的服务名
export interface ComponentShape {
  form: ComponentForm;
  of?: string;
}

// 由清单的字段定形式：写了 panel 的是面板，写了 slot 的是部件，写了 skin 的是皮肤；没有代码也不提供服务、只在 contributes 里给数据的算数据；
// 有主窗口入口、并且不提供服务或没有别的代码入口的算主窗口页面；其余算服务
export function shapeOf(m: Pick<Manifest, 'panel' | 'slot' | 'skin' | 'contributes' | 'window' | 'main' | 'page' | 'media' | 'provides'>): ComponentShape {
  if (m.panel) return { form: 'panel' };
  if (m.slot !== undefined) return { form: 'part', of: m.slot };
  if (m.skin !== undefined) return { form: 'skin' };
  const coded = m.main !== undefined || m.page !== undefined || m.media !== undefined;
  const provides = (m.provides?.length ?? 0) > 0;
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

// 面板第一次出现时附着在哪：固定于空间、附着于头显、附着于左手、附着于右手
export const PANEL_ANCHORS = ['world', 'head', 'left', 'right'] as const;
export type PanelAnchor = typeof PANEL_ANCHORS[number];

// 面板第一次出现的位置：正前方、前下方、右前方
export const PANEL_SPAWNS = ['front', 'low', 'side'] as const;
export type PanelSpawn = typeof PANEL_SPAWNS[number];

// 面板的纹理倍数：纹理像素 = 页面像素 × 倍数
export const PANEL_SCALES = [1, 1.5, 2] as const;
export type PanelScale = typeof PANEL_SCALES[number];

// 切成几块显示的面板里一块所跟随的设备：头显、左手、右手
export const PIECE_ANCHORS = ['head', 'left', 'right'] as const;
export type PieceAnchor = typeof PIECE_ANCHORS[number];

// 切成几块显示的面板的一块：显示方将页面切分为若干块，各块跟随一个设备，正面朝向眼睛
export interface PanelPiece {
  rect: [number, number, number, number];   // 页面上的范围：左、上、宽、高(CSS 像素)
  anchor: PieceAnchor;                      // 跟随的设备
  at: [number, number, number];             // 中心在该设备坐标系中的位置(米；X 向右、Y 向上、Z 向后)
  meters: number;                           // 宽度(米)
}

export const PANEL_PIECES_MAX = 8;          // 一块面板的切分块数上限
export const PIECE_REACH = 1;               // 一块与所跟随设备的最大距离(米，按每个坐标计)

// 组件提供的一块面板(清单的 panel 字段，已补默认值)
export interface PanelDecl {
  page: string;               // 根组件入口(ES 模块)，组件包内的相对路径
  width: number;              // 页面宽高(CSS 像素)
  height: number;
  scale: PanelScale;          // 纹理倍数
  fps: number;                // 帧率上限
  meters: number;             // 默认宽度(米)
  minMeters: number;          // 用户能缩放到的宽度范围(米)
  maxMeters: number;
  anchor: PanelAnchor;
  spawn: PanelSpawn;
  glance: boolean;            // 附着在手上时只在正面朝向眼睛时显示
  keep: boolean;              // 收起后页面不关
  sound: boolean;            // 页面出声(按键音)
  focusable: boolean;         // 桌面窗口可以取得键盘焦点；为假的窗口点它不改变桌面的前台，始终在别的窗口上面、不能最小化
  slots: string[];            // 根组件有哪些插槽(名字)
  single: string[];           // slots 里只放一个部件的那些插槽(清单里写 { "single": true })
  names: Record<string, Text>;   // 起了名字的插槽：插槽名 → 名字(界面上当挂进它的部件的类别)
  pieces: PanelPiece[];       // 页面切成的各块：声明了的面板不在平常显示的面板里，何时显示由显示方定；未声明时为空数组
}

// 清单最外层认的字段
const FIELDS: ReadonlySet<string> = new Set([
  'id', 'name', 'version', 'author', 'license', 'description', 'repository', 'bugs', 'icon', 'enabled', 'accepts',
  'page', 'media', 'panel', 'window', 'main', 'process', 'slot', 'data', 'renderer', 'skin', 'contributes', 'config', 'usage', 'dashboard', 'provides', 'requires',
]);

// 对一个服务的依赖：默认为必需，没有提供者时组件不加载；optional 表示没有提供者也能工作
export interface Need {
  optional?: true;
}

// 组件必需的服务名：清单 requires 里没写 optional 的
export const needsOf = (m: Pick<Manifest, 'requires'>): string[] => Object.entries(m.requires ?? {}).flatMap(([name, need]) => (need.optional ? [] : [name]));

// 组件用到的全部服务名：必需的在前，可选的在后
export const wantsOf = (m: Pick<Manifest, 'requires'>): string[] => [...new Set([...needsOf(m), ...Object.keys(m.requires ?? {})])];

export interface Manifest {
  id: string;
  name: Text;
  version: string;
  author: string;
  license: string;
  description?: Text;
  repository?: string;                            // 存储库地址(http / https)
  bugs?: string;                                  // 问题反馈地址(http / https)
  page?: string;                                  // 面板页面里的代码的入口(ES 模块)，组件包内的相对路径
  media?: string;                                 // 媒体页面入口：运行于隐藏的媒体页面中(播放声音、使用麦克风)
  panel?: PanelDecl;                              // 提供的面板(panel 组件必须写，别的类别也能写)
  window?: string;                                // 主窗口入口：登记页面、给主窗口提供服务、往插槽放内容
  main?: string;                                  // 主进程入口
  process?: string;                               // main 运行的进程：own = 独立进程；其他名称 = 填写同一名称的组件共用一个进程；未填写 = 运行于公共进程
  icon?: string;                                  // 图标(svg)，组件包内的相对路径
  slot?: string;                                  // 部件：挂进面板清单 panel.slots 里这个名字的插槽，要有 page 或 data
  data?: string;                                  // 没有页面代码的部件的数据(JSON)，组件包内的相对路径；由 renderer 这个服务来画
  renderer?: string;                              // 画 data 的服务名(清单 requires 里必需的)
  skin?: string;                                  // 皮肤 css，组件包内的相对路径
  contributes?: Record<string, unknown>;          // 给服务的数据：服务名 → 数据(格式由提供那个服务的组件校验)；服务名要写在 requires 里
  accepts?: Record<string, Text>;                 // 别的组件在 contributes 里给本组件提供的服务的数据叫什么：服务名 → 名字(界面上当那些组件的类别)
  settings: SettingDef[];                         // config 里的全部设置项
  sections: ConfigSection[];                      // 设置的分节
  enabled: boolean;                               // 安装后默认启用；false 表示默认停用，需在组件页启用
  usage?: UsageDecl;                              // 记用量的组件：币种和用量单位
  dashboard?: DashboardCard;                      // 仪表盘上的快捷设置卡
  provides?: string[];                            // 提供的服务名；布局组件写的是给语言组件依赖的布局名
  requires?: Record<string, Need>;                // 用到的服务：服务名 → 是否必需；页面中的组件声明后方可访问该远程服务
}

// 仪表盘上的快捷设置卡：组件关着时也显示(开关在卡片上)
export interface DashboardCard {
  title: Text;
  keys: string[];             // 卡片上列出的配置项
  area: 'left' | 'right';     // 放在哪一列
  order: number;              // 同列从小到大，和插槽 dashboard 里的卡片一起排
  toggle?: Text;              // 标题旁放组件的开关，这是开关的说明
  link: boolean;              // 标题旁放「前往设置」
  grow: boolean;              // 撑满所在列的剩余高度
}

// 用量的币种和各用量的单位名(calls 是宿主自动记的次数)
export interface UsageDecl {
  currency: string;
  units: Record<string, Text>;
}

export type ManifestResult = { ok: true; manifest: Manifest } | { ok: false; errors: string[] };

const ID = /^[a-z0-9-]+\.[a-z0-9-]+$/;
export const isComponentId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
export const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CURRENCY = /^[A-Z]{3}$/;   // 币种代码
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
const isUnits = (v: unknown): v is Record<string, Text> => isObject(v) && Object.entries(v).every(([k, name]) => KEY.test(k) && isText(name));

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

// provides：服务名数组，重复的只留一个；没写时为 undefined
function parseProvides(raw: unknown, errors: string[]): string[] | undefined {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw) && raw.every(isServiceName)) return [...new Set(raw)];
  errors.push('provides 应为服务名数组(小写字母、数字和 -)');
  return undefined;
}

// requires：用到的服务，每个服务名下是 {} 或 { "optional": true }；没写时为空
function parseRequires(raw: unknown, errors: string[]): Record<string, Need> {
  if (raw === undefined) return {};
  const isNeed = (v: unknown): v is Need => isObject(v) && Object.entries(v).every(([key, on]) => key === 'optional' && on === true);
  if (isObject(raw) && Object.keys(raw).every(isServiceName) && Object.values(raw).every(isNeed)) return raw as Record<string, Need>;
  errors.push('requires 应为 { 服务名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "optional": true(没有提供者也能工作)');
  return {};
}

// usage：币种和各用量的单位名；没写时为 undefined
function parseUsage(raw: unknown, errors: string[]): UsageDecl | undefined {
  if (raw === undefined) return undefined;
  if (isObject(raw) && typeof raw['currency'] === 'string' && CURRENCY.test(raw['currency']) && isUnits(raw['units'])) {
    return { currency: raw['currency'], units: raw['units'] };
  }
  errors.push('usage 应为 { currency: 三个大写字母, units: { 用量名: 文案 } }');
  return undefined;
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

// dashboard：仪表盘卡片，keys 应为 config 中的设置项；格式无效时为 null
function readDashboard(raw: unknown, settings: readonly SettingDef[]): DashboardCard | null {
  if (!isObject(raw)) return null;
  const { title, keys, toggle, link, grow } = raw;
  const area = raw['area'] ?? 'left';
  const order = raw['order'] ?? 0;
  const isSettingKey = (k: unknown): k is string => typeof k === 'string' && settings.some(d => d.key === k);
  if (!isText(title) || !Array.isArray(keys) || !keys.every(isSettingKey)) return null;
  if ((area !== 'left' && area !== 'right') || typeof order !== 'number' || !Number.isFinite(order)) return null;
  if ((toggle !== undefined && !isText(toggle)) || (link !== undefined && typeof link !== 'boolean') || (grow !== undefined && typeof grow !== 'boolean')) return null;
  const card: DashboardCard = { title, keys, area, order, link: link === true, grow: grow === true };
  if (isText(toggle)) card.toggle = toggle;
  return card;
}

function parseDashboard(raw: unknown, settings: readonly SettingDef[], errors: string[]): DashboardCard | undefined {
  if (raw === undefined) return undefined;
  const card = readDashboard(raw, settings);
  if (!card) errors.push('dashboard 应为 { title, keys: [config 中的键], area?: left / right, order?, toggle?, link?, grow? }');
  return card ?? undefined;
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
  const requires = parseRequires(raw['requires'], errors);
  if (repository !== undefined && !isWebUrl(repository)) errors.push('repository 应为 http / https 地址');
  if (bugs !== undefined && !isWebUrl(bugs)) errors.push('bugs 应为 http / https 地址');
  if (enabled !== undefined && typeof enabled !== 'boolean') errors.push('enabled 应为 true / false');
  const usage = parseUsage(raw['usage'], errors);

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
  if (slot === undefined && has('page') && !provides?.length) errors.push('page 为面板页面代码：须与 slot 同时声明(部件)，或清单声明 provides(在面板页面中提供服务)；主窗口代码应声明于 window');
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
  const named = isObject(accepts) && Object.entries(accepts).every(([service, text]) => provides?.includes(service) === true && isText(text));
  if (accepts !== undefined && !named) errors.push('accepts 应为 { 服务名: 名字 }，且服务名须在清单的 provides 中');
  const panel = parsePanel(raw['panel'], errors);
  // 清单须至少包含以下一项：面板、部件、皮肤、给服务的数据、代码入口、提供的服务或设置
  const CONTENT = ['panel', 'slot', 'skin', 'contributes', 'page', 'media', 'window', 'main', 'provides', 'config'];
  if (!CONTENT.some(has)) errors.push(`清单无有效内容：${CONTENT.join('、')} 至少须声明一项`);

  const { settings, sections } = parseConfig(raw['config'], errors);
  const exposed = settings.find(d => d.expose);
  if (exposed && !provides?.length) errors.push(`config 中的 ${exposed.key} 声明了 expose，清单须声明 provides`);
  const dashboard = parseDashboard(raw['dashboard'], settings, errors);
  if (errors.length) return { ok: false, errors };

  const manifest: Manifest = { id, name, version, author, license, settings, sections, enabled: enabled !== false };
  if (isObject(accepts) && named) manifest.accepts = accepts as Record<string, Text>;
  if (isText(description)) manifest.description = description;
  if (isWebUrl(repository)) manifest.repository = repository;
  if (isWebUrl(bugs)) manifest.bugs = bugs;
  if (provides) manifest.provides = provides;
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
  if (usage) manifest.usage = usage;
  if (dashboard) manifest.dashboard = dashboard;
  return { ok: true, manifest };
}

// 按界面语言取文案：没有这个语言时依次用简体中文、英文、第一个
export function textOf(text: Text, locale: Locale): string {
  if (typeof text === 'string') return text;
  return text[locale] ?? text['zh-Hans'] ?? text.en ?? Object.values(text)[0] ?? '';
}

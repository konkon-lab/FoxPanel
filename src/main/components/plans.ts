// 各运行环境的计划：按在用与生效的判定(见 active.ts)给出组件进程、面板页面、媒体页面、画布页面、主窗口各要加载的内容，
// 以及应用信息里的组件一栏、面板目录、VR 运行时的动作声明。
// 入口文件的修改时间、画布入口和动作声明是否存在，在取用计划时读文件。

import fs from 'node:fs';
import path from 'node:path';
import { isInnerPath, needsOf, providesOf } from '../../shared/manifest.ts';
import type { ComponentSettings } from '../../shared/public/components.ts';
import type { CodeComponent } from '../../shared/public/fox.ts';
import type { AppInfo, PanelInfo } from '../../shared/public/main.ts';
import type { Manifest, Need, SettingDef } from '../../shared/public/manifest.ts';
import type { CanvasPlan, MediaPlan, PageComponent, PanelPlan } from '../../shared/types.ts';
import type { XrFragment } from '../../shared/xr-thread.ts';
import { insideDir } from '../paths.ts';
import { inOrder, type Active } from './active.ts';
import type { Installed } from './package.ts';
import { configOf, secretKey, sortByOrder } from './settings.ts';

// 一个 secret 设置项：设置的 key 和它在 SecretStore 里的位置
export interface SecretRef {
  key: string;
  at: [string, string];
}

// 一份设置：config 不含 secret，secrets 列出要填进 config 的
export interface SettingsPart {
  config: Record<string, unknown>;
  secrets: SecretRef[];
}

// 组件进程要加载的一个组件：config、secrets 是它自己的设置，
// exposed 是清单 requires 的服务交出的设置(服务名 → 对应的设置；生效的提供者一项都没写 expose 的服务名不在里面)
export interface MainComponent extends SettingsPart {
  id: string;
  file: string;      // main 入口的绝对路径
  mtime: number;     // 入口文件的修改时间(毫秒)，读不到时 0
  group: string;     // 所在进程的键：空串表示共用进程，清单写 process: "own" 的为组件 id，指定了进程名的为该进程名
  requires: Record<string, Need>;   // 清单里的 requires，没写时为空
  exposed: Record<string, SettingsPart>;
}

const XR_ACTIONS = path.join('vr', 'actions.json');   // 组件包里的动作声明

// 组件里一个文件(包内路径)的 fox:// 地址
export const componentUrl = (id: string, file: string): string => `fox://component/${id}/${file.split(path.sep).join('/')}`;

// 文件的修改时间(毫秒)；读不到时 0
const mtimeOf = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};

// 页面要加载的一个组件里和入口无关的部分
const pageEntry = (m: Manifest, a: Active): Pick<CodeComponent, 'id' | 'name' | 'config'> =>
  ({ id: m.id, name: m.name, config: { ...configOf(m, a.settings), ...a.pickValues(m) } });

// 组件里一个入口文件的地址，带文件的修改时间(毫秒)：文件变化时地址随之变化
const entryUrl = (c: Installed, file: string): string => `${componentUrl(c.manifest.id, file)}?t=${Math.trunc(mtimeOf(path.join(c.dir, file)))}`;

// 面板页面、媒体页面、画布页面要加载的一个带入口的组件
function codeEntry(c: Installed, file: string, a: Active): CodeComponent {
  const m = c.manifest;
  return { ...pageEntry(m, a), ...(m.icon ? { icon: componentUrl(m.id, m.icon) } : {}), url: entryUrl(c, file) };
}

// 组件 id 的设置项 defs 里的 secret
export const secretsOf = (id: string, defs: readonly SettingDef[]): SecretRef[] =>
  defs.flatMap(d => (d.type === 'secret' ? [{ key: d.key, at: secretKey(id, d) }] : []));

// 组件的设置里 defs 这几项
function partOf(m: Manifest, s: ComponentSettings, defs: readonly SettingDef[]): SettingsPart {
  const all = configOf(m, s);
  return { config: Object.fromEntries(defs.flatMap(d => (d.type === 'secret' ? [] : [[d.key, all[d.key]]]))), secrets: secretsOf(m.id, defs) };
}

// 应用信息里的组件一栏：装着的全部组件，按设置顺序
export function appComponents(a: Active): AppInfo['components'] {
  const s = a.settings;
  return sortByOrder(a.all, s.order).map(({ dir, manifest: m }) => ({
    id: m.id, name: m.name, dir, manifest: m, on: !s.off.includes(m.id), active: a.has(m.id),
    serves: providesOf(m).filter(name => a.effective(name).some(c => c.manifest.id === m.id)),
  }));
}

// 组件进程要加载的组件：在用的、有 main 入口的(设置不含 secret，由调用方填)；mtime 是入口文件的修改时间。
// exposed：必需的每个服务名(见 needsOf)下，生效的提供者写了 expose 的设置项；它一项都没写时没有这个服务名
export function mainComponents(a: Active): MainComponent[] {
  return a.list.flatMap(({ dir, manifest: m }): MainComponent[] => {
    if (!m.main) return [];
    const file = path.join(dir, m.main);
    const exposed: Record<string, SettingsPart> = {};
    for (const name of needsOf(m)) {
      const p = a.serving(name)?.manifest;
      const defs = p?.settings.filter(d => d.expose) ?? [];
      if (p && defs.length) exposed[name] = partOf(p, a.settings, defs);
    }
    const own = partOf(m, a.settings, m.settings);
    return [{
      id: m.id, file, mtime: mtimeOf(file), group: m.process === 'own' ? m.id : m.process ?? '',
      requires: m.requires ?? {}, config: { ...own.config, ...a.pickValues(m) }, secrets: own.secrets, exposed,
    }];
  });
}

// 这些组件要用的服务，沿提供者的 requires 逐层取，其中有页面入口的提供者，按组件顺序。
// 每个服务名取生效的提供者。部件(清单写了 slot)的页面代码只在所属面板的插槽里加载：不作为服务带进页面，也不沿它的 requires 往下取
function pageServices(users: readonly Installed[], a: Active): CodeComponent[] {
  const names = users.flatMap(c => needsOf(c.manifest));
  const seen = new Set<string>();
  const found = new Set<Installed>();
  for (let name = names.shift(); name !== undefined; name = names.shift()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const p = a.serving(name);
    if (!p || p.manifest.slot !== undefined) continue;
    found.add(p);
    names.push(...needsOf(p.manifest));
  }
  return a.list.flatMap(c => (found.has(c) && c.manifest.page !== undefined ? [codeEntry(c, c.manifest.page, a)] : []));
}

// 面板目录：在用的组件声明的面板，按组件顺序
export function panelInfos(a: Active): PanelInfo[] {
  return a.list.flatMap(({ manifest: m }): PanelInfo[] => {
    if (!m.panel) return [];
    const { width, height, scale, fps, meters, minMeters, maxMeters, anchor, spawn, glance, keep, pieces } = m.panel;
    return [{
      id: m.id, name: m.name, ...(m.icon ? { icon: componentUrl(m.id, m.icon) } : {}),
      width, height, scale, fps, meters, minMeters, maxMeters, anchor, spawn, glance, keep, pieces,
    }];
  });
}

// 各块面板页面需加载的内容，按组件顺序。根 = 清单的 panel.page；各插槽的部件 = 在用的、清单 slot 等于插槽名的组件
// (有页面入口的，或只有数据、交由服务绘制的)，几块面板写了同一个插槽名时仅归属选用的面板(见 Active.owners)，别的面板的这个插槽是空的
export function panelPlans(a: Active): PanelPlan[] {
  const skin = a.list.find(c => c.manifest.skin !== undefined);
  const skinUrl = skin?.manifest.skin ? entryUrl(skin, skin.manifest.skin) : null;
  const owners = a.owners();
  return a.list.flatMap((c): PanelPlan[] => {
    const panel = c.manifest.panel;
    if (!panel) return [];
    const users = [c];
    const parts: Record<string, PageComponent[]> = {};
    for (const slot of panel.slots) {
      parts[slot] = (owners.get(slot) === c ? a.list : []).flatMap((x): PageComponent[] => {
        if (x.manifest.slot !== slot) return [];
        if (x.manifest.page) {
          users.push(x);
          return [codeEntry(x, x.manifest.page, a)];
        }
        if (x.data === undefined || x.manifest.renderer === undefined) return [];
        users.push(x);
        return [{ ...pageEntry(x.manifest, a), ...(x.manifest.icon ? { icon: componentUrl(x.manifest.id, x.manifest.icon) } : {}), data: x.data, renderer: x.manifest.renderer }];
      });
    }
    const services = pageServices(users, a);
    return [{
      kind: 'panel', id: c.manifest.id, root: codeEntry(c, panel.page, a), parts, services,
      remotes: a.remotesOf([...users.map(x => x.manifest.id), ...services.map(x => x.id)]),
      skin: skinUrl, sound: panel.sound, focusable: panel.focusable, pieced: panel.pieces.length > 0,
    }];
  });
}

// 媒体页面需加载的内容：在用的组件里有 media 入口的，按组件顺序
export function mediaPlan(a: Active): MediaPlan {
  const components = a.list.flatMap(c => (c.manifest.media ? [codeEntry(c, c.manifest.media, a)] : []));
  return { kind: 'media', components, remotes: a.remotesOf(components.map(c => c.id)) };
}

// 组件自行打开的画布页面需加载的内容：包里 entry 这个入口。组件没在用、没有 main 入口、
// entry 不是包内的相对路径或文件不在包里时为 null
export function canvasPlan(a: Active, id: string, entry: string): CanvasPlan | null {
  const c = a.has(id) ? a.get(id) : undefined;
  if (!c || c.manifest.main === undefined || !isInnerPath(entry)) return null;
  const file = insideDir(c.dir, entry);
  if (file === null || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  return { kind: 'canvas', id, component: codeEntry(c, entry, a), remotes: a.remotesOf([id]) };
}

// 主窗口要加载的代码：在用的组件的 window 入口(登记页面、提供服务、往主窗口的插槽放内容)
export const windowComponents = (a: Active): CodeComponent[] =>
  a.list.flatMap(({ manifest: m }) => (m.window ? [{ ...pageEntry(m, a), url: componentUrl(m.id, m.window) }] : []));

// 装着的组件(不管开关，含只在这次运行加载的)里带动作声明(包里有 vr/actions.json)的，按组件顺序；VR 运行时据此合成动作清单
export const xrFragments = (a: Active): XrFragment[] =>
  inOrder(a.loaded, a.settings.order)
    .filter(c => fs.existsSync(path.join(c.dir, XR_ACTIONS)))
    .map(c => ({ component: c.manifest.id, dir: c.dir }));

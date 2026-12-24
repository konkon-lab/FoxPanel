// 组件管理的列表：装着的每个组件一行，写明它是什么、在不在用、设置和密钥的状态、提供和要用的服务由谁提供、版本不符的服务；
// 不能使用的包文件夹每个一项。

import { isProviderOf, needsOf, ownerKey, providesOf, shapeOf, singleKey, singleSlots } from '../../shared/manifest.ts';
import type { Text } from '../../shared/public/base.ts';
import type { ComponentRow, UnusableInstalled } from '../../shared/public/components.ts';
import type { ComponentShape, Manifest } from '../../shared/public/manifest.ts';
import { inOrder, type Active } from './active.ts';
import type { Installed } from './package.ts';
import { componentUrl, secretsOf } from './plans.ts';
import { configOf, isPick, sortByOrder } from './settings.ts';
import type { UnusableFolder } from './store.ts';

// 部件挂进的插槽、数据给的服务的名字：由声明该扩展点的组件命名(面板清单 panel.slots 里的 name、服务提供者清单的 accepts)，
// 多个组件均有命名时取设置顺序最前者；均未命名时为 undefined
function labelOf(shape: ComponentShape, a: Active): Text | undefined {
  const { form, of } = shape;
  if (of === undefined) return undefined;
  for (const { manifest: m } of sortByOrder(a.all, a.settings.order)) {
    const text = form === 'part' ? m.panel?.names[of] : form === 'data' ? m.accepts?.[of] : undefined;
    if (text !== undefined) return text;
  }
  return undefined;
}

// 显示的提供某个服务的组件：正在提供着的(不止一个时取最前者)；没有时依次取选用记录中的、已启用的、已安装的，按设置顺序
function provider(name: string, a: Active): Installed | null {
  const [first] = a.effective(name);
  if (first) return first;
  const s = a.settings;
  const all = inOrder(a.loaded.filter(c => isProviderOf(c.manifest, name)), s.order);
  return all.find(c => c.manifest.id === s.chosen[name]) ?? all.find(c => !s.off.includes(c.manifest.id)) ?? all[0] ?? null;
}

// 一个组件必需的服务：服务名、提供它的组件 id、它是否生效着
const services = (m: Manifest, a: Active): { name: string; id: string | null; on: boolean }[] => needsOf(m).map(name => {
  const p = provider(name, a);
  return { name, id: p?.manifest.id ?? null, on: p !== null && a.effective(name).includes(p) };
});

// 列表里 provider 设置项的值：只在这次运行加载的组件不能选，不显示
const listedPicks = (m: Manifest, a: Active): Record<string, string> =>
  Object.fromEntries(m.settings.flatMap(d => (d.type === 'provider' ? [[d.key, a.selected(d.service, m.id)]] : [])));

// 一个组件选用的组件：清单里每个 provider 设置项一条，服务名、选中的组件 id(没选、值不是能选的组件(见 isPick)时为 null)、
// 它是否在用；config = 这个组件的设置
const picksOf = (m: Manifest, config: Readonly<Record<string, unknown>>, a: Active): { name: string; id: string | null; on: boolean }[] => m.settings.flatMap(d => {
  if (d.type !== 'provider') return [];
  const id = String(config[d.key] ?? '');
  const c = a.get(id);
  const chosen = c !== undefined && isPick(c, d.service, m.id);
  return [{ name: d.service, id: chosen ? id : null, on: chosen && a.has(id) }];
});

// 按设置顺序的各行(不含只在这次运行加载的组件)；secretSet、secretHint 给出一个密钥是否已设置和它的预览
export function componentRows(a: Active, secretSet: (id: string, key: string) => boolean, secretHint: (id: string, key: string) => string = () => ''): ComponentRow[] {
  const s = a.settings;
  const singles = singleSlots(a.loaded.map(c => c.manifest));
  const owners = a.owners();
  return sortByOrder(a.all, s.order).map(({ dir, manifest: m, source, pack, code }) => {
    const secrets = secretsOf(m.id, m.settings);
    const shape = shapeOf(m);
    const label = labelOf(shape, a);
    const single = singleKey(m, singles);
    const row: ComponentRow = {
      id: m.id, ...shape, ...(label === undefined ? {} : { label }), ...(single === null ? {} : { single }), name: m.name, version: m.version, author: m.author, license: m.license, folder: dir,
      active: a.has(m.id), on: !s.off.includes(m.id), code, dev: source.kind === 'dev',
      settings: m.settings, sections: m.sections, config: { ...configOf(m, s), ...listedPicks(m, a) },
      secrets: Object.fromEntries(secrets.map(x => [x.key, secretSet(...x.at)])),
      secretHints: Object.fromEntries(secrets.map(x => [x.key, secretHint(...x.at)])),
    };
    if (source.kind === 'npm') row.npm = source.name;
    if (pack !== undefined) row.pack = pack;
    if (m.description !== undefined) row.description = m.description;
    if (m.icon) row.icon = componentUrl(m.id, m.icon);
    if (m.contributes) row.contributes = m.contributes;
    if (m.repository) row.repository = m.repository;
    if (m.bugs) row.bugs = m.bugs;
    const provides = providesOf(m);
    if (provides.length) {
      row.provides = provides;
      row.serves = provides.map(name => ({
        name, serving: a.effective(name).some(c => c.manifest.id === m.id),
        rivals: a.list.filter(c => c.manifest.id !== m.id && isProviderOf(c.manifest, name)).length,
      }));
    }
    if (m.panel?.slots.length) row.slots = m.panel.slots.map(name => ({ name, key: ownerKey(name), owner: owners.get(name)?.manifest.id ?? null }));
    const requires = services(m, a);
    if (requires.length) row.requires = requires;
    const mismatches = a.mismatches(m.id);
    if (mismatches.length) row.mismatches = mismatches;
    const picks = picksOf(m, row.config, a);
    if (picks.length) row.picks = picks;
    return row;
  });
}

// 不能使用的一个包文件夹在列表里的写法
export const unusableRow = ({ source, ...rest }: UnusableFolder): UnusableInstalled => ({
  ...rest, dev: source.kind === 'dev', ...(source.kind === 'npm' ? { npm: source.name } : {}),
});

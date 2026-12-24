// 动作清单的合成：装着的组件里各有一份 vr/actions.json 和 vr/bindings_<手柄种类>.json(OpenVR 的格式)，合成一份交给 SteamVR。
// 每个组件的动作集名字是 /actions/<名字>，动作是 <动作集>/in/<名字> 或 <动作集>/out/<名字>，都只能在它自己声明的动作集里；
// 动作集和别的组件的重名、写法不对时，这个组件的整份都不收并记一行。各组件同一种手柄的绑定按动作集合在一份文件里，app_key 换成应用键。
// mergeActions 是纯函数；readFragment、writeMerged 读写文件。

import fs from 'node:fs';
import path from 'node:path';
import { isObject } from '../shared/util.ts';

const NAME_MAX = 64;                  // 动作集、动作的完整路径最多这么多字符(k_unMaxActionNameLength)
const SET = /^\/actions\/[a-z0-9_-]+$/i;
const TYPES = ['boolean', 'vector1', 'vector2', 'vector3', 'vibration', 'pose', 'skeleton'] as const;
const TYPE = /^bindings_([a-z0-9_]+)\.json$/;   // 绑定文件名里的手柄种类
export type ActionType = typeof TYPES[number];

// 一个组件声明的动作
export interface ActionDecl {
  name: string;
  type: ActionType;
}

// 一个组件包里的声明：actions 是 actions.json 解出来的值，bindings 是手柄种类 → 绑定文件解出来的值
export interface Fragment {
  component: string;
  actions: unknown;
  bindings: Readonly<Record<string, unknown>>;
}

// 合成的结果
export interface Merged {
  manifest: Record<string, unknown>;                         // actions.json
  bindings: Record<string, Record<string, unknown>>;         // 手柄种类 → 绑定文件
  sets: Map<string, string>;                                 // 动作集 → 组件
  actions: Map<string, ActionDecl[]>;                        // 组件 → 它的动作
  warnings: { component: string; text: string }[];           // 没收的部分：是哪个组件的、原因
}

const isType = (v: unknown): v is ActionType => (TYPES as readonly unknown[]).includes(v);
const lower = (s: string): string => s.toLowerCase();

// 一个组件的 actions.json 收窄成动作集、动作和各语言的名字；不合格时抛出原因
function parse(raw: unknown): { sets: Record<string, unknown>[]; actions: Record<string, unknown>[]; decls: ActionDecl[]; names: string[]; localization: Record<string, unknown>[] } {
  if (!isObject(raw)) throw new Error('actions.json 应为对象');
  const setList = raw['action_sets'];
  const actionList = raw['actions'];
  const localization = raw['localization'] ?? [];
  if (!Array.isArray(setList) || setList.length === 0) throw new Error('action_sets 应为非空数组');
  if (!Array.isArray(actionList)) throw new Error('actions 应为数组');
  if (!Array.isArray(localization)) throw new Error('localization 应为数组');
  const sets = setList.map((s: unknown) => {
    if (!isObject(s) || typeof s['name'] !== 'string' || !SET.test(s['name']) || s['name'].length > NAME_MAX) throw new Error(`动作集 ${JSON.stringify(isObject(s) ? s['name'] : s)} 写法不对`);
    return s;
  });
  const own = sets.map(s => lower(String(s['name'])));
  if (new Set(own).size !== own.length) throw new Error('动作集重复');
  const decls: ActionDecl[] = [];
  const actions = actionList.map((a: unknown) => {
    if (!isObject(a) || typeof a['name'] !== 'string' || !isType(a['type'])) throw new Error(`动作 ${JSON.stringify(isObject(a) ? a['name'] : a)} 写法不对`);
    const name = a['name'];
    const m = /^(\/actions\/[^/]+)\/(in|out)\/[^/]+$/i.exec(name);
    if (!m || !own.includes(lower(m[1] ?? '')) || name.length > NAME_MAX) throw new Error(`动作 ${name} 不在本组件的动作集里`);
    if ((lower(m[2] ?? '') === 'out') !== (a['type'] === 'vibration')) throw new Error(`动作 ${name} 的种类和 in / out 不符`);
    if (decls.some(d => lower(d.name) === lower(name))) throw new Error(`动作 ${name} 重复`);
    decls.push({ name, type: a['type'] });
    return a;
  });
  return { sets, actions, decls, names: own, localization: localization.filter(isObject) };
}

// 合成；appKey 是应用键
export function mergeActions(fragments: readonly Fragment[], appKey: string): Merged {
  const merged: Merged = { manifest: {}, bindings: {}, sets: new Map(), actions: new Map(), warnings: [] };
  const sets: unknown[] = [];
  const actions: unknown[] = [];
  const languages = new Map<string, Record<string, unknown>>();
  for (const f of fragments) {
    const warn = (text: string): void => void merged.warnings.push({ component: f.component, text });
    let parsed: ReturnType<typeof parse>;
    try {
      parsed = parse(f.actions);
    } catch (e) {
      warn(`${e instanceof Error ? e.message : String(e)}, actions ignored`);
      continue;
    }
    const clash = parsed.names.find(n => merged.sets.has(n));
    if (clash) {
      warn(`action set ${clash} is taken by ${merged.sets.get(clash) ?? ''}, actions ignored`);
      continue;
    }
    for (const n of parsed.names) merged.sets.set(n, f.component);
    merged.actions.set(f.component, parsed.decls);
    sets.push(...parsed.sets);
    actions.push(...parsed.actions);
    const mine = new Set([...parsed.names, ...parsed.decls.map(d => lower(d.name))]);
    for (const entry of parsed.localization) {
      const tag = entry['language_tag'];
      if (typeof tag !== 'string') continue;
      const out = languages.get(tag) ?? { language_tag: tag };
      languages.set(tag, out);
      for (const [key, text] of Object.entries(entry)) if (mine.has(lower(key)) && typeof text === 'string') out[key] = text;
    }
    for (const [type, raw] of Object.entries(f.bindings)) {
      const groups = isObject(raw) ? raw['bindings'] : null;
      if (!isObject(groups)) {
        warn(`bindings_${type}.json has no bindings`);
        continue;
      }
      const out = merged.bindings[type] ??= {
        action_manifest_version: 2, controller_type: type, name: 'default', description: '', category: 'steamvr_input', options: {}, alias_info: {}, app_key: appKey, bindings: {},
      };
      const target = out['bindings'] as Record<string, unknown>;
      for (const [set, content] of Object.entries(groups)) {
        if (parsed.names.includes(lower(set))) target[set] = content;
        else warn(`bindings_${type}.json binds ${set}, which is not its own action set`);
      }
    }
  }
  const types = Object.keys(merged.bindings).sort();
  merged.manifest = {
    version: 2,
    minimum_required_version: 1,
    default_bindings: types.map(type => ({ controller_type: type, binding_url: `bindings_${type}.json` })),
    actions,
    action_sets: sets,
    localization: [...languages.values()],
  };
  return merged;
}

// 读一个组件文件夹里的声明；没有 vr/actions.json 时为 null。文件读不出、不是 JSON 时抛出
export function readFragment(component: string, dir: string): Fragment | null {
  const vr = path.join(dir, 'vr');
  const file = path.join(vr, 'actions.json');
  if (!fs.existsSync(file)) return null;
  const bindings: Record<string, unknown> = {};
  for (const name of fs.readdirSync(vr)) {
    const type = TYPE.exec(name)?.[1];
    if (type) bindings[type] = JSON.parse(fs.readFileSync(path.join(vr, name), 'utf8')) as unknown;
  }
  return { component, actions: JSON.parse(fs.readFileSync(file, 'utf8')) as unknown, bindings };
}

// 写到 dir(数据文件夹的 xr/)：actions.json 和各种手柄的绑定文件，多出的旧绑定文件删掉。返回 actions.json 的路径和内容变了没有
export function writeMerged(dir: string, merged: Merged): { file: string; changed: boolean } {
  fs.mkdirSync(dir, { recursive: true });
  let changed = false;
  const put = (name: string, value: unknown): void => {
    const file = path.join(dir, name);
    const text = `${JSON.stringify(value, null, 2)}\n`;
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
    fs.writeFileSync(file, text);
    changed = true;
  };
  put('actions.json', merged.manifest);
  for (const [type, content] of Object.entries(merged.bindings)) put(`bindings_${type}.json`, content);
  for (const name of fs.readdirSync(dir)) {
    const type = TYPE.exec(name)?.[1];
    if (type && !Object.hasOwn(merged.bindings, type)) {
      fs.rmSync(path.join(dir, name));
      changed = true;
    }
  }
  return { file: path.join(dir, 'actions.json'), changed };
}

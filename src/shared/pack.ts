// 组合包(docs/market.md)：一个包里带几个组件。pack.json 的类型和校验、包内各组件的检查。

import { parseManifest, SEMVER } from './manifest.ts';
import type { Text } from './public/base.ts';
import type { Manifest } from './public/manifest.ts';
import { isText } from './schema.ts';
import { isObject } from './util.ts';

// 组合包根目录里的清单文件名
export const PACK_FILE = 'pack.json';

export interface PackManifest {
  name: Text;
  description?: Text;
  version: string;
  author?: string;
  license?: string;
  components: string[];     // 各组件所在的子文件夹名，顺序是显示的顺序
  main?: string;            // 主组件所在的子文件夹名，components 里的一项
}

export type PackResult = { ok: true; pack: PackManifest } | { ok: false; errors: string[] };

// sdk(适用的程序版本范围)在读包时校验(src/main/components/package.ts 的 loadPackage)
const FIELDS: ReadonlySet<string> = new Set(['name', 'description', 'version', 'author', 'license', 'sdk', 'components', 'main']);
// 子文件夹名：一段，不含分隔符，不以 . 开头
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const isPackFolder = (v: unknown): v is string => typeof v === 'string' && FOLDER.test(v);

// 校验 pack.json 的内容
export function parsePack(raw: unknown): PackResult {
  if (!isObject(raw)) return { ok: false, errors: ['pack.json 不是对象'] };
  const errors: string[] = [];
  for (const key of Object.keys(raw)) if (!FIELDS.has(key)) errors.push(`未知字段 ${key}`);

  const { name, description, version, author, license, main } = raw;
  if (!isText(name)) errors.push('name 缺失或格式无效');
  if (description !== undefined && !isText(description)) errors.push('description 格式无效');
  if (typeof version !== 'string' || !SEMVER.test(version)) errors.push('version 应为 x.y.z 格式');
  if (author !== undefined && (typeof author !== 'string' || !author)) errors.push('author 格式无效');
  if (license !== undefined && (typeof license !== 'string' || !license)) errors.push('license 格式无效');

  const components = parseFolders(raw['components'], errors);
  if (main !== undefined && (typeof main !== 'string' || !components.includes(main))) errors.push('main 应为 components 中的一项');

  if (errors.length || !isText(name) || typeof version !== 'string') return { ok: false, errors };
  const pack: PackManifest = { name, version, components };
  if (isText(description)) pack.description = description;
  if (typeof author === 'string') pack.author = author;
  if (typeof license === 'string') pack.license = license;
  if (typeof main === 'string') pack.main = main;
  return { ok: true, pack };
}

// components：非空的子文件夹名数组；不分大小写地不重复
function parseFolders(raw: unknown, errors: string[]): string[] {
  if (!Array.isArray(raw) || !raw.length) {
    errors.push('components 应为非空数组');
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw as unknown[]) {
    if (!isPackFolder(item)) {
      errors.push(`components 里的 ${JSON.stringify(item)} 不是文件夹名`);
      continue;
    }
    const key = item.toLowerCase();
    if (seen.has(key)) errors.push(`components 里的 ${item} 重复`);
    seen.add(key);
    out.push(item);
  }
  return out;
}

// 包里的一个组件
export interface PackMember {
  folder: string;
  manifest: Manifest;
}

// 从一个子文件夹读取的内容
export interface MemberSource {
  manifest: unknown;        // component.json 的内容，没有这个文件时是 undefined
  nested: boolean;          // 子文件夹里有 pack.json
}

export type MembersResult =
  | { ok: true; members: PackMember[]; main: string | null }    // main 是主组件的 id
  | { ok: false; errors: string[] };

// 检查包里的每个组件：清单合格、版本号和包的一样、id 互不重复、子文件夹里没有 pack.json、没有 sdk(整个包只在 pack.json 里写一份)；
// 任一不满足整包不合格
export function packMembers(pack: PackManifest, read: (folder: string) => MemberSource): MembersResult {
  const errors: string[] = [];
  const members: PackMember[] = [];
  const owner = new Map<string, string>();
  for (const folder of pack.components) {
    const source = read(folder);
    if (source.nested) errors.push(`${folder}：组合包里不能再有组合包`);
    if (source.manifest === undefined) {
      errors.push(`${folder}：缺少 component.json`);
      continue;
    }
    if (isObject(source.manifest) && source.manifest['sdk'] !== undefined) errors.push(`${folder}：sdk 应写在 ${PACK_FILE} 中`);
    const r = parseManifest(source.manifest);
    if (!r.ok) {
      errors.push(...r.errors.map(e => `${folder}：${e}`));
      continue;
    }
    const { id, version } = r.manifest;
    if (version !== pack.version) errors.push(`${folder}：version ${version} 与包版本 ${pack.version} 不一致`);
    const first = owner.get(id);
    if (first !== undefined) errors.push(`${folder}：id ${id} 和 ${first} 重复`);
    else owner.set(id, folder);
    members.push({ folder, manifest: r.manifest });
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, members, main: members.find(m => m.folder === pack.main)?.manifest.id ?? null };
}

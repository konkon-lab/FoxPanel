// 语言组件 → rime 用户目录：已安装的语言组件(无论是否启用)把 rime/ 里的文件复制进用户目录，记下清单，卸载后删除；
// schema_list 按全部已装语言的方案生成。开关只影响语言面板，不用重新部署。

import fs from 'node:fs';
import path from 'node:path';
import type { ImeDef, MainContext, Manifest } from '@konkon-lab/foxpanel-sdk';
import { errorText, isObject } from '../../_shared/util.ts';
import { nameOf, parseIme, schemasOf, type Lang } from './imepack.ts';

export interface LangDirs {
  user: string;     // rime 用户目录
  shared: string;   // 内置 rime 数据
  record: string;   // 记录各语言放进用户目录的文件(json)
}

export interface LangComponent {
  dir: string;
  manifest: Manifest;
  ime: ImeDef;      // 校验过的 contributes.keyboard
}

// 用户目录里程序自己写的文件
const RESERVED = ['default.custom.yaml', 'default.yaml', 'installation.yaml', 'user.yaml'];

// 目录下全部文件(相对路径，/ 分隔)；有链接时报错
function listFiles(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new Error(`包里不能有链接：${rel}`);
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

// 语言组件 rime/ 里的文件；没有 rime/ 时为空
function rimeFiles(dir: string): string[] {
  const rime = path.join(dir, 'rime');
  return fs.existsSync(rime) ? listFiles(rime) : [];
}

// 文件内容和 text 不同(或没有这个文件)时写入，返回是否写了。
// 内容没变就不碰文件：rime 部署时按配置文件的修改时间决定方案要不要重新编译
export function writeIfChanged(file: string, text: string): boolean {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false;
  fs.writeFileSync(file, text);
  return true;
}

// 方案文件的文本里 translator 一节的 dictionary；没有时为 null
export function dictionaryOf(schema: string): string | null {
  const section = /^translator:[ \t]*\r?\n((?:[ \t]+[^\n]*\n|[ \t]*\r?\n)*)/m.exec(`${schema}\n`)?.[1] ?? '';
  return /^[ \t]+dictionary:[ \t]*([\w.-]+)/m.exec(section)?.[1] ?? null;
}

export class LangFiles {
  private readonly dirs: LangDirs;
  private readonly reserved: ReadonlySet<string>;

  // reserved = 用户目录里调用方自己写的文件，语言组件不能带同名的
  constructor(dirs: LangDirs, reserved: readonly string[]) {
    this.dirs = dirs;
    this.reserved = new Set([...reserved, ...RESERVED].map(f => f.toLowerCase()));
  }

  // 使 rime 用户目录与已安装的语言组件一致：contributes.keyboard 无效或文件检查未通过的跳过并记录日志，其余的文件同步进去，方案写进 schema_list。
  // 返回可用的输入语言(键盘布局由调用方根据启用的布局组件确定)，以及用户目录是否变化(变化时需重新部署)
  apply(installed: readonly { dir: string; manifest: Manifest }[], log: MainContext['log']): { packs: Lang[]; changed: boolean } {
    const skip = (id: string, e: unknown): void => log(`${id} skipped: ${errorText(e)}`, 'error');
    const parsed = installed.flatMap(({ dir, manifest }): LangComponent[] => {
      try {
        return [{ dir, manifest, ime: parseIme(manifest.contributes['keyboard'], manifest.name) }];
      } catch (e) {
        skip(manifest.id, e);
        return [];
      }
    });
    const usable = parsed.filter(c => {
      try {
        this.check(c, parsed);
        return true;
      } catch (e) {
        skip(c.manifest.id, e);
        return false;
      }
    });
    const synced = this.sync(usable);
    const packs = usable.map(({ manifest: m, ime }): Lang => ({ ...ime, id: m.id, name: m.name }));
    const listed = this.writeSchemaList(packs);
    return { packs, changed: synced || listed };
  }

  private record(): Record<string, string[]> {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.dirs.record, 'utf8'));
      if (!isObject(raw)) return {};
      return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []]));
    } catch {
      return {};
    }
  }

  // 方案文件在组件 rime/ 或内置数据里
  private hasSchema(dir: string, schema: string): boolean {
    const f = `${schema}.schema.yaml`;
    return fs.existsSync(path.join(dir, 'rime', f)) || fs.existsSync(path.join(this.dirs.shared, f));
  }

  // 一个方案的词库名(方案文件里 translator 的 dictionary)，用户词库与它同名；方案文件在用户目录或内置数据里，读不出时为 null
  dictionary(schema: string): string | null {
    const f = `${schema}.schema.yaml`;
    const file = [this.dirs.user, this.dirs.shared].map(dir => path.join(dir, f)).find(p => fs.existsSync(p));
    return file === undefined ? null : dictionaryOf(fs.readFileSync(file, 'utf8'));
  }

  // 装之前检查：方案文件齐全；文件不和程序自己的、内置的、别的语言的重名。检查未通过时抛出带原因的 Error
  check(c: LangComponent, others: readonly LangComponent[]): void {
    for (const s of schemasOf(c.ime)) if (!this.hasSchema(c.dir, s)) throw new Error(`没有 ${s}.schema.yaml`);
    const owners = new Map<string, string>();
    for (const o of others) {
      if (o.manifest.id === c.manifest.id) continue;
      for (const f of rimeFiles(o.dir)) owners.set(f.toLowerCase(), nameOf(o.manifest.name));
    }
    for (const f of rimeFiles(c.dir)) {
      const key = f.toLowerCase();
      if (this.reserved.has(key)) throw new Error(`不能带 ${f}(程序自己的配置)`);
      if (fs.existsSync(path.join(this.dirs.shared, f))) throw new Error(`${f} 和内置文件同名`);
      const owner = owners.get(key);
      if (owner) throw new Error(`${f} 和语言 ${owner} 的文件同名`);
    }
  }

  // 使用户目录与已安装的语言一致：复制新增或修改的文件，删除已卸载语言的文件；返回是否有变化(有变化时需重新部署)
  sync(langs: readonly LangComponent[]): boolean {
    const before = this.record();
    const after: Record<string, string[]> = {};
    let changed = false;
    for (const { dir, manifest: m } of langs) {
      const files = rimeFiles(dir);
      if (!files.length) continue;
      after[m.id] = files;
      for (const f of files) {
        const from = path.join(dir, 'rime', f);
        const to = path.join(this.dirs.user, f);
        if (fs.existsSync(to) && fs.readFileSync(to).equals(fs.readFileSync(from))) continue;
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
        changed = true;
      }
    }
    const keep = new Set(Object.values(after).flat().map(f => f.toLowerCase()));
    for (const [id, files] of Object.entries(before)) {
      for (const f of files) {
        if (keep.has(f.toLowerCase())) continue;
        this.removeFile(f);
        changed = true;
      }
      if (!(id in after)) changed = true;
    }
    if (JSON.stringify(before) !== JSON.stringify(after)) fs.writeFileSync(this.dirs.record, JSON.stringify(after, null, 2));
    return changed;
  }

  // 删除一个文件，并删除由此变空的文件夹
  private removeFile(f: string): void {
    fs.rmSync(path.join(this.dirs.user, f), { force: true });
    let d = path.dirname(f);
    while (d !== '.' && d !== '') {
      const abs = path.join(this.dirs.user, d);
      if (!fs.existsSync(abs) || fs.readdirSync(abs).length) break;
      fs.rmdirSync(abs);
      d = path.dirname(d);
    }
  }

  // 用户目录的 default.custom.yaml：全部已装语言的方案；返回是否改了
  writeSchemaList(packs: readonly Lang[]): boolean {
    const ids = [...new Set(packs.flatMap(schemasOf))];
    return writeIfChanged(path.join(this.dirs.user, 'default.custom.yaml'), `patch:\n  schema_list:\n${ids.map(id => `    - schema: ${id}\n`).join('')}`);
  }
}

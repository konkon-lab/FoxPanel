// 发布预装组件的脚本(scripts/publish-components.ts)：读构建产物、和仓库比出还没发布的和内容变了没升版本号的、确认镜像里有各个版本。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bundled, contentHash, review, syncMirror, type Bundled, type Mirror, type Published, type Registry } from '../scripts/publish-components.ts';
import { writePack } from './pack-helpers.ts';
import { APP, peers } from './sdk-fixture.ts';
import { NO_PACKS } from './store-views.ts';

const pkgName = (id: string): string => `@test/foxpanel-component-${id.split('.')[1] ?? id}`;

// 一个包的内容：<dir>/<id>/ 里有 package.json(包名、版本，more 是别的字段，默认写明适用于 APP)、page.js 和子文件夹里的一个文件
function bundle(dir: string, id: string, version: string, code = `// ${id}`, more: Record<string, unknown> = peers()): string {
  const at = path.join(dir, id);
  fs.mkdirSync(path.join(at, 'data'), { recursive: true });
  fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name: pkgName(id), version, ...more }));
  fs.writeFileSync(path.join(at, 'page.js'), code);
  fs.writeFileSync(path.join(at, 'data', 'a.txt'), 'a');
  return at;
}

const temp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-publish-'));

test('读出构建产物里每个预装组件的包名和版本(按预装列表的顺序)；没有 package.json 的报出来', () => {
  const dir = temp();
  bundle(dir, 'yanuo.a', '1.0.0');
  bundle(dir, 'yanuo.b', '1.2.0');
  bundle(dir, 'yanuo.c', '2.0.0');
  fs.writeFileSync(path.join(dir, 'preinstalled.json'), JSON.stringify([{ group: 'basic', ids: ['yanuo.b', 'yanuo.a'] }, 'yanuo.c']));
  assert.deepEqual(bundled(dir, NO_PACKS).map(b => [b.ids, b.pack, b.dir, b.name, b.version]), [
    [['yanuo.b'], false, path.join(dir, 'yanuo.b'), pkgName('yanuo.b'), '1.2.0'],
    [['yanuo.a'], false, path.join(dir, 'yanuo.a'), pkgName('yanuo.a'), '1.0.0'],
    [['yanuo.c'], false, path.join(dir, 'yanuo.c'), pkgName('yanuo.c'), '2.0.0'],
  ]);
  fs.rmSync(path.join(dir, 'yanuo.c', 'package.json'));
  assert.throws(() => bundled(dir, NO_PACKS), /yanuo\.c/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('构建产物里的组合包：包里的几个组件合成一项，排在第一个组件在预装列表里的位置；包的校验值算进各组件的文件', () => {
  const dir = temp();
  const components = path.join(dir, 'components');
  const packs = path.join(dir, 'packs');
  bundle(components, 'yanuo.a', '1.0.0');
  bundle(components, 'yanuo.z', '1.0.0');
  const vendor = writePack(path.join(packs, 'vendor'), { version: '2.1.0', members: ['yanuo.main', 'yanuo.tts'], main: 'yanuo.main', pkg: '@test/foxpanel-pack-vendor' });
  fs.writeFileSync(path.join(components, 'preinstalled.json'), JSON.stringify(['yanuo.a', 'yanuo.tts', 'yanuo.main', 'yanuo.z']));
  assert.deepEqual(bundled(components, packs).map(b => [b.ids, b.pack, b.dir, b.name, b.version]), [
    [['yanuo.a'], false, path.join(components, 'yanuo.a'), pkgName('yanuo.a'), '1.0.0'],
    [['yanuo.main', 'yanuo.tts'], true, vendor, '@test/foxpanel-pack-vendor', '2.1.0'],
    [['yanuo.z'], false, path.join(components, 'yanuo.z'), pkgName('yanuo.z'), '1.0.0'],
  ]);
  const hash = contentHash(vendor);
  fs.writeFileSync(path.join(vendor, 'tts', 'page.js'), '// changed');
  assert.notEqual(contentHash(vendor), hash);
  // 包名不是组合包和组件包的读不出来
  fs.writeFileSync(path.join(vendor, 'package.json'), JSON.stringify({ name: 'vendor', version: '2.1.0' }));
  assert.throws(() => bundled(components, packs), /vendor/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('包内容的校验值：最外层的 package.json 不算，别的文件的路径和内容都算', () => {
  const dir = temp();
  const a = bundle(dir, 'yanuo.a', '1.0.0');
  const hash = contentHash(a);
  // 由打包脚本生成的 package.json 变了，校验值不变
  fs.writeFileSync(path.join(a, 'package.json'), JSON.stringify({ name: pkgName('yanuo.a'), version: '1.0.0', peerDependencies: { sdk: '^9.9.9' } }));
  assert.equal(contentHash(a), hash);
  // 子文件夹里的 package.json 算
  fs.writeFileSync(path.join(a, 'data', 'package.json'), '{}');
  const withNested = contentHash(a);
  assert.notEqual(withNested, hash);
  fs.rmSync(path.join(a, 'data', 'package.json'));
  // 内容变了、多了文件、文件换了名字都变
  fs.writeFileSync(path.join(a, 'page.js'), '// changed');
  assert.notEqual(contentHash(a), hash);
  fs.writeFileSync(path.join(a, 'page.js'), '// yanuo.a');
  assert.equal(contentHash(a), hash);
  fs.renameSync(path.join(a, 'data', 'a.txt'), path.join(a, 'data', 'b.txt'));
  assert.notEqual(contentHash(a), hash);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('和仓库比：没有这个包、没有这个版本的算还没发布；有这个版本而内容不一样的算内容变了没升版本号', async () => {
  const dir = temp();
  const built = path.join(dir, 'built');
  const remote = path.join(dir, 'remote');
  for (const [id, version] of [['yanuo.same', '1.0.0'], ['yanuo.changed', '1.0.0'], ['yanuo.newer', '1.1.0'], ['yanuo.unknown', '1.0.0']] as const) bundle(built, id, version);
  fs.writeFileSync(path.join(built, 'preinstalled.json'), JSON.stringify(['yanuo.same', 'yanuo.changed', 'yanuo.newer', 'yanuo.unknown']));
  // 仓库里的：same 的内容一样(package.json 的别的字段不一样)，changed 的入口文件不一样，newer 只有旧版本，unknown 没有这个包
  const same = bundle(remote, 'yanuo.same', '1.0.0', '// yanuo.same', { ...peers(), author: 'someone' });
  const changed = bundle(remote, 'yanuo.changed', '1.0.0', '// published earlier');
  const versions: Record<string, Published> = {
    [pkgName('yanuo.same')]: { '0.9.0': 'old', '1.0.0': same },
    [pkgName('yanuo.changed')]: { '1.0.0': changed },
    [pkgName('yanuo.newer')]: { '1.0.0': 'old' },
  };
  const unpacked: string[] = [];
  const r = await review(bundled(built, NO_PACKS), {
    versions: name => Promise.resolve(versions[name] ?? {}),
    unpack: url => {
      unpacked.push(url);
      return Promise.resolve(url);
    },
  }, APP);
  assert.deepEqual([r.missing.flatMap(b => b.ids), r.changed.flatMap(b => b.ids)], [['yanuo.newer', 'yanuo.unknown'], ['yanuo.changed']]);
  // 仅下载需要比对的版本
  assert.deepEqual(unpacked, [same, changed]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('和仓库比：内容一样、但仓库里的版本不能用于当前程序的，同样算要升版本号', async () => {
  const dir = temp();
  const built = path.join(dir, 'built');
  const remote = path.join(dir, 'remote');
  // 仓库里各版本的 package.json：范围不含当前程序、没有写范围、范围含不认识 sdk 的旧程序，和两个适用的
  const remotes = { 'yanuo.old': peers('^0.4.0-beta.1'), 'yanuo.none': {}, 'yanuo.loose': peers('>=0.4.0'), 'yanuo.fine': peers(), 'yanuo.wide': peers(`>=${APP}`) };
  const published: Record<string, string> = {};
  for (const [id, more] of Object.entries(remotes)) {
    bundle(built, id, '1.0.0');
    published[pkgName(id)] = bundle(remote, id, '1.0.0', undefined, more);
  }
  fs.writeFileSync(path.join(built, 'preinstalled.json'), JSON.stringify(Object.keys(remotes)));
  const registry: Registry = { versions: name => Promise.resolve({ '1.0.0': published[name] ?? '' }), unpack: url => Promise.resolve(url) };
  const r = await review(bundled(built, NO_PACKS), registry, '0.5.3');
  assert.deepEqual([r.missing, r.changed.flatMap(b => b.ids)], [[], ['yanuo.old', 'yanuo.none', 'yanuo.loose']]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('和仓库比：构建产物没有写适用范围，或不能用于当前程序时报出包名和原因，不访问仓库', async () => {
  const registry: Registry = { versions: () => assert.fail('不访问仓库'), unpack: () => assert.fail('不访问仓库') };
  for (const [more, error] of [[{}, /component-bad@1\.0\.0 的构建产物不能发布：清单没有写适用的程序版本 sdk/], [peers('^0.6.0'), /component-bad@1\.0\.0 的构建产物不能发布：至少需要程序 0\.6\.0，当前为 0\.5\.3/]] as const) {
    const dir = temp();
    bundle(dir, 'yanuo.a', '1.0.0');
    bundle(dir, 'yanuo.bad', '1.0.0', undefined, more);
    fs.writeFileSync(path.join(dir, 'preinstalled.json'), JSON.stringify(['yanuo.a', 'yanuo.bad']));
    await assert.rejects(review(bundled(dir, NO_PACKS), registry, '0.5.3'), error);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 假的镜像仓库：wait 之后为下一轮；at 给出各个包的 2.0.0 从第几轮起能取得(此前只有 1.0.0)，down 是查询和同步请求均出错的轮次
class FakeMirror implements Mirror {
  round = 1;
  readonly checked: string[] = [];
  readonly synced: string[] = [];
  private readonly at: Readonly<Record<string, number>>;
  private readonly down: readonly number[];

  constructor(at: Readonly<Record<string, number>>, down: readonly number[] = []) {
    this.at = at;
    this.down = down;
  }

  private async note(list: string[], name: string): Promise<void> {
    list.push(`${this.round} ${name}`);
    if (this.down.includes(this.round)) await Promise.reject(new Error('offline'));
  }

  async versions(name: string): Promise<Published> {
    await this.note(this.checked, name);
    return this.round >= (this.at[name] ?? Infinity) ? { '1.0.0': 'old', '2.0.0': 'new' } : { '1.0.0': 'old' };
  }

  sync(name: string): Promise<void> {
    return this.note(this.synced, name);
  }

  wait(): Promise<void> {
    this.round += 1;
    return Promise.resolve();
  }
}

const release = (name: string): Bundled => ({ ids: [name], pack: false, dir: '', name, version: '2.0.0' });

test('确认镜像里有各个版本：已有的不请求同步，缺少的每一轮重新请求，直到能取得', async () => {
  const mirror = new FakeMirror({ a: 1, b: 2, c: 3 });
  const logs: string[] = [];
  assert.deepEqual(await syncMirror(['a', 'b', 'c'].map(release), mirror, text => logs.push(text)), []);
  assert.deepEqual(mirror.checked, ['1 a', '1 b', '1 c', '2 b', '2 c', '3 c']);
  assert.deepEqual(mirror.synced, ['1 b', '1 c', '2 c']);
  assert.deepEqual(logs, ['镜像仓库里还没有，请求同步：b@2.0.0 c@2.0.0', '镜像仓库里还没有，请求同步：c@2.0.0']);
});

test('确认镜像里有各个版本：查询、请求出错的写进日志，下一轮再试；到时仍取不到的列出来', async () => {
  const mirror = new FakeMirror({ a: 1 }, [1]);
  const logs: string[] = [];
  const left = await syncMirror(['a', 'b'].map(release), mirror, text => logs.push(text));
  assert.deepEqual(left.map(b => b.name), ['b']);
  assert.deepEqual(logs.slice(0, 5), ['a：offline', 'b：offline', '镜像仓库里还没有，请求同步：a@2.0.0 b@2.0.0', 'a：offline', 'b：offline']);
  assert.deepEqual([mirror.checked.filter(c => c.endsWith(' b')).length, mirror.synced.filter(c => c.endsWith(' b')).length], [20, 19]);
});

test('确认镜像里有各个版本：各个包同时查询、同时请求同步', async () => {
  let waiting: (() => void)[] = [];
  let round = 1;
  // 三个包的调用均到了才一起完成；逐个调用时第一个就等不到
  const together = (): Promise<void> => new Promise(resolve => {
    waiting.push(resolve);
    if (waiting.length < 3) return;
    for (const done of waiting) done();
    waiting = [];
  });
  const mirror: Mirror = {
    versions: async () => {
      await together();
      return round === 2 ? { '2.0.0': 'new' } : {};
    },
    sync: together,
    wait: () => {
      round += 1;
      return Promise.resolve();
    },
  };
  assert.deepEqual(await syncMirror(['a', 'b', 'c'].map(release), mirror, () => {}), []);
  assert.equal(round, 2);
});

test('package.json 的命令：打安装包不跑要联网的检查，发布预装组件的命令先构建', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['pack'], 'npm run build && electron-builder --win --x64 --publish never');
  assert.equal(pkg.scripts['publish:components'], 'npm run build && node scripts/publish-components.ts');
});

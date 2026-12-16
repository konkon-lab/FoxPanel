import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { componentSources, ownPackage, readPack } from '../scripts/pack-component.ts';
import { readPreinstalled } from '../src/main/components/settings.ts';
import { parseManifest, type Manifest } from '../src/shared/manifest.ts';
import { isPackName } from '../src/shared/market.ts';

// 用仓库里的预装列表和预装组件的清单查：components/ 下的组件(含组合包里的)与预装列表一一对应；
// 清单里必需的服务、选用组件的设置项要的服务、输入法会用的服务，预装组件里都有提供的。

const PRE = path.resolve(import.meta.dirname, '..', 'components');
const IME = 'yanuo.ime';

function manifestIn(dir: string): Manifest {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
  if (!r.ok) assert.fail(`${dir}：${r.errors.join('；')}`);
  return r.manifest;
}

// components/ 下的组件(带清单的文件夹，和组合包里的各组件)：id → 源文件夹
const sources = componentSources(PRE);
// components/ 下的组件：id → 清单
const folders = new Map([...sources].map(([id, source]) => [id, manifestIn(source.dir)] as const));
// components/ 下的组合包：包文件夹 → 包里各组件的 id(按 pack.json 的顺序)
const packs = new Map<string, string[]>();
for (const [id, source] of sources) {
  if (source.pack !== undefined) packs.set(source.pack, [...packs.get(source.pack) ?? [], id]);
}

// 预装列表里的组件 id，按默认顺序
const { ids: listed, groups } = readPreinstalled(PRE);

// 预装列表里的组件的清单(列表里有、文件夹没有的不在里面)
const manifests = [...folders.values()].filter(m => listed.includes(m.id));

// 预装组件里清单 provides 有 name 的，不计入 except 指定的组件
const providersOf = (name: string, except = ''): string[] => manifests.filter(m => m.id !== except && m.provides?.includes(name)).map(m => m.id);

test('预装列表：components/ 下的组件都在列表里，列表里的 id 都有文件夹，id 不重复；不在组合包里的文件夹名是 id 的后一段', () => {
  assert.ok(folders.size > 30);
  for (const [id, source] of sources) {
    if (source.pack === undefined) assert.equal(id, `yanuo.${path.basename(source.dir)}`, `${source.dir} 的清单 id`);
  }
  const ids = [...folders.keys()];
  assert.deepEqual(ids.filter(id => !listed.includes(id)), [], '带清单的文件夹不在预装列表里');
  assert.deepEqual(listed.filter(id => !ids.includes(id)), [], '预装列表里的 id 没有文件夹');
  assert.deepEqual(listed.filter((id, i) => listed.indexOf(id) !== i), [], '预装列表里重复的 id');
});

test('预装的组合包：百炼和 DeepSeek 各四个组件，包名是组合包的；包内组件在预装列表中位于同一分组且相邻，按 pack.json 的顺序排列，主组件居首', () => {
  const named = new Map([...packs].map(([dir, ids]) => [path.basename(dir), { dir, ids }] as const));
  assert.deepEqual(Object.fromEntries([...named].map(([name, p]) => [name, p.ids])), {
    bailian: ['yanuo.aliyun', 'yanuo.tts-bailian', 'yanuo.asr-bailian', 'yanuo.mt-bailian'],
    deepseek: ['yanuo.deepseek', 'yanuo.tts-deepseek', 'yanuo.asr-deepseek', 'yanuo.mt-deepseek'],
  });
  for (const [name, { dir, ids }] of named) {
    const source = readPack(dir);
    const pkg = ownPackage(dir);
    assert.equal(pkg['name'], `@konkon-lab/foxpanel-pack-${name}`);
    assert.ok(isPackName(pkg['name']), name);
    assert.equal(source.members.find(m => m.folder === source.pack.main)?.manifest.id, ids[0], `${name} 的主组件`);
    const at = listed.indexOf(ids[0] ?? '');
    assert.deepEqual(listed.slice(at, at + ids.length), ids, `${name} 在预装列表里的位置`);
    assert.deepEqual(groups.filter(g => g.ids.some(id => ids.includes(id))).map(g => g.ids.filter(id => ids.includes(id))), [ids], `${name} 所在的分组`);
    // 包里的文件夹：pack.json 列的组件之外只有共用的源码，它里面没有清单
    const inner = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
    assert.deepEqual(inner, [...source.pack.components, 'shared'].sort(), name);
    assert.ok(!fs.existsSync(path.join(dir, 'shared', 'component.json')), name);
    for (const folder of source.pack.components) assert.ok(!fs.existsSync(path.join(dir, folder, 'package.json')), `${name}/${folder} 不带自己的 package.json`);
  }
});

test('组合包里子组件的名字：和语音合成、语音输入、翻译三个组件各语言的名字一样', () => {
  const nameOf = (id: string): unknown => folders.get(id)?.name ?? assert.fail(id);
  for (const kind of ['tts', 'asr', 'mt']) {
    for (const vendor of ['bailian', 'deepseek']) assert.deepEqual(nameOf(`yanuo.${kind}-${vendor}`), nameOf(`yanuo.${kind}`), `${kind}-${vendor}`);
  }
});

test('预装列表的默认顺序：语言组件里拼音排最前(没选过语言时用第一个开着的)', () => {
  assert.equal(listed.find(id => folders.get(id)?.contributes?.['keyboard'] !== undefined), 'yanuo.lang-zh');
});

test('预装组件必需的服务：清单 requires 里的每个名字，预装组件里都有别的组件提供', () => {
  let checked = 0;
  for (const m of manifests) {
    for (const name of m.requires ?? []) {
      checked++;
      assert.notDeepEqual(providersOf(name, m.id), [], `${m.id} 必需的 ${name} 没有预装组件提供`);
    }
  }
  assert.ok(checked >= 20);
});

test('选用组件的设置项：语音合成、语音输入、翻译各有一项，要的服务预装组件里各有三家提供', () => {
  const picks = manifests.flatMap(m => m.settings.flatMap(d => (d.type === 'provider' ? [{ owner: m.id, service: d.service }] : [])));
  assert.deepEqual(picks.map(p => `${p.owner} ${p.service}`).sort(), ['yanuo.asr recognizer', 'yanuo.mt translator', 'yanuo.tts synthesizer']);
  for (const p of picks) assert.notDeepEqual(providersOf(p.service, p.owner), [], `${p.owner} 选用的 ${p.service} 没有预装组件提供`);
  assert.deepEqual(Object.fromEntries(picks.map(p => [p.service, providersOf(p.service, p.owner).sort()])), {
    recognizer: ['yanuo.asr-bailian', 'yanuo.asr-deepseek', 'yanuo.asr-local'],
    synthesizer: ['yanuo.tts-bailian', 'yanuo.tts-deepseek', 'yanuo.tts-local'],
    translator: ['yanuo.mt-bailian', 'yanuo.mt-deepseek', 'yanuo.mt-local'],
  });
});

test('交出设置的服务：aliyun 的提供者交出 apiKey、domain，deepseek 的交出 apiKey；requires 这两个服务的预装组件都有 main 入口', () => {
  // 清单里写了 expose 的设置项的键
  const exposedKeys = (m: Manifest): string[] => m.settings.filter(d => d.expose).map(d => d.key);
  const services = { aliyun: ['apiKey', 'domain'], deepseek: ['apiKey'] };
  const users: Record<string, string[]> = {};
  for (const [name, keys] of Object.entries(services)) {
    const [id, ...rest] = providersOf(name);
    assert.deepEqual([id, rest], [`yanuo.${name}`, []], `${name} 的提供者`);
    const provider = manifests.find(m => m.id === id) ?? assert.fail(`预装列表里没有 ${name} 的提供者`);
    assert.deepEqual(exposedKeys(provider), keys, `${provider.id} 交出的设置项`);
    // 密钥是 secret，交出的是解密后的值
    assert.equal(provider.settings.find(d => d.key === 'apiKey')?.type, 'secret', `${provider.id} 的 apiKey`);
    const using = manifests.filter(m => m.requires?.includes(name));
    users[name] = using.map(m => m.id).sort();
    for (const m of using) assert.ok(m.main, `${m.id} requires ${name}，要有 main 入口才读得到交出的设置`);
  }
  assert.deepEqual(users, {
    aliyun: ['yanuo.asr-bailian', 'yanuo.mt-bailian', 'yanuo.tts-bailian'],
    deepseek: ['yanuo.asr-deepseek', 'yanuo.mt-deepseek', 'yanuo.tts-deepseek'],
  });
  // 别的预装组件没有设置项写 expose
  assert.deepEqual(manifests.filter(m => exposedKeys(m).length).map(m => m.id).sort(), ['yanuo.aliyun', 'yanuo.deepseek']);
});

test('输入法会用的服务：清单 uses 里的每个名字，预装组件里都有组件提供', () => {
  const ime = manifests.find(m => m.id === IME) ?? assert.fail('预装列表里没有输入法组件');
  assert.deepEqual(ime.uses, ['output', 'dictation', 'translation', 'keyboard-engine']);
  assert.deepEqual(Object.fromEntries((ime.uses ?? []).map(name => [name, providersOf(name, IME).sort()])), {
    output: ['yanuo.chatbox', 'yanuo.tts'],
    dictation: ['yanuo.asr'],
    translation: ['yanuo.mt'],
    'keyboard-engine': ['yanuo.windows-ime'],
  });
});

test('预装列表的 replaces：键是 components/ 下组合包的包名，取代的都是组件包的包名、互不重复', () => {
  const { replaces } = readPreinstalled(PRE);
  const names = [...packs.keys()].map(dir => ownPackage(dir)['name']);
  assert.ok(Object.keys(replaces).length > 0);
  for (const [pack, old] of Object.entries(replaces)) {
    assert.ok(names.includes(pack), `${pack} 不是预装的组合包`);
    assert.ok(old.length > 0 && old.every(name => /^@konkon-lab\/foxpanel-component-[a-z0-9-]+$/.test(name)), `${pack} 取代的包名`);
  }
  const all = Object.values(replaces).flat();
  assert.equal(new Set(all).size, all.length);
});

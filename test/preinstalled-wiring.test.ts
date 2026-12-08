import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readPreinstalled } from '../src/main/components/settings.ts';
import { parseManifest, type Manifest } from '../src/shared/manifest.ts';

// 用仓库里的预装列表和预装组件的清单查：components/ 下带清单的文件夹和预装列表一一对上；
// 清单里必需的服务、选用组件的设置项要的服务、输入法会用的服务，预装组件里都有提供的。

const PRE = path.resolve(import.meta.dirname, '..', 'components');
const IME = 'yanuo.ime';

function manifestIn(dir: string): Manifest {
  const r = parseManifest(JSON.parse(fs.readFileSync(path.join(dir, 'component.json'), 'utf8')));
  if (!r.ok) assert.fail(`${dir}：${r.errors.join('；')}`);
  return r.manifest;
}

// components/ 下带清单的文件夹：文件夹名 → 清单
const folders = new Map(fs.readdirSync(PRE, { withFileTypes: true })
  .filter(e => e.isDirectory() && fs.existsSync(path.join(PRE, e.name, 'component.json')))
  .map(e => [e.name, manifestIn(path.join(PRE, e.name))] as const));

// 预装列表里的组件 id，按默认顺序
const listed = readPreinstalled(PRE).ids;

// 预装列表里的组件的清单(列表里有、文件夹没有的不在里面)
const manifests = [...folders.values()].filter(m => listed.includes(m.id));

// 预装组件里清单 provides 有 name 的，不算 except 这个组件
const providersOf = (name: string, except = ''): string[] => manifests.filter(m => m.id !== except && m.provides?.includes(name)).map(m => m.id);

test('预装列表：components/ 下带清单的文件夹都在列表里，列表里的 id 都有文件夹，id 不重复', () => {
  assert.ok(folders.size > 30);
  for (const [name, m] of folders) assert.equal(m.id, `yanuo.${name}`, `components/${name} 的清单 id`);
  const ids = [...folders.values()].map(m => m.id);
  assert.deepEqual(ids.filter(id => !listed.includes(id)), [], '带清单的文件夹不在预装列表里');
  assert.deepEqual(listed.filter(id => !ids.includes(id)), [], '预装列表里的 id 没有文件夹');
  assert.deepEqual(listed.filter((id, i) => listed.indexOf(id) !== i), [], '预装列表里重复的 id');
});

test('预装列表的默认顺序：语言组件里拼音排最前(没选过语言时用第一个开着的)', () => {
  const byId = new Map([...folders.values()].map(m => [m.id, m]));
  assert.equal(listed.find(id => byId.get(id)?.contributes?.['keyboard'] !== undefined), 'yanuo.lang-zh');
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

test('选用组件的设置项：语音合成、语音输入、翻译各有一项，要的服务预装组件里各有两家提供', () => {
  const picks = manifests.flatMap(m => m.settings.flatMap(d => (d.type === 'provider' ? [{ owner: m.id, service: d.service }] : [])));
  assert.deepEqual(picks.map(p => `${p.owner} ${p.service}`).sort(), ['yanuo.asr recognizer', 'yanuo.mt translator', 'yanuo.tts synthesizer']);
  for (const p of picks) assert.notDeepEqual(providersOf(p.service, p.owner), [], `${p.owner} 选用的 ${p.service} 没有预装组件提供`);
  assert.deepEqual(Object.fromEntries(picks.map(p => [p.service, providersOf(p.service, p.owner).sort()])), {
    recognizer: ['yanuo.asr-bailian', 'yanuo.asr-deepseek'],
    synthesizer: ['yanuo.tts-bailian', 'yanuo.tts-deepseek'],
    translator: ['yanuo.mt-bailian', 'yanuo.mt-deepseek'],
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

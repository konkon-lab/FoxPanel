import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Config, isLanguage, loadSettings, readApp, readPanels, readSettings, saveSettings } from '../src/main/settings.ts';
import type { LogLevel } from '../src/shared/public/base.ts';
import type { Settings } from '../src/shared/public/fox.ts';
import { DEFAULT_APP } from '../src/shared/types.ts';

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-config-'));

test('应用设置：缺的项用默认值，名单外的值、类型不对的值修正，缩放限制在 0.5–1.5', () => {
  assert.deepEqual(readApp(undefined), DEFAULT_APP);
  assert.deepEqual(readApp(null), DEFAULT_APP);
  assert.deepEqual(readApp([{ admin: true }]), DEFAULT_APP);
  assert.deepEqual(readApp({ closeAction: 'tray', admin: true, theme: 'dark', zoom: 1.25, autoCheck: false, autoDownload: false, prerelease: false, other: true }),
    { closeAction: 'tray', admin: true, theme: 'dark', zoom: 1.25, gpu: 'high-performance', autoCheck: false, autoDownload: false, prerelease: false });
  assert.deepEqual(readApp({ closeAction: 'hide', theme: 5, admin: 'yes', prerelease: 0 }), DEFAULT_APP);
  assert.equal(DEFAULT_APP.prerelease, true);
  assert.equal(readApp({ zoom: 9 }).zoom, 1.5);
  assert.equal(readApp({ zoom: 0.1 }).zoom, 0.5);
  for (const zoom of ['1.2', Number.NaN, Number.POSITIVE_INFINITY, null]) assert.equal(readApp({ zoom }).zoom, DEFAULT_APP.zoom, String(zoom));
});

test('设置：语言只认 system 和五种界面语言；整份不是对象时全用默认值', () => {
  assert.ok(isLanguage('system'));
  assert.ok(isLanguage('ko'));
  assert.ok(!isLanguage('fr'));
  assert.ok(!isLanguage(undefined));
  for (const raw of [undefined, null, 5, 'x', []]) {
    const s = readSettings(raw);
    assert.equal(s.language, 'system');
    assert.deepEqual(s.app, DEFAULT_APP);
    assert.deepEqual(s.components.groups, []);
    assert.deepEqual(s.panels, { dark: false });
  }
  const s = readSettings({ language: 'ja', app: { theme: 'light' }, components: { off: 'a.b', groups: ['a.b', 5] } });
  assert.equal(s.language, 'ja');
  assert.equal(s.app.theme, 'light');
  assert.deepEqual(s.components.groups, ['a.b']);
  assert.deepEqual(s.components.off, []);
  assert.equal(readSettings({ language: 'fr' }).language, 'system');
});

test('配置文件：没有文件时用默认设置且不报；保存后读回来一样，不留临时文件', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'config.json');
    const logged: string[] = [];
    const log = (text: string): void => { logged.push(text); };
    const first = loadSettings(file, log);
    assert.equal(logged.length, 0);
    assert.equal(first.language, 'system');
    first.language = 'en';
    first.app = { ...first.app, zoom: 1.2, closeAction: 'quit', gpu: `gpu:${'a'.repeat(64)}` };
    first.components.groups = ['yanuo.keys'];
    saveSettings(file, first);
    assert.deepEqual(fs.readdirSync(dir), ['config.json']);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')) as object), ['settings']);
    assert.deepEqual(loadSettings(file, log), first);
    assert.equal(logged.length, 0);
    // 再次保存：替换已有文件
    first.language = 'ko';
    saveSettings(file, first);
    assert.equal(loadSettings(file, () => undefined).language, 'ko');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('配置文件：config.json 正被别的句柄开着时保存仍成功，不留临时文件', () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'config.json');
    const s = loadSettings(file, () => undefined);
    saveSettings(file, s);
    const fd = fs.openSync(file, 'r');
    try {
      s.language = 'ja';
      s.components.groups = ['yanuo.keys'];
      saveSettings(file, s);
    } finally {
      fs.closeSync(fd);
    }
    assert.deepEqual(fs.readdirSync(dir), ['config.json']);
    assert.deepEqual(loadSettings(file, () => undefined), s);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('配置文件：不是 JSON 或内容不是对象时用默认设置，写一行警告并留一份 .bad', () => {
  for (const content of ['{ "settings": { "language": "ja"', 'null', '5', '[]']) {
    const dir = tmp();
    try {
      const file = path.join(dir, 'config.json');
      fs.writeFileSync(file, content);
      const logged: [string, LogLevel | undefined][] = [];
      const s = loadSettings(file, (text, level) => logged.push([text, level]));
      assert.equal(s.language, 'system', content);
      assert.deepEqual(s.app, DEFAULT_APP, content);
      assert.equal(logged.length, 1, content);
      assert.equal(logged[0]?.[1], 'warn', content);
      assert.equal(fs.readFileSync(`${file}.bad`, 'utf8'), content);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('配置文件：0.4 保存在组件配置里的界面语言、应用设置、组件来源、安装脚本和开发者模式移到核心的位置，以组件配置里的为准，其余各项不变', t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const gpu = `gpu:${'b'.repeat(64)}`;
  const others = { 'a.b': { language: 'fr', theme: 'x' } };
  // 退出前最后一次选择的关闭方式只在组件的配置里
  fs.writeFileSync(file, JSON.stringify({ settings: {
    language: 'ja', app: { ...DEFAULT_APP, theme: 'dark', zoom: 1.2, gpu },
    components: {
      groups: ['a.b'], market: { registry: 'https://registry.npmjs.org', scripts: true },
      config: {
        ...others, 'yanuo.window-market': { registry: 'https://example.com' }, 'yanuo.window-components': { devMode: true },
        'yanuo.window-settings': { language: 'ko', theme: 'dark', closeAction: 'quit', zoom: 9, autoCheck: 'x' },
      },
    },
  } }));
  const s = loadSettings(file, () => undefined);
  assert.equal(s.language, 'ko');
  assert.deepEqual(s.app, { ...DEFAULT_APP, theme: 'dark', closeAction: 'quit', zoom: 1.5, gpu });
  assert.deepEqual(s.components.market, { registry: 'https://example.com', scripts: true });
  assert.equal(s.components.devMode, true);
  assert.deepEqual(s.components.config, others);
  assert.deepEqual(s.components.groups, ['a.b']);
  // 保存一次之后，核心的值不再受组件配置影响
  saveSettings(file, { ...s, language: 'en', app: { ...s.app, closeAction: 'tray' } });
  const again = loadSettings(file, () => undefined);
  assert.deepEqual([again.language, again.app.closeAction, again.components.config], ['en', 'tray', others]);
});

test('配置文件：0.4 单独保存的组件顺序里，分组树未列出的组件依次排在顶层最后；已列出的位置不变，0.3 的分组成员同样算列出', t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const read = (components: object): unknown => {
    fs.writeFileSync(file, JSON.stringify({ settings: { components } }));
    return loadSettings(file, () => undefined).components.groups;
  };
  const group = { id: 'g', name: '组', items: ['a.b', 'a.c'] };
  const order = ['b.z', 'a.c', 'a.b', 5, 'b.a'];
  assert.deepEqual(read({ order, groups: [group, 'c.c'], config: {} }), [group, 'c.c', 'b.z', 'b.a']);
  assert.deepEqual(read({ order, groups: [{ id: 'g', name: '组', ids: ['a.b', 'a.c'] }] }), [group, 'b.z', 'b.a']);
  assert.deepEqual(read({ order, groups: [] }), ['b.z', 'a.c', 'a.b', 'b.a']);
  assert.deepEqual(read({ order: 'a.b', groups: [group] }), [group]);
  // 保存之后不含 order
  const saved = loadSettings(file, () => undefined);
  saveSettings(file, saved);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('"order"'));
});

test('当前的设置：改动保存成功后生效并通知一次，没写的键保持原来的引用，通知时文件已写入', t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const sent: Settings[] = [];
  const stored: Settings[] = [];
  const config = new Config({
    file, log: () => undefined,
    changed: s => {
      sent.push(s);
      stored.push(loadSettings(file, () => undefined));
    },
  });
  const before = config.value;
  assert.deepEqual([before.language, before.app, fs.existsSync(file)], ['system', DEFAULT_APP, false]);
  config.update({ language: 'ja', panels: { dark: true } });
  assert.deepEqual([config.value.language, config.value.panels], ['ja', { dark: true }]);
  assert.equal(config.value.components, before.components);
  assert.equal(config.value.app, before.app);
  assert.equal(before.language, 'system');
  assert.deepEqual(sent, [config.value]);
  assert.deepEqual(stored, [config.value]);
});

test('当前的设置：配置文件所在的文件夹不存在、保存失败时抛出异常，设置不变、不通知', () => {
  const dir = tmp();
  let sent = 0;
  const config = new Config({ file: path.join(dir, 'config.json'), log: () => undefined, changed: () => { sent++; } });
  const before = config.value;
  fs.rmSync(dir, { recursive: true, force: true });
  assert.throws(() => config.update({ language: 'en' }), { code: 'ENOENT' });
  assert.equal(config.value, before);
  assert.equal(sent, 0);
});

test('面板的外观：只有写了 true 才是深色，别的都是浅色；存进配置文件后读回来一样', () => {
  assert.deepEqual(readPanels({ dark: true }), { dark: true });
  for (const raw of [undefined, null, 5, [], {}, { dark: false }, { dark: 'true' }, { dark: 1 }, [{ dark: true }]]) assert.deepEqual(readPanels(raw), { dark: false }, JSON.stringify(raw));
  // 多余的键不予保留
  assert.deepEqual(readPanels({ dark: true, extra: 1 }), { dark: true });
  const dir = tmp();
  try {
    assert.deepEqual(readSettings({ panels: { dark: true } }).panels, { dark: true });
    const file = path.join(dir, 'config.json');
    const s = loadSettings(file, () => undefined);
    assert.deepEqual(s.panels, { dark: false });
    s.panels = { dark: true };
    saveSettings(file, s);
    assert.deepEqual(loadSettings(file, () => undefined).panels, { dark: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

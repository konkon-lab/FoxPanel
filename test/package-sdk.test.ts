// 包根清单的 sdk：仓库里的各份均适用于当前程序；不适用的一份不盖住能用的另一份。

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_VERSION } from '../scripts/pack-component.ts';
import { loadPackage, MANIFEST } from '../src/main/components/package.ts';
import { ComponentProject } from '../src/main/components/project.ts';
import { ComponentStore } from '../src/main/components/store.ts';
import { PACK_FILE } from '../src/shared/pack.ts';
import type { ComponentSettings } from '../src/shared/public/components.ts';
import { writeComponent } from './comp-helpers.ts';
import { writePack } from './pack-helpers.ts';
import { APP, SDK } from './sdk-fixture.ts';
import { EMPTY, windowComponents } from './store-views.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function temp(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-sdk-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('仓库里的组件和组合包：包根清单的 sdk 均适用于当前程序版本', () => {
  const dirs = ['components', 'dev', 'examples'].flatMap(group => {
    const at = path.join(ROOT, group);
    return fs.readdirSync(at).map(name => path.join(at, name)).filter(dir => [MANIFEST, PACK_FILE].some(file => fs.existsSync(path.join(dir, file))));
  });
  assert.ok(dirs.length > 45, `扫到 ${dirs.length} 个包`);
  assert.deepEqual(dirs.flatMap(dir => {
    const r = loadPackage(dir, APP_VERSION);
    return r.ok ? [] : [[path.relative(ROOT, dir), r.reason]];
  }), []);
});

test('读包：版本适用时给出范围和内容；组合包按 pack.json 的 sdk 判断，不适用时不检查里面的组件', t => {
  const root = temp(t);
  const single = loadPackage(writeComponent(root, 'test.x'), '0.5.3');
  assert.deepEqual([single.ok && single.sdk, single.ok && single.items.map(i => i.manifest.id)], [SDK, ['test.x']]);
  const dir = writePack(path.join(root, 'pack'), { members: ['test.main', { id: 'test.tts', extra: { future: 1 } }] });
  assert.deepEqual(loadPackage(dir, '0.6.0'), {
    ok: false, reason: { kind: 'appNew', range: SDK }, name: 'Pack', version: '1.0.0', ids: ['test.main', 'test.tts'],
  });
  assert.deepEqual(loadPackage(dir, APP), {
    ok: false, reason: { kind: 'invalid', errors: ['tts：未知字段 future'] }, name: 'Pack', version: '1.0.0', ids: ['test.main', 'test.tts'],
  });
});

test('读包：清单里提供的服务的版本应为 x.y.z 格式，要用的服务的版本应为含有版本的范围，几处不合格时各报一条；组合包里的组件同样检查', t => {
  const root = temp(t);
  const invalid = (dir: string): string[] | null => {
    const r = loadPackage(dir, APP);
    return !r.ok && r.reason.kind === 'invalid' ? r.reason.errors : null;
  };
  const provides = { good: { version: '1.0.0-beta.1' }, none: {}, short: { version: '1.0' }, range: { version: '^1.0.0' } };
  const requires = {
    any: {}, wide: { version: '^1.2.0 || ^2.0.0' }, blank: { version: ' ' }, word: { version: 'latest' }, never: { optional: true, version: '>2.0.0 <1.0.0' },
  };
  const errors = [
    'provides 中 short 的 version 应为 x.y.z 格式', 'provides 中 range 的 version 应为 x.y.z 格式',
    'requires 中 blank 的 version 应为版本范围(如 ^1.2.0)', 'requires 中 word 的 version 应为版本范围(如 ^1.2.0)', 'requires 中 never 的范围 >2.0.0 <1.0.0 不含任何版本',
  ];
  assert.deepEqual(invalid(writeComponent(root, 'test.x', { provides, requires })), errors);
  const pack = writePack(path.join(root, 'pack'), { members: ['test.main', { id: 'test.tts', extra: { provides, requires } }] });
  assert.deepEqual(invalid(pack), errors.map(e => `tts：${e}`));
  const good = { provides: { good: provides.good, none: {} }, requires: { any: {}, wide: requires.wide } };
  const ok = loadPackage(writeComponent(root, 'test.y', good), APP);
  assert.deepEqual(ok.ok && ok.items.map(i => ({ provides: i.manifest.provides, requires: i.manifest.requires })), [good]);
});

test('扫描：开发文件夹里的主窗口外壳不适用于当前程序时，仍加载已安装的一份，并列出不能使用的一份和原因', t => {
  const root = temp(t);
  const dir = path.join(root, 'installed');
  const pkg = '@test/foxpanel-component-shell';
  const shell = (version: string, sdk: string): Record<string, unknown> => ({ page: undefined, window: 'window.js', version, sdk });
  writeComponent(path.join(dir, 'node_modules'), 'test.shell', shell('1.0.0', SDK), pkg);
  const work = writeComponent(path.join(root, 'work'), 'test.shell', shell('2.0.0', '^0.6.0-beta.1'));
  const project = new ComponentProject(dir, () => undefined);
  const store = new ComponentStore({ version: '0.5.3', project, preinstalled: path.join(root, 'pre'), log: () => undefined });
  store.scan([work], { [pkg]: '1.0.0' });
  assert.deepEqual(store.unusable.map(u => [u.folder, u.version, u.ids, u.reason]), [[work, '2.0.0', ['test.shell'], { kind: 'appOld', needs: '0.6.0-beta.1' }]]);
  assert.deepEqual([store.get('test.shell')?.manifest.version, store.get('test.shell')?.source], ['1.0.0', { kind: 'npm', name: pkg }]);
  const settings: ComponentSettings = { ...EMPTY, groups: ['test.shell'] };
  assert.deepEqual(windowComponents(store, settings).map(c => c.id), ['test.shell']);
  // 适用的程序版本运行同样的文件夹：加载开发文件夹里的一份
  const next = new ComponentStore({ version: '0.6.0', project, preinstalled: path.join(root, 'pre'), log: () => undefined });
  next.scan([work], { [pkg]: '1.0.0' });
  assert.deepEqual([next.get('test.shell')?.manifest.version, next.unusable.map(u => u.reason)], ['2.0.0', [{ kind: 'appNew', range: SDK }]]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeActions, readFragment, writeMerged } from '../src/xr/actions.ts';
import { APP_STRINGS, appManifest } from '../src/xr/app.ts';
import { APP_KEY, simpleActions, writeActions } from './xr-runtime-helpers.ts';

const binding = (set: string, extra: Record<string, unknown> = {}): unknown => ({
  controller_type: 'knuckles', app_key: 'someone.else',
  bindings: { [set]: { sources: [{ path: '/user/hand/right/input/trigger', mode: 'button', inputs: { click: { output: `${set}/in/click` } } }] }, ...extra },
});

test('动作清单：各组件的动作集、动作、本组件的各语言名字合在一份里；各组件同一种手柄的绑定按动作集合并，app_key 换成应用键', () => {
  const merged = mergeActions([
    { component: 'a.one', actions: simpleActions('one'), bindings: { knuckles: binding('/actions/one'), vive_controller: binding('/actions/one') } },
    { component: 'b.two', actions: simpleActions('two'), bindings: { knuckles: binding('/actions/two') } },
  ], APP_KEY);
  assert.deepEqual(merged.warnings, []);
  assert.deepEqual([...merged.sets], [['/actions/one', 'a.one'], ['/actions/two', 'b.two']]);
  assert.deepEqual(merged.actions.get('b.two')?.map(a => a.type), ['boolean', 'vector2', 'vibration']);
  const m = merged.manifest;
  assert.deepEqual(m['default_bindings'], [{ controller_type: 'knuckles', binding_url: 'bindings_knuckles.json' }, { controller_type: 'vive_controller', binding_url: 'bindings_vive_controller.json' }]);
  assert.equal((m['actions'] as unknown[]).length, 6);
  assert.deepEqual((m['action_sets'] as { name: string }[]).map(s => s.name), ['/actions/one', '/actions/two']);
  assert.deepEqual(m['localization'], [{ language_tag: 'en_us', '/actions/one': 'one', '/actions/one/in/Click': 'Click', '/actions/two': 'two', '/actions/two/in/Click': 'Click' }]);
  const k = merged.bindings['knuckles'];
  assert.equal(k?.['app_key'], APP_KEY);
  assert.deepEqual(Object.keys(k?.['bindings'] as object), ['/actions/one', '/actions/two']);
});

test('动作清单：动作集和别的组件的重名、动作不在自己的动作集里、种类不对时这个组件整份不收；绑定别人的动作集的那一段不收', () => {
  const merged = mergeActions([
    { component: 'a.one', actions: simpleActions('one'), bindings: { knuckles: binding('/actions/one', { '/actions/two': {} }) } },
    { component: 'b.copy', actions: simpleActions('one'), bindings: {} },
    { component: 'c.wrong', actions: { action_sets: [{ name: '/actions/c' }], actions: [{ name: '/actions/one/in/X', type: 'boolean' }] }, bindings: {} },
    { component: 'd.type', actions: { action_sets: [{ name: '/actions/d' }], actions: [{ name: '/actions/d/in/X', type: 'vibration' }] }, bindings: {} },
    { component: 'e.bad', actions: [], bindings: {} },
    { component: 'f.long', actions: { action_sets: [{ name: `/actions/${'f'.repeat(60)}` }], actions: [] }, bindings: {} },
  ], APP_KEY);
  assert.deepEqual([...merged.actions.keys()], ['a.one']);
  assert.equal(merged.warnings.length, 6);
  assert.match(merged.warnings[0] ?? '', /a\.one: bindings_knuckles\.json binds \/actions\/two/);
  assert.match(merged.warnings[1] ?? '', /b\.copy: action set \/actions\/one is taken by a\.one/);
  assert.match(merged.warnings[2] ?? '', /c\.wrong: 动作 \/actions\/one\/in\/X 不在本组件的动作集里/);
  assert.match(merged.warnings[3] ?? '', /d\.type: .*种类和 in \/ out 不符/);
  assert.match(merged.warnings[4] ?? '', /e\.bad: actions\.json 应为对象/);
  assert.match(merged.warnings[5] ?? '', /f\.long: 动作集 .* 写法不对/);
});

test('动作清单的文件：读组件包的 vr/ 文件夹；写到数据文件夹的 xr/，内容没变时不算变，多出的旧绑定文件删掉', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-actions-'));
  const f = writeActions(root, 'a.one', simpleActions('one'), { knuckles: binding('/actions/one') });
  fs.writeFileSync(path.join(root, 'a.one', 'vr', 'readme.txt'), 'x');
  const got = readFragment('a.one', f.dir);
  assert.deepEqual(Object.keys(got?.bindings ?? {}), ['knuckles']);
  assert.equal(readFragment('b.none', path.join(root, 'nothing')), null);
  const out = path.join(root, 'xr');
  const merged = mergeActions(got ? [got] : [], APP_KEY);
  assert.equal(writeMerged(out, merged).changed, true);
  assert.equal(writeMerged(out, merged).changed, false);
  assert.ok(fs.existsSync(path.join(out, 'bindings_knuckles.json')));
  assert.equal(writeMerged(out, mergeActions([], APP_KEY)).changed, true);
  assert.deepEqual(fs.readdirSync(out), ['actions.json']);
});

test('应用清单：名字和说明和 resources/vr/manifest.vrmanifest 的一样；源码运行时带启动参数，没有时不写', () => {
  const file = new URL('../resources/vr/manifest.vrmanifest', import.meta.url);
  const shipped = JSON.parse(fs.readFileSync(file, 'utf8')) as { applications: { strings: unknown }[] };
  assert.deepEqual(shipped.applications[0]?.strings, APP_STRINGS);
  const base = { appKey: 'k', exe: 'C:/x.exe', actions: 'C:/data/xr/actions.json' };
  const withArgs = appManifest({ ...base, args: 'D:/app' }) as { applications: Record<string, unknown>[] };
  assert.equal(withArgs.applications[0]?.['arguments'], 'D:/app');
  assert.equal(withArgs.applications[0]?.['is_dashboard_overlay'], true);
  const bare = appManifest({ ...base, args: '' }) as { applications: Record<string, unknown>[] };
  assert.equal('arguments' in (bare.applications[0] ?? {}), false);
});

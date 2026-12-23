import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { ComponentStore } from '../src/main/components/store.ts';
import type { Manifest } from '../src/shared/manifest.ts';
import { bundleEntry, componentCodes, relayCalls } from './component-bundles.ts';

// 用仓库里预装组件和示例组件的源码查：主进程部分(main 入口打包后的代码)需要键盘状态和操作时经由远程服务 keyboard；
// 组件进程中没有 kb 服务(属于页面)，上下文中也没有 keyboard，任何组件均不使用。清单里的声明由 test/remote-names.test.ts 核对。

const ROOT = path.resolve(import.meta.dirname, '..');
const IME = 'yanuo.ime';

// 上下文上的 kb(ctx.kb、inject 里的 'kb')和 keyboard(ctx.keyboard)；清单的 contributes.keyboard 是提供给服务的数据，不计入
const ROOT_KEYBOARD = /\.kb\b|(?<!\bcontributes)\.keyboard\b|(['"`])kb\1/;

function manifestIn(dir: string): Manifest {
  const r = ComponentStore.read(dir);
  if (!r.ok) assert.fail(`${dir}：${r.errors.join('；')}`);
  return r.manifest;
}

test('主进程组件：都不用上下文上的 kb 和 keyboard；用远程服务 keyboard 的是语音输入、手柄输入和 Windows 输入法，提供它的只有输入法', async () => {
  const remote: string[] = [];
  const serving: string[] = [];
  let checked = 0;
  for (const { manifest, entries } of componentCodes(['components', 'examples'])) {
    const entry = entries.get('main');
    if (!entry) continue;
    checked++;
    const { text } = await bundleEntry(entry);
    assert.equal(ROOT_KEYBOARD.exec(text)?.[0], undefined, `${manifest.id} 用了上下文上的 kb 或 keyboard`);
    const calls = relayCalls(text).calls.filter(c => c.name === 'keyboard');
    if (calls.some(c => c.how === 'serve')) serving.push(manifest.id);
    if (calls.some(c => c.how !== 'serve')) remote.push(manifest.id);
  }
  assert.ok(checked >= 9);
  assert.deepEqual(remote.sort(), ['yanuo.asr', 'yanuo.pad-input', 'yanuo.windows-ime']);
  assert.deepEqual(serving, [IME]);
});

test('主进程组件：语音输入没有输入法也能加载，清单写的是 uses，不是 requires；识别服务不用 keyboard；SteamVR 组件不使用 keyboard，清单中两者均不声明', () => {
  const asr = manifestIn(path.join(ROOT, 'components', 'asr'));
  assert.deepEqual([asr.uses, asr.requires], [['recognizer', 'keyboard', 'osc'], undefined]);
  for (const name of ['bailian', 'deepseek']) {
    const recognizer = manifestIn(path.join(ROOT, 'components', name, 'asr'));
    assert.deepEqual(recognizer.uses, ['usage'], name);
    assert.ok(!recognizer.requires?.includes('keyboard'), name);
  }
  const vr = manifestIn(path.join(ROOT, 'components', 'steamvr'));
  assert.deepEqual([vr.uses, vr.requires, vr.provides], [undefined, undefined, ['panels']]);
});

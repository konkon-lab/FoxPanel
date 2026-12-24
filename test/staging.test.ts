// 暂存文件夹(src/main/components/staging.ts)：整个文件夹的替换，和失败时目标位置的内容。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STAGING, Staging } from '../src/main/components/staging.ts';

// 写一个文件夹：文件名 → 内容
function folder(dir: string, files: Record<string, string>): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
}

const read = (dir: string): Record<string, string> => Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));

function rig(t: TestContext): { root: string; dest: string; staging: Staging; logs: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-staging-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const logs: string[] = [];
  return { root, dest: path.join(root, '@scope', 'name'), staging: new Staging(root, text => logs.push(text)), logs };
}

test('暂存文件夹：目标不存在时直接换上，存在时整个替换，旧文件不残留；用完后删除', t => {
  const { root, dest, staging, logs } = rig(t);
  folder(staging.fresh, { a: '1', old: '1' });
  staging.swapIn(dest);
  assert.deepEqual(read(dest), { a: '1', old: '1' });
  staging.clear();
  folder(staging.fresh, { a: '2' });
  staging.swapIn(dest);
  assert.deepEqual(read(dest), { a: '2' });
  staging.dispose();
  assert.deepEqual([fs.readdirSync(root), logs], [['@scope'], []]);
});

test('暂存文件夹：目标里的文件被占用时改名失败，旧文件夹保持完整', t => {
  const { dest, staging } = rig(t);
  folder(dest, { a: '1', b: '1' });
  folder(staging.fresh, { a: '2' });
  const held = fs.openSync(path.join(dest, 'b'), 'r');
  try {
    assert.throws(() => staging.swapIn(dest), /EPERM|EBUSY|EACCES/);
    assert.deepEqual(read(dest), { a: '1', b: '1' });
  } finally {
    fs.closeSync(held);
  }
});

test('暂存文件夹：新文件夹换不上时把旧的改回；没有旧文件夹时目标仍不存在', t => {
  const { root, dest, staging } = rig(t);
  folder(dest, { a: '1' });
  // 没有备好内容：第二次改名失败
  fs.mkdirSync(path.join(root, STAGING));
  assert.throws(() => staging.swapIn(dest), /ENOENT/);
  assert.deepEqual(read(dest), { a: '1' });
  assert.throws(() => staging.swapIn(path.join(root, 'none')), /ENOENT/);
  assert.equal(fs.existsSync(path.join(root, 'none')), false);
});

test('暂存文件夹：无法删除时 dispose 只记警告，clear 抛出异常', t => {
  const { root, staging, logs } = rig(t);
  const busy = t.mock.method(fs, 'rmSync', () => { throw new Error('EBUSY'); });
  staging.dispose();
  assert.throws(() => staging.clear(), /EBUSY/);
  busy.mock.restore();
  assert.deepEqual(logs, [`cannot remove ${path.join(root, STAGING)}: EBUSY`]);
});

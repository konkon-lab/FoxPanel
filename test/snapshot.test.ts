// 另存与恢复(src/main/components/snapshot.ts)：另存完整的标记，和恢复时对各种改动的处理。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Snapshot } from '../src/main/components/snapshot.ts';

// 文件夹 dir 里的全部文件：相对位置(以 / 分隔) → 内容
function read(dir: string): Record<string, string> {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name));
  return Object.fromEntries(files.sort().map(f => [path.relative(dir, f).replaceAll('\\', '/'), fs.readFileSync(f, 'utf8')]));
}

function write(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

// 另存 dir 里的 list.json、lock(另存时不存在)、子文件夹里的 state/built、state/absent(另存时不存在)和 modules/，modules/.staging 除外
function rig(t: TestContext): { dir: string; store: string; snapshot: Snapshot; logs: string[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-snapshot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'project');
  const store = path.join(root, 'store');
  const logs: string[] = [];
  write(dir, { 'list.json': '1', 'other.txt': '1', 'state/built': '1', 'state/cache': '1', 'modules/a/x.js': '1', 'modules/a/deep/y.js': '1', 'modules/b': '1', 'modules/.staging/new/z.js': '1' });
  const entries = ['modules', 'list.json', 'lock', path.join('state', 'built'), path.join('state', 'absent')];
  return { dir, store, snapshot: new Snapshot(dir, store, entries, [path.join('modules', '.staging')], text => logs.push(text)), logs };
}

test('另存与恢复：缺少的和不同的文件写回，多出的文件和文件夹删除，没有另存的各项和略过的位置保持不变', async t => {
  const { dir, store, snapshot, logs } = rig(t);
  assert.equal(snapshot.complete, false);
  await snapshot.take();
  assert.deepEqual([snapshot.complete, Object.keys(read(path.join(store, 'copy')))], [true, ['list.json', 'modules/a/deep/y.js', 'modules/a/x.js', 'modules/b', 'state/built']]);
  const before = read(dir);
  const kept = fs.statSync(path.join(dir, 'modules/a/x.js')).mtimeMs;

  fs.rmSync(path.join(dir, 'modules/a/deep'), { recursive: true });
  // 文件夹的位置上是文件，文件的位置上是文件夹
  write(dir, { 'modules/a/deep': '2', 'list.json': '22', lock: '2', 'modules/new/n.js': '2', 'modules/.staging/old/o.js': '2', 'other.txt': '2' });
  write(dir, { 'state/built': '22', 'state/absent': '2', 'state/cache': '2' });
  fs.rmSync(path.join(dir, 'modules/b'));
  write(dir, { 'modules/b/inner.js': '2' });
  assert.deepEqual(snapshot.restore(), []);
  assert.deepEqual(read(dir), { ...before, 'other.txt': '2', 'state/cache': '2', 'modules/.staging/old/o.js': '2' });
  assert.deepEqual([fs.existsSync(path.join(dir, 'modules/new')), fs.statSync(path.join(dir, 'modules/a/x.js')).mtimeMs], [false, kept]);
  // 写回的文件修改时间与另存时相同：再恢复一次时没有要写的文件
  const writes = t.mock.method(fs, 'copyFileSync');
  assert.deepEqual([snapshot.restore(), writes.mock.callCount()], [[], 0]);

  snapshot.drop();
  assert.deepEqual([snapshot.complete, fs.existsSync(store), logs], [false, false, []]);
});

test('另存与恢复：另存途中失败时没有标记；再次另存时清除已有的一份', async t => {
  const { dir, store, snapshot } = rig(t);
  const copy = fs.promises.copyFile.bind(fs.promises);
  const full = t.mock.method(fs.promises, 'copyFile', (from: string, to: string) => (path.basename(from) === 'list.json' ? Promise.reject(new Error('ENOSPC')) : copy(from, to)));
  await assert.rejects(snapshot.take(), /ENOSPC/);
  full.mock.restore();
  assert.deepEqual([snapshot.complete, fs.existsSync(path.join(store, 'copy/modules/b'))], [false, true]);
  fs.rmSync(path.join(dir, 'modules/b'));
  await snapshot.take();
  assert.deepEqual([snapshot.complete, Object.keys(read(path.join(store, 'copy')))], [true, ['list.json', 'modules/a/deep/y.js', 'modules/a/x.js', 'state/built']]);
});

test('另存与恢复：一处无法恢复时其余各处仍恢复，返回该处的位置和原因；另存的一份无法删除时只记警告，标记已删除', async t => {
  const { dir, store, snapshot, logs } = rig(t);
  await snapshot.take();
  const before = read(dir);
  write(dir, { 'modules/a/x.js': '22', 'modules/b': '22', 'modules/extra/e.js': '2' });
  const stuck = path.join(dir, 'modules', 'extra');
  const rm = fs.rmSync.bind(fs);
  const busy = t.mock.method(fs, 'rmSync', (at: string, o: fs.RmOptions) => {
    if (at === stuck || at === store) throw new Error('EBUSY');
    rm(at, o);
  });
  assert.deepEqual(snapshot.restore(), [`${stuck}：EBUSY`]);
  assert.deepEqual(read(dir), { ...before, 'modules/extra/e.js': '2' });
  snapshot.drop();
  busy.mock.restore();
  assert.deepEqual([snapshot.complete, logs], [false, [`cannot remove ${store}: EBUSY`]]);
});

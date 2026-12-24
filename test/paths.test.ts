// Windows 自带的程序的路径(src/main/paths.ts)。insideDir 的测试在 components.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { systemProgram } from '../src/main/paths.ts';
import { withSystemRoot } from './system-root.ts';

test('系统自带的程序在 SystemRoot 的 System32 里，可带子文件夹；每次调用时读取环境变量', t => {
  withSystemRoot(t, 'D:\\Win');
  assert.equal(systemProgram('tar.exe'), 'D:\\Win\\System32\\tar.exe');
  assert.equal(systemProgram('WindowsPowerShell\\v1.0\\powershell.exe'), 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

for (const root of [undefined, '', 'Windows', '\\Windows', 'C:']) {
  test(`环境变量 SystemRoot 是 ${root === undefined ? '空缺' : `「${root}」`}时抛出，写明变量名`, t => {
    withSystemRoot(t, root);
    assert.throws(() => systemProgram('tar.exe'), /SystemRoot/);
  });
}

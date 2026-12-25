// 主程序清单的代码页声明(scripts/exe-manifest.ts)。改写可执行文件的一条用 node_modules 里的 electron.exe，尚未下载时跳过。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { declareUtf8, manifestOf, withUtf8CodePage } from '../scripts/exe-manifest.ts';

const ELECTRON = fileURLToPath(new URL('../node_modules/electron/dist/electron.exe', import.meta.url));
const skip = fs.existsSync(ELECTRON) ? false : '没有 node_modules/electron/dist/electron.exe';
const DECLARED = '<asmv3:windowsSettings><activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage></asmv3:windowsSettings>';

// 结构与 electron.exe 的清单相同
const MANIFEST = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">',
  '<asmv3:application xmlns:asmv3="urn:schemas-microsoft-com:asm.v3"><asmv3:windowsSettings xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings"><dpiAware>true/pm</dpiAware></asmv3:windowsSettings></asmv3:application>',
  '<trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo></assembly>',
].join('\n');

test('清单：application 元素的末尾加入 UTF-8 代码页的声明，其余内容不变；已有声明时抛出', () => {
  const after = withUtf8CodePage(MANIFEST);
  assert.equal(after.replace(DECLARED, ''), MANIFEST);
  assert.ok(after.includes(`</asmv3:windowsSettings>${DECLARED}</asmv3:application>`));
  assert.throws(() => withUtf8CodePage(after), /已声明/);
});

test('清单没有 application 元素或有多个时抛出', () => {
  assert.throws(() => withUtf8CodePage('<assembly></assembly>'), /恰好出现一次/);
  assert.throws(() => withUtf8CodePage('<a></asmv3:application></asmv3:application></a>'), /恰好出现一次/);
});

test('electron.exe：改写后的文件里清单带声明，其余内容不变', { skip }, () => {
  const exe = fs.readFileSync(ELECTRON);
  const before = manifestOf(exe);
  assert.ok(!before.includes('activeCodePage'));
  const after = manifestOf(declareUtf8(exe));
  assert.equal(after, withUtf8CodePage(before));
  assert.equal(after.replace(DECLARED, ''), before);
});

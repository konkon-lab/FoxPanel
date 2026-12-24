// 读 C 头文件(scripts/c-headers.ts)：在各版 Windows SDK 里查找头文件，取接口的虚表方法名，去除注释。头文件是临时目录里的假文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { headerReader, methodsOf, sdkHeader, sdkIncludes, withoutComments } from '../scripts/c-headers.ts';

test('头文件：从新到旧查找各版 SDK，较新的一版没有该文件时取旧版的；均没有时为 null，生成脚本读取时抛出异常', t => {
  const kits = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-c-headers-'));
  t.after(() => fs.rmSync(kits, { recursive: true, force: true }));
  const put = (version: string, file: string): void => {
    fs.mkdirSync(path.dirname(path.join(kits, version, file)), { recursive: true });
    fs.writeFileSync(path.join(kits, version, file), version);
  };
  put('10.0.26100.0', 'um/a.h');
  put('10.0.26100.0', 'um/b.h');
  put('10.0.28000.0', 'um/a.h');
  put('wdf', 'um/c.h');
  const includes = sdkIncludes(kits);
  assert.deepEqual(includes.map(dir => path.basename(dir)), ['10.0.28000.0', '10.0.26100.0']);
  assert.deepEqual(['um/a.h', 'um/b.h', 'um/c.h'].map(file => sdkHeader(file, includes)), ['10.0.28000.0', '10.0.26100.0', null]);
  assert.deepEqual(sdkIncludes(path.join(kits, 'none')), []);

  const read = headerReader(path.join(kits, '10.0.26100.0'));
  assert.equal(read('um/a.h'), '10.0.26100.0');
  assert.throws(() => read('um/c.h'), /未找到 um\/c\.h/);
});

test('虚表的方法名：按声明顺序；没有该接口、方法重名时抛出异常', () => {
  const vtable = (name: string, methods: readonly string[]): string =>
    `typedef struct ${name}Vtbl\r\n{\r\n${methods.map(m => `    HRESULT ( STDMETHODCALLTYPE *${m} )( ${name} * This);\r\n`).join('')}} ${name}Vtbl;\r\n`;
  const header = vtable('IOne', ['QueryInterface', 'Start']) + vtable('ITwo', ['QueryInterface', 'Stop', 'Stop']);
  assert.deepEqual(methodsOf(header, 'IOne'), ['QueryInterface', 'Start']);
  assert.throws(() => methodsOf(header, 'ITwo'), /重名/);
  assert.throws(() => methodsOf(header, 'IThree'), /IThreeVtbl/);
});

test('去除注释：两种注释均去除，换行为 LF', () => {
  assert.equal(withoutComments('int a; // one\r\n/* two\r\n three */int b;\r\n'), 'int a; \nint b;\n');
});

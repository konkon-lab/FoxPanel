// 进程代码页能否表示路径(components/ime/src/code-page.ts)：用真的 kernel32 核对几个代码页。

import test from 'node:test';
import assert from 'node:assert/strict';
import koffi from 'koffi';
import { codePages, lostPath, type CodePages } from '../components/ime/src/code-page.ts';

const pages = codePages(koffi);

test('代码页能否表示文字：西欧代码页无法表示中文，简体中文代码页无法表示韩文，UTF-8 均可表示；不以相近的字符代替', () => {
  assert.equal(pages.representable('C:\\Users\\fox\\AppData', 1252), true);
  assert.equal(pages.representable('C:\\Users\\café', 1252), true);
  assert.equal(pages.representable('C:\\Users\\用户', 1252), false);
  assert.equal(pages.representable('C:\\Users\\用户', 936), true);
  assert.equal(pages.representable('C:\\Users\\사용자', 936), false);
  assert.equal(pages.representable('C:\\Users\\사용자\\👋', 65001), true);
  assert.equal(pages.representable('Ａ', 1252), false);
  assert.equal(pages.representable('', 1252), true);
});

test('进程代码页是系统给出的值', () => {
  assert.ok(Number.isInteger(pages.current()) && pages.current() > 0);
});

test('无法表示的路径：给出第一个和进程代码页；均可表示时为 null', () => {
  const western: CodePages = { current: () => 1252, representable: (text, codePage) => pages.representable(text, codePage) };
  assert.deepEqual(lostPath(western, ['C:\\a', 'C:\\用户\\b', 'C:\\사용자']), { codePage: 1252, path: 'C:\\用户\\b' });
  assert.equal(lostPath(western, ['C:\\a', 'D:\\b']), null);
  assert.equal(lostPath({ ...western, current: () => 65001 }, ['C:\\用户']), null);
});

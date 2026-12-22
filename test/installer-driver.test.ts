// 安装脚本 scripts/installer.nsh 中安装、卸载驱动的条件：每个用户仅执行一次安装，用户自行卸载时卸载驱动并删除记录
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..');
const script = fs.readFileSync(path.join(ROOT, 'scripts', 'installer.nsh'), 'utf8');

// 脚本中名为 name 的宏的正文
function macro(name: string): string {
  const found = new RegExp(`!macro ${name}\\r?\\n([\\s\\S]*?)!macroend`).exec(script);
  assert.ok(found, name);
  return found[1] ?? '';
}

test('安装脚本由打包配置引入，文件以 BOM 开头', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { build: { nsis: { include: string } } };
  assert.equal(pkg.build.nsis.include, 'scripts/installer.nsh');
  assert.equal(script.charCodeAt(0), 0xfeff);
});

test('安装：附带驱动包且注册表中无记录时启动程序安装驱动，随后写入记录；不区分全新安装与程序内的更新', () => {
  const body = macro('customInstall');
  const at = (text: string): number => body.indexOf(text);
  assert.ok(at('${If} ${FileExists} "${VIRTUAL_MIC_PACKAGE}"') >= 0);
  assert.ok(at('ReadRegStr $0 HKCU "${VIRTUAL_MIC_REG_KEY}" "${VIRTUAL_MIC_REG_VALUE}"') > 0);
  assert.ok(at('${If} $0 == ""') > at('ReadRegStr'));
  assert.ok(at(`nsExec::Exec '"\${VIRTUAL_MIC_APP}" --virtual-mic-driver=install'`) > at('${If} $0 == ""'));
  assert.ok(at('WriteRegStr HKCU "${VIRTUAL_MIC_REG_KEY}" "${VIRTUAL_MIC_REG_VALUE}" "1"') > at('nsExec::Exec'));
  assert.ok(!body.includes('isUpdated'));
  assert.match(body, /www\.vb-cable\.com/);
});

test('卸载：安装程序运行的卸载不处理；用户自行卸载时启动程序卸载驱动，并删除注册表中的记录', () => {
  const body = macro('customUnInstall');
  const at = (text: string): number => body.indexOf(text);
  assert.ok(at('${IfNot} ${isUpdated}') >= 0);
  assert.ok(at('${GetOptions} $0 "/KEEP_APP_DATA" $1') > 0);
  assert.ok(at(`nsExec::Exec '"\${VIRTUAL_MIC_APP}" --virtual-mic-driver=uninstall'`) > at('/KEEP_APP_DATA'));
  assert.ok(at('DeleteRegValue HKCU "${VIRTUAL_MIC_REG_KEY}" "${VIRTUAL_MIC_REG_VALUE}"') > at('nsExec::Exec'));
});

test('注册表中的记录位于当前用户下的 FoxPanel 键', () => {
  assert.match(script, /!define VIRTUAL_MIC_REG_KEY "Software\\konkon-lab\\FoxPanel"/);
  assert.match(script, /!define VIRTUAL_MIC_REG_VALUE "VirtualMicDriverOffered"/);
});

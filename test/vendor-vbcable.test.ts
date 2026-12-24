// 下载虚拟麦克风驱动包的脚本(scripts/vendor-vbcable.ts)里不联网的部分：地址、记着的字节数和 sha256、包里文件的名单、
// 来源说明的内容、已有文件的判断、解出的文件和名单的比对、失败后的重试。下载和核对在 fetch-verified.test.ts 里测。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SETUP_FILE } from '../src/main/virtual-mic/cable-install.ts';
import { ATTEMPTS, extractPack, mismatch, NOTICE, NOTICE_FILE, PACK, PACKAGE, PAUSE_MS, PRODUCT_URL, retrying, SETUP, TERMS_URL, unpackedPresent, wanted } from '../scripts/vendor-vbcable.ts';
import { listed, sha256, strays } from '../scripts/fetch-verified.ts';
import { systemProgram } from '../src/main/paths.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SHA256 = /^[0-9a-f]{64}$/;
const temp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-vendor-vbcable-'));

test('驱动包：https，按版本号取，记着字节数和 sha256', () => {
  assert.equal(PACK, 46);
  assert.equal(PACKAGE.url, `https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack${PACK}.zip`);
  assert.equal(PACKAGE.bytes, 1_324_680);
  assert.equal(PACKAGE.sha256, 'bc44e8974191a5a2427d6c979e2dab08dbb09925f3f435dfa2f0ba3e45b6eb90');
  assert.match(PACKAGE.sha256, SHA256);
});

test('包里的文件：31 个都在名单里、都在最外层、每个记着 sha256，安装程序是核心找的那个', () => {
  const names = Object.keys(PACKAGE.files);
  assert.equal(names.length, 31);
  assert.equal(new Set(names.map(n => n.toLowerCase())).size, names.length);
  for (const [name, hash] of Object.entries(PACKAGE.files)) {
    assert.match(name, /^[\w.-]+$/);
    assert.match(hash, SHA256, name);
  }
  assert.equal(SETUP, SETUP_FILE);
  assert.ok(names.includes(SETUP));
  // 安装程序、控制面板、说明，Windows 10 的驱动(x64 和 arm64)和它的安装信息、签名
  for (const name of ['VBCABLE_Setup.exe', 'VBCABLE_ControlPanel.exe', 'readme.txt', 'vbMmeCable64_win10.inf', 'vbaudio_cable64_win10.cat', 'vbaudio_cable64_win10.sys', 'vbaudio_cable64arm_win10.sys']) {
    assert.ok(names.includes(name), name);
  }
  assert.deepEqual(names.map(n => path.extname(n)).sort().filter((ext, i, all) => all.indexOf(ext) === i), ['.cat', '.exe', '.ico', '.inf', '.sys', '.txt']);
});

test('该有的文件名单：包里的全部文件加来源说明', () => {
  assert.equal(NOTICE_FILE, 'NOTICE.txt');
  assert.deepEqual(wanted(), [...Object.keys(PACKAGE.files), NOTICE_FILE]);
  assert.equal(new Set(wanted().map(f => f.toLowerCase())).size, wanted().length);
});

test('来源说明：写着产品和作者、版本、来源、捐赠软件、许可条款、捐赠的页面、没带的两个产品', () => {
  assert.equal(PRODUCT_URL, 'https://vb-cable.com');
  assert.equal(TERMS_URL, 'https://vb-audio.com/Services/licensing.htm');
  for (const text of ['VB-CABLE', 'VB-Audio Software', 'Vincent Burel', `Pack ${PACK}`, PACKAGE.url, '捐赠软件', 'donationware', '不是开源软件', 'not open-source', '原样', 'unmodified', TERMS_URL, PRODUCT_URL, 'VB-CABLE A+B', 'VB-CABLE C+D', 'readme.txt']) {
    assert.ok(NOTICE.includes(text), text);
  }
  assert.ok(NOTICE.endsWith('\n'));
  assert.ok(!NOTICE.includes('\r'));
});

test('已有的文件：包里的每个都在、sha256 都对得上才算有', () => {
  const dir = temp();
  assert.equal(unpackedPresent(dir, PACKAGE), false);
  for (const name of Object.keys(PACKAGE.files)) fs.writeFileSync(path.join(dir, name), 'not the real thing');
  assert.equal(unpackedPresent(dir, PACKAGE), false);
  const hash = sha256(Buffer.from('not the real thing'));
  const fake = { ...PACKAGE, files: Object.fromEntries(Object.keys(PACKAGE.files).map(name => [name, hash])) };
  assert.equal(unpackedPresent(dir, fake), true);
  fs.rmSync(path.join(dir, SETUP));
  assert.equal(unpackedPresent(dir, fake), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('解出的文件和名单的比对：多出的、缺的都列出来，子文件夹里的也算多出的', () => {
  const dir = temp();
  const names = Object.keys(PACKAGE.files);
  for (const name of names) fs.writeFileSync(path.join(dir, name), 'x');
  assert.deepEqual(listed(dir), [...names].sort());
  assert.deepEqual(mismatch(listed(dir), PACKAGE), { extra: [], missing: [] });
  fs.rmSync(path.join(dir, 'readme.txt'));
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'readme.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'new.sys'), 'x');
  assert.deepEqual(mismatch(listed(dir), PACKAGE), { extra: ['new.sys', 'sub/readme.txt'], missing: ['readme.txt'] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('解压驱动包：先清空目标文件夹；包里的文件与名单不一致、内容的 sha256 不一致时抛出异常', t => {
  const dir = temp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const zip = path.join(dir, 'pack.zip');
  const out = path.join(dir, 'out');
  fs.writeFileSync(path.join(dir, 'a.sys'), 'a');
  fs.writeFileSync(path.join(dir, 'b.inf'), 'b');
  execFileSync(systemProgram('tar.exe'), ['-a', '-cf', zip, '-C', dir, 'a.sys', 'b.inf']);
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, 'old.sys'), 'x');
  extractPack(zip, out, { ...PACKAGE, files: { 'a.sys': sha256('a'), 'b.inf': sha256('b') } });
  assert.deepEqual(listed(out), ['a.sys', 'b.inf']);
  assert.throws(() => extractPack(zip, out, { ...PACKAGE, files: { 'a.sys': sha256('a'), 'c.cat': sha256('c') } }), /名单里没有的：b\.inf\n {2}包里没有的：c\.cat/);
  assert.throws(() => extractPack(zip, out, { ...PACKAGE, files: { 'a.sys': sha256('a'), 'b.inf': sha256('x') } }), /sha256 不一致：pack\.zip 里的 b\.inf/);
});

test('重试：失败后等一会儿再做，成功就返回，次数用完时抛出最后一次的异常', async () => {
  assert.ok(Number.isInteger(ATTEMPTS) && ATTEMPTS >= 3);
  assert.ok(PAUSE_MS >= 1000);
  const waits: number[] = [];
  const failures: number[] = [];
  const wait = (ms: number): Promise<void> => {
    waits.push(ms);
    return Promise.resolve();
  };
  let calls = 0;
  const flaky = (): Promise<string> => ++calls < 3 ? Promise.reject(new Error(`fail ${calls}`)) : Promise.resolve('done');
  assert.equal(await retrying(flaky, 5, 20, wait, attempt => failures.push(attempt)), 'done');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [20, 20]);
  assert.deepEqual(failures, [1, 2]);

  calls = 0;
  waits.length = 0;
  await assert.rejects(retrying(() => Promise.reject(new Error(`fail ${++calls}`)), 3, 20, wait, () => {}), /fail 3/);
  assert.equal(calls, 3);
  assert.deepEqual(waits, [20, 20]);
});

test('名单以外的文件：换过版本后留下的算，只差大小写的不算', () => {
  const dir = temp();
  for (const file of ['vbcable_setup_x64.exe', 'old.sys', 'notice.txt']) fs.writeFileSync(path.join(dir, file), 'x');
  assert.deepEqual(strays(dir, wanted()), ['old.sys']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('命令和忽略名单：package.json 里有 vendor:vbcable，vendor/vbcable 不进 git、整个进安装包，发版时跑它', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string>; build: { files: string[] } };
  assert.equal(pkg.scripts['vendor:vbcable'], 'node scripts/vendor-vbcable.ts');
  assert.ok(pkg.build.files.includes('vendor/**/*'));
  assert.ok(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/).includes('vendor/vbcable/'));
  const release = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.ok(release.indexOf('npm run vendor:vbcable') > 0 && release.indexOf('npm run vendor:vbcable') < release.indexOf('npm run pack'));
});

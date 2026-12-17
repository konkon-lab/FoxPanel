// 从 src/shared/xr-protocol.fbs 生成 src/shared/xr-protocol.ts：VR 运行时通道里四种消息的 FlatBuffers 读写代码。
// flatc 按版本取官方的 Windows 发布包并核对 sha256，版本和程序依赖的运行库 flatbuffers 相同；flatc 为每个类型各生成一个文件，
// 这里合成一个文件、去掉文件之间的导入。文件头记着 schema 的 sha256，test/xr-protocol.test.ts 据此核对生成的代码没过时。
// 用法：node scripts/gen-xr-protocol.ts

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchVerified, sha256 } from './fetch-verified.ts';

const root = path.resolve(import.meta.dirname, '..');
const SCHEMA = 'src/shared/xr-protocol.fbs';
const OUT = 'src/shared/xr-protocol.ts';
const VERSION = '25.9.23';   // flatc 的版本，和 package.json 里 flatbuffers 的相同
const URL = `https://github.com/google/flatbuffers/releases/download/v${VERSION}/Windows.flatc.binary.zip`;
const ZIP_SHA256 = '3d6383193ecd274f5de544a6e03464a87f581befb9fc1dda9cf508fa3cce3127';
// Windows 自带的 bsdtar，可解 zip
const TAR = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');

const pinned = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies['flatbuffers'];
if (pinned !== VERSION) throw new Error(`package.json 里 flatbuffers 是 ${pinned}，flatc 是 ${VERSION}，两者要相同`);

const cache = path.join(root, 'node_modules', '.cache', `flatc-${VERSION}`);
const zip = path.join(cache, 'flatc.zip');
await fetchVerified(URL, zip, ZIP_SHA256);
const flatc = path.join(cache, 'flatc.exe');
if (!fs.existsSync(flatc)) execFileSync(TAR, ['-xf', zip, '-C', cache]);

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-protocol-'));
try {
  execFileSync(flatc, ['--ts', '-o', work, path.join(root, SCHEMA)], { stdio: ['ignore', 'ignore', 'inherit'] });
  const dir = path.join(work, 'xr');
  const bodies = fs.readdirSync(dir).filter(f => f.endsWith('.ts')).sort().map(f => fs.readFileSync(path.join(dir, f), 'utf8')
    .split('\n').filter(line => !line.startsWith('// automatically generated') && !line.startsWith('/* eslint-disable') && !line.startsWith('import '))
    .join('\n').trim());
  const out = [
    `// 由 scripts/gen-xr-protocol.ts 从 ${SCHEMA} 生成(flatc ${VERSION})，请勿手动修改。`,
    `// schema sha256: ${sha256(fs.readFileSync(path.join(root, SCHEMA)))}`,
    '/* eslint-disable */',
    '',
    "import * as flatbuffers from 'flatbuffers';",
    '',
    ...bodies.map(b => `${b}\n`),
  ].join('\n');
  fs.writeFileSync(path.join(root, OUT), out);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`已生成 ${OUT}`);

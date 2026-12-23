// 导入边界：用仓库自己的 ESLint 配置核对，越界的写法均报出，允许的不报；配置里登记的文件名单不留空项。
// 插件的根目录或文件夹模式写错时一条都不报，只看 lint 通过发现不了，所以用样例核对
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { parse } from 'vue/compiler-sfc';
import { isObject } from '../src/shared/util.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const RULE = 'boundaries/dependencies';

// 只跑导入边界这一条规则，不建类型程序
const eslint = new ESLint({
  cwd: ROOT,
  ruleFilter: ({ ruleId }) => ruleId === RULE,
  overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
});

// 把 code 当成 file 的内容检查，报出几处越界
async function violations(file: string, code: string): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath: path.join(ROOT, file) });
  const messages = result?.messages ?? assert.fail(file);
  assert.deepEqual(messages.filter(m => m.ruleId !== RULE), [], `${file} 解析失败`);
  return messages.length;
}

test('导入边界：组件、组合包、示例、共用代码、核心各自越界的写法都报出', async () => {
  const cases: [label: string, file: string, code: string][] = [
    ['组件 → 别的组件', 'components/asr/src/main.ts', "import { x } from '../../tts/src/gate.ts';"],
    ['只导入类型', 'components/asr/src/main.ts', "import type { x } from '../../tts/src/gate.ts';"],
    ['动态导入', 'components/asr/src/main.ts', "void import('../../tts/src/gate.ts');"],
    ['再导出', 'components/asr/src/main.ts', "export * from '../../tts/src/gate.ts';"],
    ['.vue 里的导入', 'components/window-logs/src/LogsPage.vue', "<script setup lang=\"ts\">\nimport { x } from '../../window-market/src/cards.ts';\n</script>"],
    ['普通组件 → 组合包的共用代码', 'components/asr/src/main.ts', "import { x } from '../../bailian/shared/asr.ts';"],
    ['包内组件 → 别的组合包的共用代码', 'components/bailian/asr/src/main.ts', "import { x } from '../../../deepseek/shared/translate.ts';"],
    ['包内组件 → 包内别的组件', 'components/bailian/asr/src/main.ts', "import { x } from '../../tts/src/main.ts';"],
    ['组合包的共用代码 → 包内组件', 'components/bailian/shared/asr.ts', "import { x } from '../tts/src/main.ts';"],
    ['共用代码 → 组件', 'components/_shared/util.ts', "import { x } from '../tts/src/gate.ts';"],
    ['组件 → 没有登记的核心模块', 'components/asr/src/main.ts', "import { x } from '../../../src/shared/util.ts';"],
    ['开发用的组件 → 组件', 'dev/display-desktop/src/main.ts', "import { x } from '../../../components/tts/src/gate.ts';"],
    ['示例 → 共用代码', 'examples/output-discord/main.js', "import { x } from '../../components/_shared/util.ts';"],
    ['核心 → 组件', 'src/shared/util.ts', "import { x } from '../../components/tts/src/gate.ts';"],
    ['逻辑文件 → electron', 'src/main/app.ts', "import { app } from 'electron';"],
    ['逻辑文件 → electron(动态)', 'src/main/app.ts', "void import('electron');"],
    ['逻辑文件 → electron-updater', 'src/main/updater.ts', "import updater from 'electron-updater';"],
    ['核心别处 → electron', 'src/preload/visible.ts', "import { ipcRenderer } from 'electron';"],
  ];
  for (const [label, file, code] of cases) assert.equal(await violations(file, code), 1, label);
});

test('导入边界：允许的不报——自己的文件、共用代码、本包的共用代码、登记的核心模块、npm 包，登记的文件导入 electron', async () => {
  const cases: [file: string, code: string][] = [
    ['components/asr/src/main.ts', "import { a } from './results.ts';\nimport { b } from '../../_shared/chosen.ts';\nimport { c } from 'cordis';\nimport fs from 'node:fs';"],
    ['components/bailian/asr/src/main.ts', "import { a } from '../../shared/asr.ts';\nimport { b } from '../../../_shared/util.ts';"],
    ['components/window-components/src/tree-drag.ts', "import { a } from '../../../src/shared/groups.ts';"],
    ['components/_shared/mat.ts', "export * from '../../src/shared/xr-mat.ts';"],
    ['dev/display-desktop/src/main.ts', "import { a } from '../../../components/_shared/panels/layout.ts';"],
    ['sdk/index.ts', "import type { a } from '../src/shared/types.ts';\nimport type { b } from './keyboard.ts';"],
    ['src/main/app.ts', "import type { a } from './components/host.ts';\nimport { b } from '../shared/manifest.ts';"],
    ['src/main/window.ts', "import { app } from 'electron';"],
  ];
  for (const [file, code] of cases) assert.equal(await violations(file, code), 0, `${file}：${code}`);
});

// 配置 boundaries/files 里一类文件的名单
async function listed(category: string): Promise<string[]> {
  const config: unknown = await eslint.calculateConfigForFile(path.join(ROOT, 'src/main/app.ts'));
  const settings = isObject(config) && isObject(config['settings']) ? config['settings'] : {};
  const files = settings['boundaries/files'];
  const row: unknown = Array.isArray(files) ? files.find(f => isObject(f) && f['category'] === category) : undefined;
  const pattern = isObject(row) ? row['pattern'] : undefined;
  return Array.isArray(pattern) ? pattern.filter(p => typeof p === 'string') : assert.fail(`配置里没有 ${category} 的名单`);
}

// 目录下的源码：相对仓库根目录的路径 → 它导入的模块名(静态、类型、再导出、动态导入都算，.vue 取脚本部分)
function importsIn(dirs: readonly string[]): Map<string, string[]> {
  const files = dirs.flatMap(dir => fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .map(f => path.posix.join(dir, f.replaceAll('\\', '/'))).filter(f => /\.(?:ts|vue|js)$/.test(f)));
  return new Map(files.map(file => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const { descriptor } = file.endsWith('.vue') ? parse(text) : { descriptor: null };
    const code = descriptor ? `${descriptor.script?.content ?? ''}\n${descriptor.scriptSetup?.content ?? ''}` : text;
    return [file, ts.preProcessFile(code, true, true).importedFiles.map(i => i.fileName)];
  }));
}

test('登记的名单不留空项：每个能导入 electron 的文件都导入了它，每个登记的核心模块都有组件或共用代码导入', async () => {
  const electron = [...importsIn(['src'])].filter(([, names]) => names.some(n => n === 'electron' || n === 'electron-updater')).map(([file]) => file);
  assert.deepEqual(electron.sort(), (await listed('electron')).sort());
  const used = [...importsIn(['components', 'dev', 'examples'])].flatMap(([file, names]) => names.filter(n => n.startsWith('.')).map(n => path.posix.join(path.posix.dirname(file), n)));
  const inlined = await listed('inlined');
  assert.deepEqual(inlined.filter(file => !used.includes(file)), []);
});

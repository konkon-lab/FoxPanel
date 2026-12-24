// ESLint 扁平配置：只开能抓真 bug 的规则和各部分源码的导入边界，风格交给 review，类型交给 tsc。

import fs from 'node:fs';
import path from 'node:path';
import boundaries from 'eslint-plugin-boundaries';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import pluginVue from 'eslint-plugin-vue';
import vueParser from 'vue-eslint-parser';

const correctnessRules = {
  'no-async-promise-executor': 'error',
  'no-compare-neg-zero': 'error',
  'no-cond-assign': 'error',
  'no-constant-condition': ['error', { checkLoops: false }],
  'no-dupe-else-if': 'error',
  'no-duplicate-case': 'error',
  'no-fallthrough': 'error',
  'no-new-func': 'error',
  'no-self-assign': 'error',
  'no-self-compare': 'error',
  'no-sparse-arrays': 'error',
  'no-unsafe-finally': 'error',
  'no-unsafe-optional-chaining': 'error',
  'use-isnan': 'error',
};

// 组件、开发用的组件和共用的代码能导入的核心源码：src/shared 的几个纯模块、存盘文件的读写和 src/native 的原生调用公共部分，打包时内联进组件，运行时没有往来
const INLINED = ['src/shared/data-file.ts', 'src/shared/fault-window.ts', 'src/shared/groups.ts', 'src/shared/names.ts', 'src/shared/xr-mat.ts', 'src/native/com.ts', 'src/native/ffi.ts', 'src/native/vtables.ts'];

// 能导入 electron 的文件：主进程的入口、适配文件和两个 preload
const ELECTRON = [
  'src/main/main.ts', 'src/main/window.ts', 'src/main/pages.ts', 'src/main/panel-window.ts', 'src/main/desktop.ts', 'src/main/components/protocol.ts',
  'src/preload/preload.ts', 'src/preload/page.ts',
];
const ELECTRON_PACKAGES = ['electron', 'electron-updater'];

// 组合包的文件夹名：components/ 下带 pack.json 的
const components = path.join(import.meta.dirname, 'components');
const packs = `{${fs.readdirSync(components).filter(name => fs.existsSync(path.join(components, name, 'pack.json'))).join(',')},}`;

// 源码的一块：type 类别，pattern 文件夹，capture 是 pattern 里各个 * 的名字
const part = (type, pattern, capture = []) => ({ type, pattern, capture, partialMatch: false });
const PARTS = ['component', 'member', 'packShared', 'dev'];

// 导入边界：同一块之内随意；跨块只允许 policies 列出的几种，npm 包和 Node 的模块不限(electron 除外)
const boundaryRules = {
  files: ['src/**/*.{ts,vue}', 'sdk/**/*.ts', 'components/**/*.{ts,vue,js}', 'dev/**/*.{ts,js}', 'examples/**/*.js'],
  plugins: { boundaries },
  settings: {
    'import/resolver': { node: { extensions: ['.ts', '.vue', '.js'] } },
    'boundaries/root-path': import.meta.dirname,
    'boundaries/legacy-templates': false,
    'boundaries/elements': [
      part('common', 'components/_shared'),
      part('packShared', `components/${packs}/shared`, ['pack']),
      part('member', `components/${packs}/*`, ['pack', 'name']),
      part('component', 'components/*', ['name']),
      part('dev', 'dev/*', ['name']),
      part('example', 'examples/*', ['name']),
      part('core', 'src'),
      part('sdk', 'sdk'),
    ],
    'boundaries/files': [{ pattern: INLINED, category: 'inlined' }, { pattern: ELECTRON, category: 'electron' }, { pattern: 'src/shared/public/*.ts', category: 'public' }],
  },
  rules: {
    'boundaries/dependencies': ['error', {
      default: 'disallow',
      checkAllOrigins: true,
      checkInternals: false,
      message: '这里不能导入它(各部分源码的导入范围见 .github/CONTRIBUTING.md 的「代码约定」)',
      policies: [
        { allow: { to: { module: { origin: ['external', 'core'] } } } },
        // 组件、组合包的共用代码、开发用的组件 → components/_shared；包内组件 → 本包的 shared/；它们都可以用登记的核心模块
        { from: { element: { type: PARTS } }, allow: { to: { element: { type: 'common' } } } },
        { from: { element: { type: 'member' } }, allow: { to: { element: { type: 'packShared', captured: { pack: '{{ from.element.captured.pack }}' } } } } },
        { from: { element: { type: ['common', ...PARTS] } }, allow: { to: { file: { categories: 'inlined' } } } },
        // 公开类型在 src/shared/public/：SDK 只从那里导入核心的类型，核心自己也从那里取，不经 SDK
        { from: { element: { type: 'sdk' } }, allow: { to: { file: { categories: 'public' } } } },
        { from: { element: { type: 'core' } }, disallow: { to: { module: { source: '@konkon-lab/foxpanel-sdk' } } } },
        // electron 只给登记的文件
        { from: { element: { type: 'core' } }, disallow: { to: { module: { source: ELECTRON_PACKAGES } } } },
        { from: { file: { categories: 'electron' } }, allow: { to: { module: { source: ELECTRON_PACKAGES } } } },
      ],
    }],
  },
};

// 主进程的逻辑文件不直接用全局计时器和当前时间，由依赖给出(Clock)，测试里用手动推进的时钟；入口、适配文件和系统时钟除外
const TIMERS = ['setTimeout', 'setInterval', 'setImmediate', 'clearTimeout', 'clearInterval', 'clearImmediate'];
const CLOCK = 'src/main/clock.ts';
const clockMessage = '主进程里的计时和当前时间由依赖给出(src/main/clock.ts 的 Clock)';
const clockRules = {
  files: ['src/main/**/*.ts'],
  ignores: [...ELECTRON, CLOCK],
  rules: {
    'no-restricted-globals': ['error', { globals: TIMERS.map(name => ({ name, message: clockMessage })), checkGlobalObject: true }],
    'no-restricted-properties': ['error', ...['Date', 'performance'].map(object => ({ object, property: 'now', message: clockMessage }))],
  },
};

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  boundaryRules,
  clockRules,
  // .vue 模板规则：只开能抓错的 essential 级别
  ...pluginVue.configs['flat/essential'],
  {
    files: ['**/*.ts', '**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
      },
      globals: { ...globals.node, ...globals.browser },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      ...correctnessRules,
      'vue/multi-word-component-names': 'off',
      // 相对导入写完整的扩展名(Node 直接跑 .ts 时不会补)
      'no-restricted-imports': ['error', {
        patterns: [{ regex: '^\\.{1,2}/.*(?<!\\.(ts|vue|css|json|svg|png))$', message: '相对导入要写完整的扩展名(.ts / .vue)' }],
      }],
      // promise 必须 await、.catch() 或用 void 标明不关心结果
      // node:test 的 test() 由测试运行器等待，不算浮空
      '@typescript-eslint/no-floating-promises': ['error', {
        allowForKnownSafeCalls: [{ from: 'package', name: 'test', package: 'node:test' }],
      }],
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
);

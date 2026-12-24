// 组件项目(数据文件夹的 components/，见 docs/market.md)：package.json 的 dependencies 是装着的组件包(预装组件和从市场装的)，
// 程序里读写这个文件的只有这里。在 Node 子进程中运行自带的 yarn.cjs(程序里是 Electron 的 utilityProcess)；同一时间仅执行一个任务，
// 安装失败时项目文件和该包的文件夹恢复为执行前的内容。

import fs from 'node:fs';
import path from 'node:path';
import type { Log } from '../logs.ts';
import { readDataFile, replaceFile } from '../../shared/data-file.ts';
import { errorText, stringMap } from '../../shared/util.ts';
import { hasDependencies, installedPackages } from './package.ts';
import { Staging } from './staging.ts';

const TIMEOUT_MS = 10 * 60_000;   // 单个 yarn 任务的最长运行时间(毫秒)
const TAIL = 20;                  // 出错时报出最后这么多行输出
const SOURCE = 'market';          // 运行日志里的来源
// 输出里说明失败原因的行：yarn 的 YN0001(异常)、YN0035(网络请求失败)、YN0082(没有符合的版本)、YN0016(远端没有这个包)，和带 Error 的行
const ERROR_LINE = /YN0001|YN0035|YN0082|YN0016|Error/;

export interface YarnDeps {
  dir: string;                    // 组件项目目录
  yarn: string;                   // yarn.cjs 的路径
  fork: YarnFork;                 // 启动 Node 子进程运行脚本
  registry(): string;             // 下载组件的仓库地址
  trusted?(): string[];           // 不受 yarn 的「发布不满一天的版本不装」限制的包名(预装组件)
  scripts(): boolean;             // 是否执行包里的安装脚本
  setTimer(fn: () => void, ms: number): () => void;   // 过 ms 毫秒调 fn；返回取消函数
  log: Log;
}

// 启动 Node 子进程运行脚本：输出经管道传出，退出时提供退出码
export type YarnFork = (script: string, args: readonly string[], opts: { cwd: string; env: Record<string, string | undefined> }) => YarnProcess;
export interface YarnProcess {
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  kill(): boolean;
  once(event: 'exit', fn: (code: number | null) => void): unknown;
}

const PACKAGE_JSON = 'package.json';
const LOCK = 'yarn.lock';
const NODE_MODULES = 'node_modules';
const STATE = '.yarn-state.yml';         // node_modules 里 yarn 的安装记录：各文件夹装着哪个包的哪个版本
const YARN_DIR = '.yarn';                // yarn 的缓存和全局文件夹所在的文件夹；换版本期间，换版本之前的一份暂存在里面
const PROJECT = 'foxpanel-components';   // 组件项目 package.json 的 name

// 仓库是 http 地址时 yarn 须将其主机列入白名单后才会连接
function httpHost(registry: string): string[] {
  if (!registry.startsWith('http://')) return [];
  try {
    return ['unsafeHttpWhitelist:', `  - ${JSON.stringify(new URL(registry).hostname)}`];
  } catch {
    return [];
  }
}

// .yarnrc.yml 里的 npmPreapprovedPackages：这些包不受 yarn 的版本发布时间限制
function preapproved(names: readonly string[]): string[] {
  return names.length ? ['npmPreapprovedPackages:', ...names.map(n => `  - ${JSON.stringify(n)}`)] : [];
}

export class Yarn {
  private readonly deps: YarnDeps;
  private readonly log: Log;
  private readonly staging: Staging;   // 换版本期间放换版本之前的一份
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: YarnDeps) {
    this.deps = deps;
    this.log = (text, level) => deps.log(text, level, SOURCE);
    this.staging = new Staging(path.join(deps.dir, YARN_DIR), this.log);
  }

  // 项目里的组件包：包名 → 版本范围。package.json 存在而无法读取时，按 node_modules 里装着的包重建并写回
  dependencies(): Record<string, string> {
    const { data, bad } = readDataFile(path.join(this.deps.dir, PACKAGE_JSON), this.log);
    if (!bad) return stringMap(data['dependencies']);
    const found = installedPackages(path.join(this.deps.dir, NODE_MODULES));
    this.setDependencies(found);
    this.log(`${PACKAGE_JSON} rebuilt from node_modules: ${Object.keys(found).length} packages`, 'warn');
    return found;
  }

  // 替换项目的依赖清单，次序照给出的
  setDependencies(dependencies: Record<string, string>): void {
    // type: module：组件文件夹里的入口文件是 ES 模块
    const pkg = { name: PROJECT, private: true, type: 'module', dependencies };
    this.put(PACKAGE_JSON, JSON.stringify(pkg, null, 2) + '\n');
  }

  // 写一个项目文件；内容没有变化时不写
  private put(name: string, text: string): void {
    const file = path.join(this.deps.dir, name);
    try {
      if (fs.readFileSync(file, 'utf8') === text) return;
    } catch {
      // 不存在或无法读取：写入一份
    }
    fs.mkdirSync(this.deps.dir, { recursive: true });
    replaceFile(file, text);
  }

  // 补齐项目文件：package.json(保留 dependencies)、.yarnrc.yml(仓库、安装脚本开关、缓存放在项目里)、空的 yarn.lock
  prepare(): void {
    this.setDependencies(this.dependencies());
    const rc = [
      'nodeLinker: node-modules',
      `enableScripts: ${this.deps.scripts()}`,
      'enableTelemetry: false',
      'enableGlobalCache: false',
      `cacheFolder: ./${YARN_DIR}/cache`,
      `globalFolder: ./${YARN_DIR}/global`,
      // 不报告宿主 SDK 未安装：宿主版本范围在装之前由市场检查
      'logFilters:',
      '  - code: YN0002',
      '    level: discard',
      '  - code: YN0086',
      '    level: discard',
      // 预装组件刚发布的版本也能取到：新版本程序附带当天发布的组件，yarn 须能解析这些组件才能安装其他包
      ...preapproved(this.deps.trusted?.() ?? []),
      `npmRegistryServer: ${JSON.stringify(this.deps.registry())}`,
      ...httpHost(this.deps.registry()),
      '',
    ].join('\n');
    this.put('.yarnrc.yml', rc);
    if (!fs.existsSync(path.join(this.deps.dir, LOCK))) this.put(LOCK, '');
  }

  // 装着的一个包的文件夹
  packageDir(name: string): string {
    return path.join(this.deps.dir, NODE_MODULES, ...name.split('/'));
  }

  // 排队执行一个任务
  private enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    const next = this.queue.then(task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // 卸载一个包，不运行 yarn(不联网)：删除 node_modules 里它的文件夹，并从 dependencies 中移除(文件夹无法删除时依赖清单不动)。
  // yarn.lock 中的对应条目在下次运行 yarn 时清除
  drop(name: string): Promise<void> {
    return this.enqueue(() => {
      fs.rmSync(this.packageDir(name), { recursive: true, force: true });
      const dependencies = this.dependencies();
      delete dependencies[name];
      this.setDependencies(dependencies);
      this.log(`removed ${name}`);
    });
  }

  // 安装一个包的指定版本(已装着时换成该版本)，随后由 check 复核，返回它的结果；复核完成之前不执行别的任务。
  // yarn 失败或 check 抛出异常时恢复执行前的状态(已装着的包保留此前的版本，未装的移除)，异常仍抛出；
  // 包的文件夹无法恢复时，异常的文字里写明其位置
  add<T>(name: string, version: string, check: () => T): Promise<T> {
    return this.enqueue(async () => {
      this.prepare();
      const files = [PACKAGE_JSON, LOCK].map((f): [name: string, text: string] => [f, fs.readFileSync(path.join(this.deps.dir, f), 'utf8')]);
      const dir = this.packageDir(name);
      const had = Object.hasOwn(this.dependencies(), name) && fs.existsSync(dir);
      this.staging.clear();
      // 保留修改时间：换回后入口文件的修改时间不变，组件不重载
      if (had) fs.cpSync(dir, this.staging.fresh, { recursive: true, preserveTimestamps: true });
      let linked = false;   // yarn 运行成功，安装记录里是新版本
      try {
        await this.spawn(['add', `${name}@${version}`]);
        linked = true;
        return check();
      } catch (e) {
        for (const [f, text] of files) this.put(f, text);
        const left = this.putBack(name, had);
        if (linked) await this.relink(name);
        if (left !== null && e instanceof Error) e.message += `；${left}`;
        throw e;
      } finally {
        this.staging.dispose();
      }
    });
  }

  // 把包 name 的文件夹换回暂存的一份，没有暂存时(had 为假)删除；成功时返回 null，文件夹被占用时记错误日志并返回说明。
  // 没有暂存的包不在依赖清单里，残留的文件夹不会被加载，下次运行 yarn 时清除
  private putBack(name: string, had: boolean): string | null {
    const dir = this.packageDir(name);
    try {
      if (had) this.staging.swapIn(dir);
      else fs.rmSync(dir, { recursive: true, force: true });
      return null;
    } catch (e) {
      this.log(`cannot restore ${name}: ${errorText(e)}`, 'error');
      return had ? `文件夹 ${dir} 无法换回此前的版本：${errorText(e)}` : `残留的文件夹 ${dir} 无法删除：${errorText(e)}`;
    }
  }

  // 换回包 name 的文件夹之后，使 yarn 的安装记录与实际内容一致：记录中已有的版本 yarn 不会再次写入，
  // 所以删除记录，下次运行时核对全部文件夹；包用到的 npm 包已随新版本更换或移除，按恢复的项目文件重新安装
  private async relink(name: string): Promise<void> {
    try {
      fs.rmSync(path.join(this.deps.dir, NODE_MODULES, STATE), { force: true });
      if (hasDependencies(this.packageDir(name))) await this.spawn(['install']);
    } catch (e) {
      this.log(`cannot restore the dependencies of ${name}: ${errorText(e)}`, 'error');
    }
  }

  // 运行一条 yarn 命令；失败时抛出带最后几行输出的错误
  private spawn(args: readonly string[]): Promise<void> {
    this.log(`yarn ${args.join(' ')}`);
    return new Promise((resolve, reject) => {
      const env: Record<string, string | undefined> = { ...process.env, YARN_ENABLE_PROGRESS_BARS: '0', YARN_ENABLE_COLORS: '0', YARN_ENABLE_HYPERLINKS: '0' };
      // 执行安装脚本时，脚本里的 node 是 yarn 指向的程序本体，需借助此变量以 Node 方式运行
      if (this.deps.scripts()) env['ELECTRON_RUN_AS_NODE'] = '1';
      let p: YarnProcess;
      try {
        p = this.deps.fork(this.deps.yarn, args, { cwd: this.deps.dir, env });
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      const tail: string[] = [];
      let rest = '';
      const onData = (chunk: Buffer): void => {
        const lines = (rest + chunk.toString('utf8')).split(/\r?\n/);
        rest = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          this.log(line, /YN\d{4}: .*(error|Error)|^Usage Error/.test(line) ? 'warn' : 'info');
          tail.push(line);
          if (tail.length > TAIL) tail.shift();
        }
      };
      p.stdout?.on('data', onData);
      p.stderr?.on('data', onData);
      let timedOut = false;
      const cancelTimeout = this.deps.setTimer(() => {
        timedOut = true;
        p.kill();
      }, TIMEOUT_MS);
      p.once('exit', code => {
        cancelTimeout();
        if (rest.trim()) tail.push(rest);
        if (timedOut) reject(new Error(`yarn 运行超过 ${TIMEOUT_MS / 60_000} 分钟，已停止`));
        else if (code === 0) resolve();
        else reject(new Error(tail.filter(l => ERROR_LINE.test(l)).join('\n') || tail.join('\n') || `yarn 退出码 ${code}`));
      });
    });
  }
}

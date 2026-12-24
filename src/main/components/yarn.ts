// 组件项目(数据文件夹的 components/，见 docs/market.md)：package.json 的 dependencies 是装着的组件包(预装组件和从市场装的)，
// 程序里读写这个文件的只有这里。在 Node 子进程中运行自带的 yarn.cjs(程序里是 Electron 的 utilityProcess)；同一时间仅执行一个任务，失败时 package.json 和 yarn.lock 恢复为执行前的内容。

import fs from 'node:fs';
import path from 'node:path';
import type { Log } from '../logs.ts';
import { readDataFile, replaceFile } from '../../shared/data-file.ts';
import { errorText, stringMap } from '../../shared/util.ts';
import { installedPackages } from './package.ts';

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
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: YarnDeps) {
    this.deps = deps;
  }

  // 项目里的组件包：包名 → 版本范围。package.json 存在而无法读取时，按 node_modules 里装着的包重建并写回
  dependencies(): Record<string, string> {
    const { data, bad } = readDataFile(path.join(this.deps.dir, PACKAGE_JSON), (text, level) => this.deps.log(text, level, SOURCE));
    if (!bad) return stringMap(data['dependencies']);
    const found = installedPackages(path.join(this.deps.dir, 'node_modules'));
    this.setDependencies(found);
    this.deps.log(`${PACKAGE_JSON} rebuilt from node_modules: ${Object.keys(found).length} packages`, 'warn', SOURCE);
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
      'cacheFolder: ./.yarn/cache',
      'globalFolder: ./.yarn/global',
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

  // 一个包在 node_modules 里的文件夹
  folder(name: string): string {
    return path.join(this.deps.dir, 'node_modules', ...name.split('/'));
  }

  // 用户卸载一个包，不运行 yarn(不联网)：删除 node_modules 里它的文件夹，再从 dependencies 中移除。
  // 文件夹无法删除时抛出异常，依赖清单不动，包仍算装着。yarn.lock 中的对应条目在下次运行 yarn 时清除
  drop(name: string): Promise<void> {
    return this.enqueue(() => {
      fs.rmSync(this.folder(name), { recursive: true, force: true });
      this.unlist(name);
      this.deps.log(`removed ${name}`, 'info', SOURCE);
    });
  }

  // 撤回一次未通过校验的安装，不运行 yarn：从 dependencies 中移除该包，再删除它的文件夹。
  // 文件夹无法删除时抛出写明其位置的异常；清单里已没有这个包，残留的文件夹不会被加载，下次运行 yarn 时清除
  withdraw(name: string): Promise<void> {
    return this.enqueue(() => {
      this.unlist(name);
      const folder = this.folder(name);
      try {
        fs.rmSync(folder, { recursive: true, force: true });
      } catch (e) {
        throw new Error(`残留的文件夹 ${folder} 无法删除：${errorText(e)}`, { cause: e });
      }
      this.deps.log(`withdrew ${name}`, 'info', SOURCE);
    });
  }

  // 排队执行一条 yarn 命令；失败时抛出带最后几行输出的错误
  run(args: readonly string[]): Promise<void> {
    return this.enqueue(() => this.exec(args));
  }

  // 等待此前的任务结束后执行 job，此前的任务失败时仍执行
  private enqueue(job: () => void | Promise<void>): Promise<void> {
    const next = this.queue.then(job);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // 从 dependencies 中移除一个包
  private unlist(name: string): void {
    const dependencies = this.dependencies();
    delete dependencies[name];
    this.setDependencies(dependencies);
  }

  private async exec(args: readonly string[]): Promise<void> {
    this.prepare();
    const backup = [PACKAGE_JSON, LOCK].map(f => [f, fs.readFileSync(path.join(this.deps.dir, f), 'utf8')] as const);
    this.deps.log(`yarn ${args.join(' ')}`, 'info', SOURCE);
    try {
      await this.spawn(args);
    } catch (e) {
      for (const [f, text] of backup) this.put(f, text);
      throw e;
    }
  }

  private spawn(args: readonly string[]): Promise<void> {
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
          this.deps.log(line, /YN\d{4}: .*(error|Error)|^Usage Error/.test(line) ? 'warn' : 'info', SOURCE);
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

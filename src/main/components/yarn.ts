// 在组件项目(见 project.ts)里运行自带的 yarn.cjs，用 Node 子进程(程序里是 Electron 的 utilityProcess)；同一时间仅执行一个任务，
// 安装失败时项目文件和该包的文件夹恢复为执行前的内容。

import fs from 'node:fs';
import path from 'node:path';
import type { Log } from '../logs.ts';
import { errorText } from '../../shared/util.ts';
import { hasDependencies, readPackage } from './package.ts';
import { PACKAGE_JSON, type ComponentProject } from './project.ts';
import { Staging } from './staging.ts';

const TIMEOUT_MS = 10 * 60_000;   // 单个 yarn 任务的最长运行时间(毫秒)
const TAIL = 20;                  // 出错时报出最后这么多行输出
const SOURCE = 'market';          // 运行日志里的来源
// 输出里说明失败原因的行：yarn 的 YN0001(异常)、YN0035(网络请求失败)、YN0082(没有符合的版本)、YN0016(远端没有这个包)，和带 Error 的行
const ERROR_LINE = /YN0001|YN0035|YN0082|YN0016|Error/;

export interface YarnDeps {
  project: ComponentProject;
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

const LOCK = 'yarn.lock';
const STATE = '.yarn-state.yml';   // node_modules 里 yarn 的安装记录：各文件夹装着哪个包的哪个版本
const YARN_DIR = '.yarn';          // yarn 的缓存和全局文件夹所在的文件夹；换版本期间，换版本之前的一份暂存在里面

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
    this.staging = new Staging(path.join(deps.project.dir, YARN_DIR), this.log);
  }

  // 上次换版本未完成(yarn 运行或复核期间程序退出)时换回此前的版本，依赖清单写该版本；启动时、读取装着的包之前调用。
  // 无法换回时记错误日志，此前的一份保留在暂存文件夹里
  recover(): void {
    const { project } = this.deps;
    try {
      const dir = this.staging.putBack();
      const pkg = dir === null ? null : readPackage(dir);
      if (pkg) {
        project.write({ ...project.dependencies(), [pkg.name]: pkg.version });
        fs.rmSync(path.join(project.modules, STATE), { force: true });   // 安装记录可能是未完成的版本，下次运行 yarn 时核对全部文件夹
        this.log(`restored ${pkg.name} ${pkg.version} after an interrupted install`, 'warn');
      }
    } catch (e) {
      this.log(`cannot restore the package of an interrupted install: ${errorText(e)}`, 'error');
      return;
    }
    this.staging.dispose();
  }

  // 补齐项目文件：package.json(保留 dependencies)、.yarnrc.yml(仓库、安装脚本开关、缓存放在项目里)、空的 yarn.lock
  prepare(): void {
    const { project } = this.deps;
    project.write(project.dependencies());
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
    project.put('.yarnrc.yml', rc);
    if (!fs.existsSync(path.join(project.dir, LOCK))) project.put(LOCK, '');
  }

  // 排队执行一个任务
  private enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    const next = this.queue.then(task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  // 卸载一个包(见 ComponentProject.drop)，不运行 yarn，不联网；yarn.lock 中的对应条目在下次运行 yarn 时清除
  drop(name: string): Promise<void> {
    return this.enqueue(() => {
      this.deps.project.drop(name);
      this.log(`removed ${name}`);
    });
  }

  // 安装一个包的指定版本(已装着时换成该版本)，随后由 check 复核，返回它的结果；复核完成之前不执行别的任务。
  // yarn 失败或 check 抛出异常时恢复执行前的状态(已装着的包保留此前的版本，未装的移除)，异常仍抛出；
  // 包的文件夹无法恢复时，异常的文字里写明其位置
  add<T>(name: string, version: string, check: () => T): Promise<T> {
    return this.enqueue(async () => {
      this.prepare();
      const { project } = this.deps;
      const files = [PACKAGE_JSON, LOCK].map((f): [name: string, text: string] => [f, fs.readFileSync(path.join(project.dir, f), 'utf8')]);
      const dir = project.folderOf(name);
      const had = Object.hasOwn(project.dependencies(), name) && fs.existsSync(dir);
      this.staging.clear();
      if (had) this.staging.keep(dir);   // 修改时间也保留：换回后入口文件的修改时间不变，组件不重载
      let linked = false;   // yarn 运行成功，安装记录里是新版本
      try {
        await this.spawn(['add', `${name}@${version}`]);
        linked = true;
        return check();
      } catch (e) {
        for (const [f, text] of files) project.put(f, text);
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
    const dir = this.deps.project.folderOf(name);
    try {
      if (had) this.staging.putBack();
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
    const { project } = this.deps;
    try {
      fs.rmSync(path.join(project.modules, STATE), { force: true });
      if (hasDependencies(project.folderOf(name))) await this.spawn(['install']);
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
        p = this.deps.fork(this.deps.yarn, args, { cwd: this.deps.project.dir, env });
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

// 在组件项目(见 project.ts)里运行自带的 yarn.cjs，用 Node 子进程(程序里是 Electron 的 utilityProcess)；同一时间仅执行一个任务，
// 安装是一次完整的事务：运行 yarn 之前把它会改动的内容整份另存(见 snapshot.ts)，失败时恢复为另存时的内容，不联网。

import fs from 'node:fs';
import path from 'node:path';
import type { Log } from '../logs.ts';
import { errorText } from '../../shared/util.ts';
import { NODE_MODULES, PACKAGE_JSON, type ComponentProject } from './project.ts';
import { Snapshot } from './snapshot.ts';
import { STAGING } from './staging.ts';

const TIMEOUT_MS = 10 * 60_000;   // 单个 yarn 任务的最长运行时间(毫秒)
const TAIL = 20;                  // 出错时报出最后这么多行输出
const FAULTS = 3;                 // 错误文字里最多列出这么多处无法恢复的位置，全部各处在运行日志里
const SOURCE = 'market';          // 运行日志里的来源
// 输出里说明失败原因的行：yarn 的 YN0001(异常)、YN0035(网络请求失败)、YN0082(没有符合的版本)、YN0016(远端没有这个包)，和带 Error 的行
const ERROR_LINE = /YN0001|YN0035|YN0082|YN0016|Error/;

export interface YarnDeps {
  project: ComponentProject;
  yarn: string;                   // yarn.cjs 的路径
  fork: YarnFork;                 // 启动 Node 子进程运行脚本
  registry(): string;             // 下载组件的仓库地址
  trusted(): string[];            // 不受 yarn 的「发布不满一天的版本不装」限制的包名(预装组件)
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
const YARN_DIR = '.yarn';   // yarn 的缓存、全局文件夹和安装状态所在的文件夹；安装任务期间，另存的一份在其中的 STAGING 里
// yarn 的安装状态：其中记录各包的安装脚本是否已运行，记录为已运行的 yarn 不运行其安装脚本
const INSTALL_STATE = path.join(YARN_DIR, 'install-state.gz');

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
  // 安装任务期间 yarn 会改动的内容的另存：全部包的文件夹和安装记录、依赖清单、yarn.lock、yarn 的安装状态；预装组件的暂存文件夹不在其中
  private readonly snapshot: Snapshot;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: YarnDeps) {
    this.deps = deps;
    this.log = (text, level) => deps.log(text, level, SOURCE);
    const { dir } = deps.project;
    this.snapshot = new Snapshot(dir, path.join(dir, YARN_DIR, STAGING), [NODE_MODULES, PACKAGE_JSON, LOCK, INSTALL_STATE], [path.join(NODE_MODULES, STAGING)], this.log);
  }

  // 上次的安装任务没有结束(yarn 运行或复核期间程序退出)时，把组件项目恢复为该任务之前的内容并记一行警告；
  // 另存不完整的(复制期间退出，yarn 尚未运行)直接清除。启动时、读取装着的包之前调用
  recover(): void {
    if (!this.snapshot.complete) this.snapshot.drop();
    else if (this.revert() === null) this.log('restored the component project after an interrupted install', 'warn');
  }

  // 把组件项目恢复为另存时的内容，随后作废另存的一份，返回 null。
  // 有无法恢复的位置时逐处记错误日志，另存的一份保留(下一个任务之前或下次启动时再恢复)，返回说明
  private revert(): string | null {
    const faults = this.snapshot.restore();
    if (faults.length) {
      for (const fault of faults) this.log(`cannot restore ${fault}`, 'error');
      const more = faults.length > FAULTS ? ` 等 ${faults.length} 处` : '';
      return `组件项目有内容无法恢复，下次安装、卸载之前或下次启动时继续恢复：${faults.slice(0, FAULTS).join('；')}${more}`;
    }
    try {
      this.snapshot.drop();
    } catch (e) {
      this.log(`cannot remove the saved copy of the component project: ${errorText(e)}`, 'warn');
    }
    return null;
  }

  // 此前的任务留有未能恢复的内容时再恢复一次；仍无法恢复时抛出异常，任务不执行
  private settle(): void {
    if (!this.snapshot.complete) return;
    const left = this.revert();
    if (left !== null) throw new Error(left);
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
      ...preapproved(this.deps.trusted()),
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
      this.settle();
      this.deps.project.drop(name);
      this.log(`removed ${name}`);
    });
  }

  // 安装一个包的指定版本(已装着时换成该版本)，随后由 check 复核，返回它的结果；复核完成之前不执行别的任务。
  // 运行 yarn 之前把组件项目另存一份，无法另存时不运行 yarn。yarn 失败(含超时)或 check 抛出异常时，
  // 组件项目恢复为另存时的内容：各包的文件夹、安装记录、依赖清单、yarn.lock 均与任务之前一致，没有改动的文件修改时间不变；
  // 异常仍抛出，有内容无法恢复时异常的文字里写明位置和原因
  add<T>(name: string, version: string, check: () => T): Promise<T> {
    return this.enqueue(async () => {
      this.settle();
      this.prepare();
      try {
        await this.snapshot.take();
      } catch (e) {
        this.snapshot.drop();
        throw new Error(`安装之前无法另存组件项目，未运行 yarn：${errorText(e)}`);
      }
      try {
        await this.spawn(['add', `${name}@${version}`]);
        const result = check();
        this.snapshot.drop();
        return result;
      } catch (e) {
        const left = this.revert();
        if (left !== null && e instanceof Error) e.message += `；${left}`;
        throw e;
      }
    });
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

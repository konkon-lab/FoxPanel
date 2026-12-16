// 在 utilityProcess 中运行 yarn.cjs。utilityProcess 的进程在脚本执行完毕后不会自动退出，
// 此处等待 yarn 设定最终退出码，且除输出管道和定时器外无其他待处理任务时主动退出。
// 参数：yarn.cjs 的路径，后面是 yarn 的参数。

const POLL_MS = 50;          // 检查 yarn 是否运行结束的间隔
const MAX_WAIT_MS = 60_000;  // 设好退出码后最多再等这么久(删临时文件等)
const RUNNING = 42;          // yarn 运行期间的占位退出码，运行结束后才为实际值

const [yarnFile, ...args] = process.argv.slice(2);
if (!yarnFile) {
  process.stderr.write('yarn-host：缺少 yarn.cjs 的路径\n');
  process.exit(1);
}
// yarn 从 argv[1] 读取自身路径，从 argv[2] 起读取参数
process.argv = [process.argv[0] ?? '', yarnFile, ...args];

const exitCode = (): number | undefined => {
  const v = process.exitCode;
  return v === undefined || v === null ? undefined : Number(v);
};

// yarn 设好最终退出码后，等到没有文件、网络操作，把输出写完再退出
let doneAt = 0;
function check(): void {
  const code = exitCode();
  if (code === undefined || code === RUNNING) {
    setTimeout(check, POLL_MS);
    return;
  }
  doneAt ||= Date.now();
  // 不计定时器：yarn 结束后遗留的定时器在普通 Node 中不阻止退出，仅需等待删除临时文件等文件操作
  const busy = process.getActiveResourcesInfo().filter(r => r !== 'PipeWrap' && r !== 'TTYWrap' && r !== 'Timeout' && r !== 'Immediate');
  if (busy.length && Date.now() - doneAt < MAX_WAIT_MS) {
    setTimeout(check, POLL_MS);
    return;
  }
  process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
}

// yarn.cjs 在加载时即开始运行
require(yarnFile);
setTimeout(check, POLL_MS);

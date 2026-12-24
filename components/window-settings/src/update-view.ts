// 「更新与关于」中版本行右侧的显示内容：更新状态对应的徽标(文案的键、参数、色调)和按钮(动作、是否可用)；
// 新版本弹窗是否显示、左下角文字、主按钮。

// 更新状态里用到的部分
export interface UpdateView {
  state: string;
  version?: string | undefined;
  percent?: number | undefined;
}

export interface Badge {
  key: 'upd.checking' | 'upd.latest' | 'upd.new' | 'upd.downloading' | 'upd.downloaded' | 'upd.downloadedNoVer' | 'upd.failed' | 'upd.dev' | 'upd.none';
  params: Record<string, string | number>;
  tone: 'ok' | 'wait' | 'warn';
}

// 徽标；还没检查过(idle)时没有
export function badgeOf(u: UpdateView): Badge | null {
  switch (u.state) {
    case 'checking': return { key: 'upd.checking', params: {}, tone: 'wait' };
    case 'latest': return { key: 'upd.latest', params: {}, tone: 'ok' };
    case 'available': return { key: 'upd.new', params: { v: u.version ?? '' }, tone: 'wait' };
    case 'downloading': return { key: 'upd.downloading', params: { p: u.percent ?? 0 }, tone: 'wait' };
    case 'downloaded': return u.version ? { key: 'upd.downloaded', params: { v: u.version }, tone: 'ok' } : { key: 'upd.downloadedNoVer', params: {}, tone: 'ok' };
    case 'error': return { key: 'upd.failed', params: {}, tone: 'warn' };
    // 开发版(未打包)
    case 'dev': return { key: 'upd.dev', params: {}, tone: 'wait' };
    // 打包好的程序里没有更新源
    case 'unconfigured': return { key: 'upd.none', params: {}, tone: 'wait' };
    default: return null;
  }
}

export interface UpdateButton {
  action: 'updateInstall' | 'updateDownload' | 'updateCheck';   // 点击时调用的主进程接口(fox 的方法)：已下载 → 重启安装；有新版本未下载 → 下载；其余 → 检查
  text: 'upd.restartInstall' | 'upd.downloadUpdate' | 'upd.checkUpdate';
  disabled: boolean;                                             // 开发版和未配置更新源的版本无法检查更新
}

export function buttonOf(state: string): UpdateButton {
  if (state === 'downloaded') return { action: 'updateInstall', text: 'upd.restartInstall', disabled: false };
  if (state === 'available') return { action: 'updateDownload', text: 'upd.downloadUpdate', disabled: false };
  return { action: 'updateCheck', text: 'upd.checkUpdate', disabled: state === 'dev' || state === 'unconfigured' };
}

// ---------- 新版本弹窗 ----------

// 弹窗是否显示：存在新版本(已发现、下载中、已下载)且版本号已知，该版本本次运行中未被关闭(dismissed 为已关闭的版本)，
// 且不是用户选择跳过的版本(skipped)
export function promptOf(u: UpdateView, dismissed: string | null, skipped: string | null = null): boolean {
  if (u.state !== 'available' && u.state !== 'downloading' && u.state !== 'downloaded') return false;
  return !!u.version && u.version !== dismissed && u.version !== skipped;
}

// 弹窗左下角的进度：下载中显示进度(文字和进度条)，已下载显示一行提示，未下载时不显示
export interface PromptProgress {
  key: 'upd.bgDownloading' | 'upd.ready';
  params: Record<string, number>;
  percent: number | null;   // 进度条的百分比；不画进度条时为 null
}

export function progressOf(u: UpdateView): PromptProgress | null {
  if (u.state === 'downloading') return { key: 'upd.bgDownloading', params: { p: u.percent ?? 0 }, percent: u.percent ?? 0 };
  if (u.state === 'downloaded') return { key: 'upd.ready', params: {}, percent: null };
  return null;
}

// 弹窗的主按钮：已下载 → 重启并安装；下载中 → 重启并安装(不可用)；有新版本未下载 → 下载更新
export function promptButtonOf(state: string): UpdateButton {
  if (state === 'downloading') return { action: 'updateInstall', text: 'upd.restartInstall', disabled: true };
  return buttonOf(state);
}

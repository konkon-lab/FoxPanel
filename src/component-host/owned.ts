// 组件占用的资源：卸载时逐一释放(监听、面板页面、画布页面、状态栏项、远程服务的登记和订阅、VR 运行时的取用)
export class Owned {
  private readonly list = new Set<() => unknown>();
  // 登记一项，返回的函数将其移除并释放
  add(fn: () => unknown): () => void {
    this.list.add(fn);
    return () => {
      this.list.delete(fn);
      fn();
    };
  }
  // 登记一项；forget 仅移除登记、不释放(用于组件已自行释放的项)
  hold(fn: () => unknown): { forget(): void } {
    this.list.add(fn);
    return { forget: () => { this.list.delete(fn); } };
  }
  // 记着的项数
  get size(): number {
    return this.list.size;
  }
  // 按登记的逆序逐项释放；每一项经 run 调(出错由它处理)
  release(run: (fn: () => unknown) => void): void {
    for (const fn of [...this.list].reverse()) run(fn);
    this.list.clear();
  }
}

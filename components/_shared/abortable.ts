// 等待异步任务的结果；signal 先中止时停止等待。

// job 的结果；signal 先中止时立刻按它的原因失败(job 照常执行完毕，结果被丢弃)
export function unlessAborted<T>(job: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(signal.reason as Error);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

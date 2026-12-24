import type { TestContext } from 'node:test';

const set = (value: string | undefined): void => {
  if (value === undefined) delete process.env['SystemRoot'];
  else process.env['SystemRoot'] = value;
};

// 测试期间环境变量 SystemRoot 是 value(undefined = 没有设置)，测试结束后恢复
export function withSystemRoot(t: TestContext, value: string | undefined): void {
  const old = process.env['SystemRoot'];
  t.after(() => set(old));
  set(value);
}

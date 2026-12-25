// 组件的设置(ctx.config)的收窄。默认值、范围和选项只写在清单里，宿主交来的值已按清单补全并核对；
// 此处核对类型和组件认识的取值，不合格时抛出：组件加载失败，原因显示在组件页并记进运行日志。

import { isObject } from './util.ts';

type Config = Readonly<Record<string, unknown>>;

// 设置项 key 的值；ok 不接受时抛出，what 是合格的值的说法
export function setting<T>(config: Config, key: string, ok: (v: unknown) => v is T, what: string): T {
  const value = Object.hasOwn(config, key) ? config[key] : undefined;
  if (!ok(value)) throw new Error(`setting "${key}" is not ${what}: ${JSON.stringify(value)}`);
  return value;
}

// 开关
export const toggleSetting = (config: Config, key: string): boolean => setting(config, key, v => typeof v === 'boolean', 'a boolean');

// 文字
export const textSetting = (config: Config, key: string): string => setting(config, key, v => typeof v === 'string', 'text');

// 数字
export const numberSetting = (config: Config, key: string): number => setting(config, key, (v): v is number => Number.isFinite(v), 'a number');

// 整数：清单里步长是整数(未写时为 1)的数字
export const integerSetting = (config: Config, key: string): number => setting(config, key, (v): v is number => Number.isInteger(v), 'an integer');

// 选项：choices 是组件认识的值，与清单里的选项相同
export const choiceSetting = <T extends string>(config: Config, key: string, choices: readonly T[]): T =>
  setting(config, key, (v): v is T => (choices as readonly unknown[]).includes(v), `one of ${choices.join(', ')}`);

// 多行表格：columns 是各列的名字，与清单里的相同；每行各列均为文字
export const rowsSetting = <K extends string>(config: Config, key: string, columns: readonly K[]): Record<K, string>[] => {
  const isRow = (v: unknown): v is Record<K, string> => isObject(v) && columns.every(k => typeof v[k] === 'string');
  return setting(config, key, (v): v is Record<K, string>[] => Array.isArray(v) && v.every(isRow), `rows of ${columns.join(', ')}`);
};

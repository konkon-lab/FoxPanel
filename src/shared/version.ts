// 版本号和版本范围：规则同 npm，预发布版本参与比较(组件版本、npm 包版本、程序版本)。

import semver from 'semver';

const ZERO = '0.0.0';
const PRERELEASE = { includePrerelease: true };

// 比较版本号，返回 -1 / 0 / 1：预发布版本低于同号的正式版，后缀按段比较(beta.2 低于 beta.10)；读不出的版本按 0.0.0
export function compareVersions(a: string, b: string): number {
  return semver.compare(semver.parse(a) ?? ZERO, semver.parse(b) ?? ZERO);
}

// 是否为合格的版本号：x.y.z，可带预发布后缀；不带 v 前缀、构建信息和空白
export const isVersion = (version: string): boolean => semver.valid(version) === version;

// 是否为合格的版本范围：npm 的写法(^、~、>=、||、空格表示「且」等)，空白不算
export const isRange = (range: string): boolean => range.trim() !== '' && semver.validRange(range) !== null;

// 范围里最低的版本；范围不合格或不含任何版本时为 null
export const lowestOf = (range: string): string | null => (isRange(range) ? semver.minVersion(range)?.version ?? null : null);

// 一个版本和一个范围的关系：在范围内(fits)、比范围低(old)、其余不在范围内的(new)
export type Fit = 'fits' | 'old' | 'new';

// 判断版本是否在范围内；版本或范围不合格时抛出
export function fitOf(version: string, range: string): Fit {
  if (!semver.valid(version)) throw new Error(`版本号无效：${version}`);
  if (!isRange(range)) throw new Error(`版本范围无效：${range}`);
  if (semver.satisfies(version, range, PRERELEASE)) return 'fits';
  return semver.ltr(version, range, PRERELEASE) ? 'old' : 'new';
}

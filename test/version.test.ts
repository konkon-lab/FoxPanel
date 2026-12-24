import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, fitOf, isRange, isVersion, lowestOf, type Fit } from '../src/shared/version.ts';

test('版本比较：预发布版本低于同号的正式版，后缀按段比较，读不出的按 0.0.0', () => {
  assert.equal(compareVersions('1.2.0', '1.10.0'), -1);
  assert.equal(compareVersions('2.0.0', '2.0.0-beta.1'), 1);
  assert.equal(compareVersions('2.0.0-beta.2', '2.0.0-beta.10'), -1);
  assert.equal(compareVersions('2.0.0-beta.1', '1.9.9'), 1);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('nope', '0.0.1'), -1);
  assert.equal(compareVersions('nope', '0.0.0'), 0);
});

test('版本号的写法：x.y.z，可带预发布后缀；前缀、构建信息、空白、缺位和多余的 0 不合格', () => {
  for (const version of ['0.0.0', '1.2.3', '10.0.1', '1.0.0-beta.1']) assert.ok(isVersion(version), version);
  for (const version of ['', '1', '1.2', '1.2.x', 'v1.2.3', '=1.2.3', ' 1.2.3', '01.2.3', '1.2.3-01', '1.2.3+5', '^1.2.3', 'latest']) assert.ok(!isVersion(version), version);
});

// 每种写法对各版本的结果
const cases = (versions: readonly string[], rows: Readonly<Record<string, readonly Fit[]>>): void => {
  for (const [range, want] of Object.entries(rows)) assert.deepEqual(versions.map(v => fitOf(v, range)), want, range);
};

test('版本范围：程序版本的常用写法，预发布版本参与比较', () => {
  cases(['0.4.0', '0.5.0-beta.1', '0.5.0-beta.2', '0.5.0', '0.5.3', '0.6.0-beta.1', '0.6.0'], {
    '^0.5.0-beta.1': ['old', 'fits', 'fits', 'fits', 'fits', 'new', 'new'],
    '^0.5.0': ['old', 'old', 'old', 'fits', 'fits', 'new', 'new'],
    '>=0.5.0-beta.1': ['old', 'fits', 'fits', 'fits', 'fits', 'fits', 'fits'],
    '0.5.0-beta.1': ['old', 'fits', 'new', 'new', 'new', 'new', 'new'],
  });
});

test('版本范围：服务版本的常用写法，几段范围之间的版本算太新', () => {
  cases(['1.1.9', '1.2.0', '1.2.9', '1.3.0', '2.0.0', '3.0.0'], {
    '^1.2.0': ['old', 'fits', 'fits', 'fits', 'new', 'new'],
    '>=1.2.0': ['old', 'fits', 'fits', 'fits', 'fits', 'fits'],
    '^1.2.0 || ^2.0.0': ['old', 'fits', 'fits', 'fits', 'fits', 'new'],
    '~1.2.0': ['old', 'fits', 'fits', 'new', 'new', 'new'],
    '1.2.0': ['old', 'fits', 'new', 'new', 'new', 'new'],
    '^1.2.0 || ^3.0.0': ['old', 'fits', 'fits', 'fits', 'new', 'fits'],
  });
});

test('版本范围：空白和无法解析的不合格，判断时抛出；最低版本取各段中最低的', () => {
  for (const range of ['', '  ', 'latest', '^a.b']) {
    assert.ok(!isRange(range), range);
    assert.equal(lowestOf(range), null);
    assert.throws(() => fitOf('1.0.0', range), /版本范围无效/);
  }
  assert.throws(() => fitOf('nope', '*'), /版本号无效/);
  assert.deepEqual(['^0.5.0-beta.1', '^0.5.0 || ^0.4.0', '*', '<0.6.0'].map(lowestOf), ['0.5.0-beta.1', '0.4.0', '0.0.0', '0.0.0']);
});

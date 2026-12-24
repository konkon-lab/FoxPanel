// 包根清单的 sdk：适用的程序版本范围(src/main/components/sdk-range.ts)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSdk, reasonLog, SDK_SINCE } from '../src/main/components/sdk-range.ts';
import type { UnusableReason } from '../src/shared/public/components.ts';

// 不适用的原因；适用时为 null
const issueOf = (sdk: unknown, app: string): UnusableReason | null => {
  const r = checkSdk(sdk, app);
  return r.ok ? null : r.reason;
};
const kindOf = (sdk: unknown, app: string): string | null => issueOf(sdk, app)?.kind ?? null;

test('适用的程序版本：各常用写法对各程序版本的结果', () => {
  const apps = ['0.5.0-beta.1', '0.5.0-beta.2', '0.5.0', '0.5.3', '0.6.0-beta.1', '0.6.0'];
  const table: Record<string, (string | null)[]> = {
    '^0.5.0-beta.1': [null, null, null, null, 'appNew', 'appNew'],
    '^0.5.0': ['appOld', 'appOld', null, null, 'appNew', 'appNew'],
    '>=0.5.0-beta.1': [null, null, null, null, null, null],
    '0.5.0-beta.1': [null, 'appNew', 'appNew', 'appNew', 'appNew', 'appNew'],
  };
  for (const [range, want] of Object.entries(table)) assert.deepEqual(apps.map(app => kindOf(range, app)), want, range);
  assert.deepEqual(checkSdk('^0.5.0-beta.1', '0.5.3'), { ok: true, sdk: '^0.5.0-beta.1' });
});

test('适用的程序版本：程序太旧时给出最低需要的版本，太新时给出范围', () => {
  assert.deepEqual(issueOf('^0.6.0', '0.5.3'), { kind: 'appOld', needs: '0.6.0' });
  assert.deepEqual(issueOf('^0.7.0 || ~0.6.2', '0.5.3'), { kind: 'appOld', needs: '0.6.2' });
  assert.deepEqual(issueOf('^0.5.0-beta.1', '0.6.0'), { kind: 'appNew', range: '^0.5.0-beta.1' });
  assert.deepEqual(issueOf('^0.5.0 || ^0.7.0', '0.6.0'), { kind: 'appNew', range: '^0.5.0 || ^0.7.0' });
  // 只适用于不认识 sdk 的旧程序：同样按程序太新，不算清单有误
  for (const [range, app] of [['^0.4.0-beta.1', '0.5.0'], ['0.4.2', SDK_SINCE], ['<0.6.0', '0.6.0']] as const) assert.deepEqual(issueOf(range, app), { kind: 'appNew', range });
});

test('适用的程序版本：没写和留空算没有写明；写得不对，或含当前程序时还含不认识 sdk 的旧程序，算清单有误', () => {
  for (const sdk of [undefined, '', '  ']) assert.deepEqual(issueOf(sdk, '0.5.0'), { kind: 'missing' }, String(sdk));
  const errorOf = (sdk: unknown, app: string): string => {
    const issue = issueOf(sdk, app);
    return issue?.kind === 'invalid' ? issue.errors.join() : assert.fail(JSON.stringify([sdk, issue]));
  };
  for (const app of [SDK_SINCE, '0.5.0', '0.6.0']) {
    for (const sdk of ['latest', '^a.b', 5, null, ['^0.5.0'], {}]) assert.match(errorOf(sdk, app), /不是版本范围/, JSON.stringify(sdk));
    for (const sdk of ['>=0.4.0', '*', '>=0.5.0-alpha.1']) assert.match(errorOf(sdk, app), /含 0\.5\.0-beta\.1 之前的程序版本/, sdk);
    assert.match(errorOf('>0.6.0 <0.6.0', app), /不含任何版本/);
  }
  for (const sdk of ['<0.6.0', '^0.4.0 || ^0.5.0']) assert.match(errorOf(sdk, '0.5.0'), /含 0\.5\.0-beta\.1 之前的程序版本/, sdk);
});

test('不能使用的原因：日志里的写法', () => {
  const reasons: UnusableReason[] = [{ kind: 'missing' }, { kind: 'appOld', needs: '0.6.0' }, { kind: 'appNew', range: '^0.5.0' }, { kind: 'invalid', errors: ['a', 'b'] }];
  assert.deepEqual(reasons.map(reasonLog), ['sdk is not declared', 'needs app 0.6.0 or later', 'only supports app ^0.5.0', 'a; b']);
});

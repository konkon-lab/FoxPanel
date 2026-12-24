// 不能使用的包在主窗口里的文字：五种界面语言均有各种原因的文案，参数齐全。
import test from 'node:test';
import assert from 'node:assert/strict';
import { define, locale } from './window-a-stub.ts';
import { LOCALES } from '../src/shared/public/base.ts';
import type { UnusablePackage, UnusableReason } from '@konkon-lab/foxpanel-sdk';

const { failureText, reasonText, unusableTitle } = await import('../components/_shared/window/unusable.ts');
const { default: shared } = await import('../components/_shared/window/locales.ts');
define(shared);

const REASONS: [UnusableReason, string[]][] = [
  [{ kind: 'missing' }, []],
  [{ kind: 'appOld', needs: '0.6.0' }, ['0.6.0', '0.5.0']],
  [{ kind: 'appNew', range: '^0.4.0' }, ['^0.4.0', '0.5.0']],
  [{ kind: 'invalid', errors: ['甲', '乙'] }, ['甲；乙']],
];

test('不能使用的原因：各语言的文字互不相同，带需要的版本、适用范围、当前程序版本和清单的错误', t => {
  t.after(() => { locale.value = 'zh-Hans'; });
  for (const [reason, parts] of REASONS) {
    const texts = LOCALES.map(lang => {
      locale.value = lang;
      return reasonText(reason);
    });
    assert.equal(new Set(texts).size, LOCALES.length, reason.kind);
    for (const text of texts) {
      assert.ok(!/comp\.unusable|[{}]/.test(text), text);
      for (const part of parts) assert.ok(text.includes(part), text);
    }
  }
});

test('不能使用的包：名称按界面语言取，后面是版本；安装失败时另带原因，其他失败用给出的错误', t => {
  t.after(() => { locale.value = 'zh-Hans'; });
  const unusable: UnusablePackage = { name: { 'zh-Hans': '时钟', en: 'Clock' }, version: '1.2.0', ids: ['a.clock'], reason: { kind: 'appOld', needs: '0.6.0' } };
  assert.equal(unusableTitle(unusable), '时钟 1.2.0');
  assert.equal(failureText({ ok: false, unusable }), `时钟 1.2.0 · ${reasonText(unusable.reason)}`);
  locale.value = 'en';
  assert.equal(unusableTitle(unusable), 'Clock 1.2.0');
  assert.equal(unusableTitle({ name: 'clock.zip', version: null }), 'clock.zip');
  assert.equal(failureText({ ok: false, error: 'EBUSY' }), 'EBUSY');
});

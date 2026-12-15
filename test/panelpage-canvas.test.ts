import test from 'node:test';
import assert from 'node:assert/strict';
import { shallowRef } from 'vue';
import type { PartSize } from '@konkon-lab/foxpanel-sdk';
import { i18nService, look } from '../src/panel/look.ts';
import { slotService } from '../src/panel/slot.ts';

// 模拟元素：子元素
class El {
  children: string[] = [];
  replaceChildren(): void { this.children = []; }
}

test('i18n 服务：界面语言取本页的外观，文案按该语言获取，缺少该语言时回退到其他语言', () => {
  Object.assign(look, { dark: false, locale: 'zh-Hans' });
  const text = { 'zh-Hans': '译文', en: 'Translation' };
  assert.deepEqual([i18nService.locale, i18nService.text(text), i18nService.text('plain')], ['zh-Hans', '译文', 'plain']);
  Object.assign(look, { locale: 'en' });
  assert.deepEqual([i18nService.locale, i18nService.text(text)], ['en', 'Translation']);
  Object.assign(look, { locale: 'ja' });
  assert.equal(i18nService.locale, 'ja');
  assert.ok(['译文', 'Translation'].includes(i18nService.text(text)));
});

test('组件自己的元素：mount 在元素里渲染，返回的卸载函数调渲染给的清理函数并清空元素；没给清理函数的只清空', () => {
  const el = new El();
  const slot = slotService(el as unknown as HTMLElement);
  assert.equal(slot.el, el as unknown as HTMLElement);
  const done: string[] = [];
  const unmount = slot.mount(target => {
    assert.equal(target, slot.el);
    el.children.push('sheet');
    return () => { done.push('cleanup'); };
  });
  assert.deepEqual([el.children, done], [['sheet'], []]);
  unmount();
  assert.deepEqual([el.children, done], [[], ['cleanup']]);
  el.children.push('again');
  slot.mount(() => undefined)();
  assert.deepEqual(el.children, []);
});

test('组件自身的元素：上报的大小(收窄后)记录在提供的位置，未提供位置的(不占用插槽的组件)上报无效', () => {
  const wants = shallowRef<PartSize | null>(null);
  const part = slotService(new El() as unknown as HTMLElement, wants);
  part.prefer({ width: 300 });
  assert.deepEqual(wants.value, { width: 300 });
  part.prefer(null);
  assert.equal(wants.value, null);
  const whole = slotService(new El() as unknown as HTMLElement);
  assert.doesNotThrow(() => whole.prefer({ width: 300, height: 200 }));
  assert.equal(wants.value, null);
});

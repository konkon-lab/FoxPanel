// 组件设置的收窄(components/_shared/settings.ts)：合格的值原样返回，类型不符、选项不认识、缺少该项时抛出，错误写明设置项和它的值。
import test from 'node:test';
import assert from 'node:assert/strict';
import { choiceSetting, integerSetting, numberSetting, rowsSetting, textSetting, toggleSetting } from '../components/_shared/settings.ts';

const CONFIG = { on: false, text: '', half: 0.5, count: 3, size: 'small', nan: NaN };

test('合格的值原样返回，包括关闭的开关和空的文字', () => {
  assert.equal(toggleSetting(CONFIG, 'on'), false);
  assert.equal(textSetting(CONFIG, 'text'), '');
  assert.deepEqual([numberSetting(CONFIG, 'half'), numberSetting(CONFIG, 'count'), integerSetting(CONFIG, 'count')], [0.5, 3, 3]);
  assert.equal(choiceSetting(CONFIG, 'size', ['small', 'large']), 'small');
});

test('不合格的值不以默认值代替：抛出的错误写明设置项、应有的类型和实际的值', () => {
  assert.throws(() => toggleSetting(CONFIG, 'count'), { message: 'setting "count" is not a boolean: 3' });
  assert.throws(() => textSetting(CONFIG, 'count'), { message: 'setting "count" is not text: 3' });
  assert.throws(() => numberSetting(CONFIG, 'size'), { message: 'setting "size" is not a number: "small"' });
  assert.throws(() => numberSetting(CONFIG, 'nan'), /setting "nan" is not a number/);
  assert.throws(() => integerSetting(CONFIG, 'half'), { message: 'setting "half" is not an integer: 0.5' });
  assert.throws(() => choiceSetting(CONFIG, 'size', ['large', 'huge']), { message: 'setting "size" is not one of large, huge: "small"' });
});

test('多行表格：每行各列均为文字时原样返回，不是数组、缺列或某格不是文字时抛出', () => {
  const rows = [{ id: 'a', name: '甲' }, { id: 'b', name: '' }];
  assert.deepEqual(rowsSetting({ rows }, 'rows', ['id', 'name']), rows);
  assert.deepEqual(rowsSetting({ rows: [] }, 'rows', ['id']), []);
  assert.throws(() => rowsSetting({ rows: 'a' }, 'rows', ['id']), { message: 'setting "rows" is not rows of id: "a"' });
  assert.throws(() => rowsSetting({ rows }, 'rows', ['id', 'model']), /setting "rows" is not rows of id, model/);
  assert.throws(() => rowsSetting({ rows: [{ id: 1 }] }, 'rows', ['id']), { message: 'setting "rows" is not rows of id: [{"id":1}]' });
});

test('缺少的设置项同样抛出，对象原型上的名字不算设置项', () => {
  assert.throws(() => toggleSetting(CONFIG, 'missing'), { message: 'setting "missing" is not a boolean: undefined' });
  assert.throws(() => numberSetting({}, 'count'), /setting "count" is not a number: undefined/);
  assert.throws(() => textSetting({}, 'constructor'), /setting "constructor" is not text: undefined/);
});

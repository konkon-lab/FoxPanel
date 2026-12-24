import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, nextTick, reactive } from 'vue';
import {
  chosenDirty, chosenPatches, chosenRows, chosenSections, distinctPicks, pickedRows, pickKey, pickLoaded, picksReady, saveSteps, serviceNotices, slotNotices, syncChosen, useChosen,
  type Chosen, type ChosenDrafts,
} from '../components/window-components/src/chosen.ts';
import type { ComponentRow, SettingDef } from '@konkon-lab/foxpanel-sdk';

const provider = (key: string, service: string): SettingDef => ({ key, type: 'provider', label: key, service, default: '' });
const row = (id: string, more: Partial<ComponentRow> = {}): ComponentRow => ({ id, settings: [], config: {}, ...more }) as ComponentRow;

// 语音合成 tts 有主用、备用两个合成服务的设置项和一个翻译的设置项；a、b 提供合成，both 两种都提供，mt 只提供翻译
const tts = (): ComponentRow => row('tts', {
  provides: ['synth'],
  settings: [provider('main', 'synth'), provider('backup', 'synth'), provider('mt', 'translation'), { key: 'volume', type: 'number', label: '音量', default: 1 }],
});
const rows = (): ComponentRow[] => [
  tts(),
  row('a', { provides: ['synth'], config: { speed: 1, voice: 'x', list: [{ id: '1' }] } }),
  row('b', { provides: ['synth'], config: { speed: 2 } }),
  row('both', { provides: ['synth', 'translation'], config: { model: 'm' } }),
  row('mt', { provides: ['translation'], config: {} }),
];
const ids = (list: readonly ComponentRow[]): string[] => list.map(r => r.id);
const find = (list: readonly ComponentRow[], id: string): ComponentRow => list.find(r => r.id === id) ?? assert.fail(`没有 ${id}`);

test('选用的组件：按设置项的顺序，各设置项仅接受提供对应服务且已安装的组件', () => {
  const all = rows();
  const owner = find(all, 'tts');
  assert.deepEqual(ids(chosenRows(owner, { main: 'b', backup: 'a', mt: 'mt' }, all)), ['b', 'a', 'mt']);
  assert.deepEqual(ids(chosenRows(owner, { main: '', backup: 'a' }, all)), ['a']);
  // 没装的、不提供这个服务的、值不是字符串的、别的类型的设置项都不算
  assert.deepEqual(ids(chosenRows(owner, { main: 'gone', backup: 'mt', mt: 'a', volume: 'b' }, all)), []);
  assert.deepEqual(ids(chosenRows(owner, { main: 7, backup: null, mt: ['mt'] }, all)), []);
  assert.deepEqual(ids(chosenRows(owner, {}, all)), []);
});

test('选用的组件：几个设置项选了同一个组件时只出一次，不算这个组件自己', () => {
  const all = rows();
  const owner = find(all, 'tts');
  assert.deepEqual(ids(chosenRows(owner, { main: 'a', backup: 'a' }, all)), ['a']);
  assert.deepEqual(ids(chosenRows(owner, { main: 'both', backup: 'b', mt: 'both' }, all)), ['both', 'b']);
  // tts 自己也提供 synth
  assert.deepEqual(ids(chosenRows(owner, { main: 'tts', backup: 'a' }, all)), ['a']);
});

test('草稿的建立：选中的组件各取一份，和保存着的设置互不相干', () => {
  const all = rows();
  const drafts: ChosenDrafts = {};
  syncChosen(drafts, [find(all, 'a')], all);
  assert.deepEqual(drafts, { a: { draft: { speed: 1, voice: 'x', list: [{ id: '1' }] }, saved: { speed: 1, voice: 'x', list: [{ id: '1' }] } } });
  assert.notEqual(drafts['a']?.draft, find(all, 'a').config);
  assert.notEqual(drafts['a']?.draft['list'], find(all, 'a').config['list']);
  assert.deepEqual(chosenDirty(drafts, find(all, 'a')), []);
  assert.deepEqual(chosenDirty(drafts, find(all, 'b')), []);
  assert.deepEqual(chosenPatches(drafts, all), []);

  // 再次同步时不重新读取已有草稿
  const had = drafts['a'];
  assert.ok(had);
  had.draft['speed'] = 1.5;
  syncChosen(drafts, [find(all, 'a'), find(all, 'b')], all);
  assert.equal(drafts['a']?.draft['speed'], 1.5);
  assert.deepEqual(Object.keys(drafts), ['a', 'b']);
  assert.deepEqual(chosenDirty(drafts, find(all, 'a')), ['speed']);
});

test('草稿的跟随：设置在别处改了时未修改的项随之更新，已修改的项保留', () => {
  const all = rows();
  const a = find(all, 'a');
  const drafts: ChosenDrafts = {};
  syncChosen(drafts, [a], all);
  const had = drafts['a'];
  assert.ok(had);
  had.draft['speed'] = 1.5;

  a.config = { speed: 3, voice: 'y', list: [{ id: '2' }], extra: true };
  syncChosen(drafts, [a], all);
  assert.deepEqual(had.draft, { speed: 1.5, voice: 'y', list: [{ id: '2' }], extra: true });
  assert.deepEqual(had.saved, a.config);
  assert.notEqual(had.saved, a.config);
  assert.deepEqual(chosenDirty(drafts, a), ['speed']);

  // 别处保存的值和草稿里的一样时：该项不计为改动，之后继续跟随
  a.config = { ...a.config, speed: 1.5 };
  syncChosen(drafts, [a], all);
  assert.deepEqual(chosenDirty(drafts, a), []);
  a.config = { ...a.config, speed: 4 };
  syncChosen(drafts, [a], all);
  assert.equal(had.draft['speed'], 4);
});

test('下拉框中被替换的组件：保留草稿并继续跟随，它的改动仍然算没保存并被提交', () => {
  const all = rows();
  const owner = find(all, 'tts');
  const a = find(all, 'a');
  const b = find(all, 'b');
  const drafts: ChosenDrafts = {};
  const draft: Record<string, unknown> = { main: 'a' };
  syncChosen(drafts, chosenRows(owner, draft, all), all);
  const hadA = drafts['a'];
  assert.ok(hadA);
  hadA.draft['speed'] = 1.5;

  // 下拉从 a 换成 b
  draft['main'] = 'b';
  syncChosen(drafts, chosenRows(owner, draft, all), all);
  assert.deepEqual(Object.keys(drafts), ['a', 'b']);
  assert.deepEqual(chosenDirty(drafts, a), ['speed']);
  assert.deepEqual(chosenPatches(drafts, all), [{ kind: 'configs', id: 'a', values: { speed: 1.5 } }]);

  // a 的设置在别处改了：没改过的项照样跟着变
  a.config = { ...a.config, voice: 'z' };
  syncChosen(drafts, chosenRows(owner, draft, all), all);
  assert.equal(hadA.draft['voice'], 'z');
  assert.equal(hadA.draft['speed'], 1.5);

  // b 也改了：两个组件各一条，按取草稿的先后
  const hadB = drafts['b'];
  assert.ok(hadB);
  hadB.draft['speed'] = 0.5;
  assert.deepEqual(chosenPatches(drafts, all), [
    { kind: 'configs', id: 'a', values: { speed: 1.5 } },
    { kind: 'configs', id: 'b', values: { speed: 0.5 } },
  ]);

  // 下拉换回「未选择」：改动还在
  draft['main'] = '';
  syncChosen(drafts, chosenRows(owner, draft, all), all);
  assert.deepEqual(chosenPatches(drafts, all).map(p => p.id), ['a', 'b']);
  assert.equal(b.config['speed'], 2);
});

test('有草稿的组件卸载了：草稿不留，也不提交', () => {
  const all = rows();
  const drafts: ChosenDrafts = {};
  syncChosen(drafts, [find(all, 'a'), find(all, 'b')], all);
  const hadA = drafts['a'];
  assert.ok(hadA);
  hadA.draft['speed'] = 9;
  const left = all.filter(r => r.id !== 'a');
  assert.deepEqual(chosenPatches(drafts, left), []);
  syncChosen(drafts, [find(left, 'b')], left);
  assert.deepEqual(Object.keys(drafts), ['b']);
});

test('要提交的改动：一个组件一条，只带改了的键；改回原值的不提交', () => {
  const all = rows();
  const a = find(all, 'a');
  const drafts: ChosenDrafts = {};
  // 两个设置项选了同一个组件：一份草稿
  syncChosen(drafts, chosenRows(find(all, 'tts'), { main: 'a', backup: 'a' }, all), all);
  assert.deepEqual(Object.keys(drafts), ['a']);
  const had = drafts['a'];
  assert.ok(had);
  had.draft['voice'] = 'y';
  had.draft['list'] = [{ id: '1' }, { id: '2' }];
  assert.deepEqual(chosenDirty(drafts, a), ['voice', 'list']);
  assert.deepEqual(chosenPatches(drafts, all), [{ kind: 'configs', id: 'a', values: { voice: 'y', list: [{ id: '1' }, { id: '2' }] } }]);
  had.draft['voice'] = 'x';
  had.draft['list'] = [{ id: '1' }];
  assert.deepEqual(chosenPatches(drafts, all), []);
});

test('保存的顺序：secret 逐个，本组件的设置一次，再是选用的组件', () => {
  const chosen = [{ kind: 'configs' as const, id: 'a', values: { speed: 1.5 } }, { kind: 'configs' as const, id: 'b', values: { speed: 0.5 } }];
  assert.deepEqual(saveSteps('tts', { apiKey: '  sk-1 ', token: '' }, { main: 'b', volume: 0.5 }, chosen), [
    { kind: 'secret', id: 'tts', key: 'apiKey', value: 'sk-1' },
    { kind: 'secret', id: 'tts', key: 'token', value: '' },
    { kind: 'configs', id: 'tts', values: { main: 'b', volume: 0.5 } },
    { kind: 'configs', id: 'a', values: { speed: 1.5 } },
    { kind: 'configs', id: 'b', values: { speed: 0.5 } },
  ]);
  // 本组件无改动时不含该步骤
  assert.deepEqual(saveSteps('tts', {}, {}, chosen), chosen);
  assert.deepEqual(saveSteps('tts', { apiKey: 'k' }, {}, []), [{ kind: 'secret', id: 'tts', key: 'apiKey', value: 'k' }]);
  assert.deepEqual(saveSteps('tts', {}, {}, []), []);
});

test('保存着的选用关系：服务名和组件都一样的只留一条，选中的组件各一行', () => {
  const all = rows();
  const picks = [
    { name: 'synth', id: 'a', on: true },
    { name: 'synth', id: 'a', on: true },
    { name: 'synth', id: null, on: false },
    { name: 'translation', id: 'both', on: false },
    { name: 'synth', id: 'both', on: false },
    { name: 'synth', id: null, on: false },
    { name: 'synth', id: 'extra', on: true },
  ];
  const distinct = distinctPicks(picks);
  assert.deepEqual(distinct.map(pickKey), ['synth:a', 'synth:', 'translation:both', 'synth:both', 'synth:extra']);
  assert.equal(new Set(distinct.map(pickKey)).size, distinct.length);
  assert.equal(distinct[0], picks[0]);
  // both 被两个服务选中只算一行；不在组件列表里的 extra 没有行
  assert.deepEqual(ids(pickedRows(distinct, all)), ['a', 'both']);
  assert.deepEqual(pickedRows([], all), []);
  assert.deepEqual(distinctPicks([]), []);
});

test('保存着的选用关系都就绪：每一条都选了、选中的在用、没有加载出错才算；有一条不是就不算，一条都没有时算', () => {
  // 列表里的一条选用关系：服务名、选中的组件、它在用没有
  const pick = (name: string, id: string | null, on: boolean): NonNullable<ComponentRow['picks']>[number] => ({ name, id, on });
  const on = pick('synth', 'a', true);
  const all = rows();
  assert.equal(picksReady([], all), true);
  assert.equal(picksReady([on], all), true);
  assert.equal(picksReady([on, pick('translation', 'mt', true)], all), true);
  // 没选
  assert.equal(picksReady([pick('synth', null, false)], all), false);
  assert.equal(picksReady([on, pick('translation', null, false)], all), false);
  // 选了，选中的没在用(关着、它必需的服务没有)
  assert.equal(picksReady([pick('synth', 'a', false)], all), false);
  assert.equal(picksReady([pick('synth', 'b', false), on], all), false);
  // 选中的开着，但它的主进程部分加载出错
  const broken = all.map(r => (r.id === 'a' ? { ...r, error: 'boom' } : r));
  assert.deepEqual([pickLoaded(on, all), pickLoaded(on, broken), pickLoaded(pick('synth', 'b', true), broken)], [true, false, true]);
  assert.equal(picksReady([on], broken), false);
  assert.equal(picksReady([pick('synth', 'b', true), on], broken), false);
  // 不重复的各条里有一条没就绪也不算
  assert.equal(picksReady(distinctPicks([on, on, pick('synth', null, false)]), all), false);
  assert.equal(picksReady(distinctPicks([on, on]), all), true);
});

test('清单 provides 里各服务名的提示：没在用、提供了两种；选用关系没有都就绪时「提供了」的不出，没在用的仍显示', () => {
  const service = (more: Partial<ComponentRow>): ComponentRow => row('s', { provides: ['synth', 'extra'], ...more });
  const provided = (name: string) => ({ name, text: 'cp.providesService', tone: 'ok' });
  const will = (name: string) => ({ name, text: 'cp.willProvide', tone: 'info' });
  assert.deepEqual(serviceNotices(service({ active: true }), true, []), [provided('synth'), provided('extra')]);
  assert.deepEqual(serviceNotices(service({ active: true }), false, []), []);
  assert.deepEqual(serviceNotices(service({ active: false }), true, []), [will('synth'), will('extra')]);
  assert.deepEqual(serviceNotices(service({ active: false }), false, []), [will('synth'), will('extra')]);
  assert.deepEqual(serviceNotices(row('plain', { active: true }), true, []), []);
});

// 提供 synth 的三个组件：s 为当前查看的组件，r1、r2 是别的提供者
const serving = (name: string, on: boolean, rivals: number) => ({ name, serving: on, rivals });
const synth = (id: string, more: Partial<ComponentRow>): ComponentRow => row(id, { provides: ['synth'], active: true, ...more });

test('服务没有别的在用的提供者：生效时是「提供了」；没生效(选用记录里是一个没在用的组件)时是警告色调的「当前选用的不是此组件」，带选用', () => {
  const alone = synth('s', { serves: [serving('synth', true, 0)] });
  assert.deepEqual(serviceNotices(alone, true, [alone]), [{ name: 'synth', text: 'cp.providesService', tone: 'ok' }]);
  assert.deepEqual(serviceNotices(alone, false, [alone]), []);
  const idle = synth('s', { serves: [serving('synth', false, 0)] });
  assert.deepEqual(serviceNotices(idle, true, [idle]), [{ name: 'synth', text: 'cp.notChosen', tone: 'warn', choose: { kind: 'choose', service: 'synth', id: 's' } }]);
  const off = synth('s', { active: false, serves: [serving('synth', false, 0)] });
  assert.deepEqual(serviceNotices(off, true, [off]), [{ name: 'synth', text: 'cp.willProvide', tone: 'info' }]);
});

test('服务有别的在用的提供者、生效的是这个组件：「提供了」，不带选用', () => {
  const s = synth('s', { serves: [serving('synth', true, 2)] });
  const all = [s, synth('r1', { serves: [serving('synth', false, 2)] }), synth('r2', { serves: [serving('synth', false, 2)] })];
  assert.deepEqual(serviceNotices(s, true, all), [{ name: 'synth', text: 'cp.providesService', tone: 'ok' }]);
  assert.deepEqual(serviceNotices(s, false, all), []);
});

test('服务有别的在用的提供者、生效的是别的组件：「当前选用的不是此组件」带选用它的改动', () => {
  const choose = { kind: 'choose', service: 'synth', id: 's' };
  const s = synth('s', { serves: [serving('synth', false, 1)] });
  const all = [synth('r1', { serves: [serving('synth', true, 1)] }), s];
  assert.deepEqual(serviceNotices(s, true, all), [{ name: 'synth', text: 'cp.notChosen', tone: 'info', choose }]);
  assert.deepEqual(serviceNotices(s, false, all), [{ name: 'synth', text: 'cp.notChosen', tone: 'info', choose }]);
});

test('服务有别的在用的提供者、一个生效的都没有：「尚未选用」是警告的色调，带选用它的改动', () => {
  const choose = { kind: 'choose', service: 'synth', id: 's' };
  const s = synth('s', { serves: [serving('synth', false, 1)] });
  const all = [s, synth('r1', { serves: [serving('synth', false, 1)] }), row('other', { provides: ['extra'], active: true, serves: [serving('extra', true, 0)] })];
  assert.deepEqual(serviceNotices(s, true, all), [{ name: 'synth', text: 'cp.noneChosen', tone: 'warn', choose }]);
  // 列表中仅其自身一行生效时也视为没有
  assert.deepEqual(serviceNotices(s, true, [{ ...s, serves: [serving('synth', true, 1)] }]), [{ name: 'synth', text: 'cp.noneChosen', tone: 'warn', choose }]);
});

test('各服务名分别判断：一项需要选用，另一项无需选用，没在用的组件不带选用', () => {
  const s = row('s', { provides: ['synth', 'extra'], active: true, serves: [serving('synth', false, 1), serving('extra', true, 0)] });
  const all = [s, synth('r1', { serves: [serving('synth', true, 1)] })];
  assert.deepEqual(serviceNotices(s, true, all), [
    { name: 'synth', text: 'cp.notChosen', tone: 'info', choose: { kind: 'choose', service: 'synth', id: 's' } },
    { name: 'extra', text: 'cp.providesService', tone: 'ok' },
  ]);
  const off = { ...s, active: false };
  assert.deepEqual(serviceNotices(off, true, [off, all[1] ?? assert.fail()]), [
    { name: 'synth', text: 'cp.willProvide', tone: 'info' },
    { name: 'extra', text: 'cp.willProvide', tone: 'info' },
  ]);
});

// 面板 id 的一行，slots 为插槽名 → 所属的面板；挂进插槽 of 的部件的一行
const panel = (id: string, slots: Record<string, string | null>, active = true): ComponentRow =>
  row(id, { form: 'panel', active, slots: Object.entries(slots).map(([name, owner]) => ({ name, key: `panel:${name}`, owner })) });
const part = (of: string, active = true): ComponentRow => row(`part.${of}`, { form: 'part', of, active });
const moves = (id: string, ...names: string[]) => names.map(name => ({ kind: 'choose', service: `panel:${name}`, id }));

test('未显示于本面板的部件：显示于同一块面板的合为一条，写明该面板，带移至本面板的改动；归本面板的插槽没有提示', () => {
  const mini = panel('mini', { candidates: 'classic', textfield: 'classic', extra: 'mini' });
  const classic = panel('classic', { candidates: 'classic', textfield: 'classic' });
  const all = [classic, mini, part('candidates'), part('textfield'), part('extra')];
  const notices = slotNotices(mini, all);
  assert.deepEqual(notices.map(n => [n.panel, n.slots.map(s => s.name)]), [['classic', ['candidates', 'textfield']]]);
  assert.deepEqual(notices[0]?.choose, moves('mini', 'candidates', 'textfield'));
  assert.deepEqual(slotNotices(classic, all), []);
  // 停用的面板、不是面板的组件没有提示
  assert.deepEqual(slotNotices(panel('mini', { candidates: 'classic' }, false), all), []);
  assert.deepEqual(slotNotices(part('candidates'), all), []);
});

test('未显示于本面板的部件：未显示于任何面板的、显示于不同面板的各一条', () => {
  const mini = panel('mini', { candidates: null, textfield: 'classic', layout: null });
  const notices = slotNotices(mini, [mini, part('candidates'), part('textfield'), part('layout')]);
  assert.deepEqual(notices.map(n => [n.panel, n.slots.map(s => s.name)]), [[null, ['candidates', 'layout']], ['classic', ['textfield']]]);
  assert.deepEqual(notices.map(n => n.choose), [moves('mini', 'candidates', 'layout'), moves('mini', 'textfield')]);
});

test('未显示于本面板的部件：没有在用部件的插槽不列出，移动时一并归入本面板；均没有部件时没有提示', () => {
  const mini = panel('mini', { candidates: 'classic', sidebutton: 'classic' });
  const [notice] = slotNotices(mini, [mini, part('candidates'), part('sidebutton', false)]);
  assert.deepEqual(notice?.slots.map(s => s.name), ['candidates']);
  assert.deepEqual(notice.choose, moves('mini', 'candidates', 'sidebutton'));
  assert.deepEqual(slotNotices(mini, [mini, part('candidates', false)]), []);
});

test('选用的组件的各节：列密钥以外、说要列的设置项，一项都不列的组件没有这一节', () => {
  const speed: SettingDef = { key: 'speed', type: 'number', label: '语速', default: 1 };
  const voice: SettingDef = { key: 'voice', type: 'text', label: '音色', default: '' };
  const key: SettingDef = { key: 'apiKey', type: 'secret', label: '密钥' };
  const a = row('a', { settings: [key, speed, voice] });
  const bare = row('bare');
  const locked = row('locked', { settings: [key] });
  const b = row('b', { settings: [voice] });
  const all = [a, bare, locked, b];

  const every = chosenSections(all, () => true);
  assert.deepEqual(every.map(s => [s.row.id, s.defs.map(d => d.key)]), [['a', ['speed', 'voice']], ['b', ['voice']]]);
  assert.equal(every[0]?.row, a);

  // 说要列哪些按组件和设置项问；一项都没剩下的组件也没有这一节
  const asked: string[] = [];
  const some = chosenSections(all, (r, d) => {
    asked.push(`${r.id}.${d.key}`);
    return d.key !== 'voice';
  });
  assert.deepEqual(some.map(s => [s.row.id, s.defs.map(d => d.key)]), [['a', ['speed']]]);
  assert.deepEqual(asked, ['a.speed', 'a.voice', 'b.voice']);

  assert.deepEqual(chosenSections(all, () => false), []);
  assert.deepEqual(chosenSections([], () => true), []);
});

// 详情页中的选用部分：组件列表、正在显示的 tts 和它的草稿都是响应式的；测试结束时停掉监听
function page(t: TestContext, draftValues: Record<string, unknown>): { all: ComponentRow[]; draft: Record<string, unknown>; chosen: Chosen } {
  const all = reactive(rows());
  const draft = reactive<Record<string, unknown>>(draftValues);
  const scope = effectScope();
  t.after(() => scope.stop());
  const chosen = scope.run(() => useChosen(() => find(all, 'tts'), draft, () => all)) ?? assert.fail('没有建出来');
  return { all, draft, chosen };
}

test('useChosen：选中的组件各一节，值取自草稿；改了的项算没保存', async t => {
  const { all, draft, chosen } = page(t, { main: 'a', backup: 'a' });
  const a = find(all, 'a');
  assert.deepEqual(ids(chosen.rows.value), ['a']);
  assert.deepEqual(chosen.valuesOf(a), a.config);
  assert.notEqual(chosen.valuesOf(a), a.config);
  assert.equal(chosen.changes.value.length, 0);

  chosen.set(a, 'speed', 1.5);
  assert.equal(chosen.valuesOf(a)['speed'], 1.5);
  assert.equal(a.config['speed'], 1);
  assert.deepEqual(chosen.dirtyOf(a), ['speed']);
  assert.deepEqual(chosen.changes.value, [{ kind: 'configs', id: 'a', values: { speed: 1.5 } }]);

  // 没选中过的组件没有草稿：显示已保存的设置，对其修改不予记录
  const b = find(all, 'b');
  chosen.set(b, 'speed', 9);
  assert.equal(chosen.valuesOf(b), b.config);
  assert.deepEqual(chosen.dirtyOf(b), []);
  assert.equal(b.config['speed'], 2);

  // 另一个设置项选了 b：多一节
  draft['backup'] = 'b';
  await nextTick();
  assert.deepEqual(ids(chosen.rows.value), ['a', 'b']);
  chosen.set(b, 'speed', 0.5);
  assert.deepEqual(chosen.changes.value.map(p => p.id), ['a', 'b']);
});

test('useChosen：下拉换走后前一个组件的改动仍然算没保存并被提交，它的设置在别处改了照样跟随', async t => {
  const { all, draft, chosen } = page(t, { main: 'a' });
  const a = find(all, 'a');
  chosen.set(a, 'speed', 1.5);

  draft['main'] = 'b';
  await nextTick();
  assert.deepEqual(ids(chosen.rows.value), ['b']);
  assert.deepEqual(chosen.changes.value, [{ kind: 'configs', id: 'a', values: { speed: 1.5 } }]);
  chosen.set(find(all, 'b'), 'speed', 0.5);
  assert.deepEqual(chosen.changes.value, [
    { kind: 'configs', id: 'a', values: { speed: 1.5 } },
    { kind: 'configs', id: 'b', values: { speed: 0.5 } },
  ]);

  // 下拉换到「未选择」：两个组件的改动都还在
  draft['main'] = '';
  await nextTick();
  assert.deepEqual(chosen.rows.value, []);
  assert.deepEqual(chosen.changes.value.map(p => p.id), ['a', 'b']);

  // 换走的 a 的设置在别处改了
  a.config['voice'] = 'z';
  await nextTick();
  assert.equal(chosen.valuesOf(a)['voice'], 'z');
  assert.equal(chosen.valuesOf(a)['speed'], 1.5);
  // 别处保存了和草稿一样的值：a 没有要提交的改动
  a.config['speed'] = 1.5;
  await nextTick();
  assert.deepEqual(chosen.changes.value.map(p => p.id), ['b']);
});

test('useChosen：有草稿的组件卸载了，它的改动不提交；reset 清除全部草稿，按当前选中的组件重新读取', async t => {
  const { all, draft, chosen } = page(t, { main: 'a', backup: 'b' });
  chosen.set(find(all, 'a'), 'speed', 1.5);
  chosen.set(find(all, 'b'), 'speed', 0.5);
  draft['main'] = '';
  await nextTick();
  assert.deepEqual(chosen.changes.value.map(p => p.id), ['a', 'b']);

  all.splice(all.findIndex(r => r.id === 'a'), 1);
  await nextTick();
  assert.deepEqual(chosen.changes.value.map(p => p.id), ['b']);

  const b = find(all, 'b');
  chosen.reset();
  assert.equal(chosen.changes.value.length, 0);
  assert.deepEqual(chosen.valuesOf(b), b.config);
  assert.notEqual(chosen.valuesOf(b), b.config);
  chosen.set(b, 'speed', 3);
  assert.deepEqual(chosen.changes.value, [{ kind: 'configs', id: 'b', values: { speed: 3 } }]);
});

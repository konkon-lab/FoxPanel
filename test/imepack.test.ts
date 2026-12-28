import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ImeDef, ImePack } from '@konkon-lab/foxpanel-sdk';
import { currentPack, FALLBACK_PACK, layoutOf, modeOf, parseIme, requiredOf, schemasOf, type Lang } from '../components/ime/src/imepack.ts';
import { parseManifest } from '../src/shared/manifest.ts';
import type { Manifest } from '../src/shared/public/manifest.ts';
import { dictionaryOf, LangFiles, writeIfChanged } from '../components/ime/src/langs.ts';
import { jamoOf } from '../components/ime/src/hangul.ts';
import { manifestOf } from './component-config.ts';

const pack = (id: string, ime: object): ImePack => ({ ...parseIme(ime, id), id, name: id, layout: 'a.keys', layoutName: 'full-keys' });

test('当前语言：没选过、不在开着的里时用第一个，一个都没有时用直接打字母；模式不认识时用第一个', () => {
  const ja = pack('yanuo.lang-ja', { schema: 'jaroomaji', modes: [{ id: 'kanji', key: '漢', label: '漢字' }, { id: 'hiragana', key: 'あ', label: 'ひらがな' }] });
  const en = pack('yanuo.lang-en', { schema: 'easy_en' });
  assert.equal(currentPack([ja, en], '').id, ja.id);
  assert.equal(currentPack([ja, en], 'yanuo.lang-zh').id, ja.id);
  assert.equal(currentPack([ja, en], en.id).id, en.id);
  assert.equal(currentPack([], 'x'), FALLBACK_PACK);
  assert.equal(currentPack([], ''), FALLBACK_PACK);
  assert.equal(modeOf(ja, { [ja.id]: 'hiragana' }).id, 'hiragana');
  assert.equal(modeOf(ja, { [ja.id]: 'hangul' }).id, 'kanji');
});

test('contributes.keyboard：缺省值、模式和键帽、韩文无需方案、用到的方案', () => {
  const p = parseIme({
    schema: 'jyut6ping3', lang: 'yue',
    modes: [{ id: 'trad', label: { 'zh-Hant': '繁體', en: 'Traditional' }, switches: { simplification: false } }, { id: 'jp', label: 'jp', schema: 'jyutping_jp' }],
    keycaps: { a: ['ㄚ'] },
  }, '粵語');
  assert.equal(p.short, '粵');
  assert.equal(p.engine, 'rime');
  assert.equal(p.enter, 'raw');
  assert.deepEqual(p.modes[0]!.switches, { simplification: false });
  assert.deepEqual(p.keycaps, { a: ['ㄚ'] });
  assert.deepEqual(schemasOf(p), ['jyut6ping3', 'jyutping_jp']);
  // 模式没写 key 时取名字的第一个字(每种界面语言各取一个)，没写 lang 时取语言的
  assert.deepEqual(p.modes.map(m => [m.key, m.lang]), [[{ 'zh-Hant': '繁', en: 'T' }, 'yue'], ['j', 'yue']]);
  const own = parseIme({ schema: 's', lang: 'zh-Hans', modes: [{ id: 'trad', key: ' 繁 ', lang: 'zh-Hant', label: { 'zh-Hans': '𠮷体' } }, { id: 'simp', label: { 'zh-Hans': '𠮷体' } }] }, 'X');
  assert.deepEqual(own.modes.map(m => [m.key, m.lang]), [['繁', 'zh-Hant'], [{ 'zh-Hans': '𠮷' }, 'zh-Hans']]);
  assert.deepEqual(parseIme({ schema: 's' }, 'X').modes, [{ id: 'default', label: 'X', key: 'X', lang: 'und' }]);
  const ko = parseIme({ engine: 'hangul', modes: [{ id: 'hangul', label: '한글' }] }, '두벌식');
  assert.equal(ko.schema, '');
  assert.deepEqual(schemasOf(ko), []);
});

test('contributes.keyboard：组件名有几种语言时 short 取简体中文(没有取第一个)的第一个字，默认模式的名称与组件名一致', () => {
  const zh = parseIme({ schema: 's' }, { 'zh-Hans': '粤语', en: 'Cantonese' });
  assert.equal(zh.short, '粤');
  assert.deepEqual(zh.modes, [{ id: 'default', label: { 'zh-Hans': '粤语', en: 'Cantonese' }, key: { 'zh-Hans': '粤', en: 'C' }, lang: 'und' }]);
  const ru = parseIme({ schema: 's' }, { en: 'Russian' });
  assert.equal(ru.short, 'R');
  assert.deepEqual(ru.modes, [{ id: 'default', label: { en: 'Russian' }, key: { en: 'R' }, lang: 'und' }]);
});

test('contributes.keyboard：hangul 引擎未指定 keycaps 时键帽显示两套式字母，已指定时使用指定值', () => {
  const ko = parseIme({ engine: 'hangul' }, '두벌식');
  const caps = ko.keycaps ?? {};
  assert.equal(Object.keys(caps).join(''), 'qwertyuiopasdfghjklzxcvbnm');
  for (const [letter, cap] of Object.entries(caps)) {
    const shifted = jamoOf(letter, true);
    assert.deepEqual(cap, shifted === cap[0] ? [jamoOf(letter, false)] : [jamoOf(letter, false), shifted]);
  }
  assert.deepEqual(caps['q'], ['ㅂ', 'ㅃ']);
  assert.deepEqual(caps['k'], ['ㅏ']);
  assert.deepEqual(parseIme({ engine: 'hangul', keycaps: { a: ['x'] } }, 'k').keycaps, { a: ['x'] });
  assert.equal(parseIme({ schema: 's' }, 'x').keycaps, undefined);
  // 预装的韩文语言组件依赖此默认值
  const korean = manifestOf('components/lang-ko');
  assert.deepEqual(parseIme(korean.contributes['keyboard'], korean.name).keycaps, caps);
});

test('contributes.keyboard：报告错误原因；清单校验不检查其内容', () => {
  const bad = (raw: unknown, re: RegExp): void => assert.throws(() => parseIme(raw, 'x'), re);
  bad({}, /schema/);
  bad({ schema: 'a b' }, /方案名/);
  bad({ schema: 's', engine: 'x' }, /engine/);
  bad({ schema: 's', modes: [{ id: 'm' }] }, /label/);
  bad({ schema: 's', modes: [{ id: 'm', label: 'a' }, { id: 'm', label: 'b' }] }, /重复/);
  bad({ schema: 's', modes: [{ id: 'm', label: 'a', output: 'x' }] }, /output/);
  bad({ schema: 's', modes: [{ id: 'm', label: 'a', predict: 'zh' }] }, /predict/);
  bad({ schema: 's', modes: [{ id: 'm', label: 'a', predict: true }] }, /predict/);
  bad({ schema: 's', keycaps: { A: ['a'] } }, /keycaps/);
  const r = parseManifest({ id: 'a.b', name: 'x', version: '1.0.0', author: 'a', license: 'MIT', requires: { keyboard: {} }, contributes: { keyboard: { schema: 'a b' } } });
  assert.ok(r.ok);
  assert.throws(() => parseIme(r.manifest.contributes['keyboard'], r.manifest.name), /方案名/);
});

// 在临时目录里做一个语言组件；ime = 清单里的 contributes.keyboard
function lang(root: string, id: string, schema: string, files: Record<string, string>, ime: object = { schema }): { dir: string; manifest: Manifest; ime: ImeDef } {
  const dir = path.join(root, id);
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'rime', f)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'rime', f), text);
  }
  fs.mkdirSync(dir, { recursive: true });
  const r = parseManifest({ id, name: id, version: '1.0.0', author: 'a', license: 'MIT', requires: { keyboard: {} }, contributes: { keyboard: ime } });
  assert.ok(r.ok);
  return { dir, manifest: r.manifest, ime: parseIme({ schema }, id) };
}

// 临时目录里的 rime 用户目录和内置数据(内置有 clover 方案)
function langDirs(root: string): { user: string; shared: string; record: string } {
  const dirs = { user: path.join(root, 'user'), shared: path.join(root, 'shared'), record: path.join(root, 'files.json') };
  for (const d of [dirs.user, dirs.shared]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dirs.shared, 'clover.schema.yaml'), '');
  return dirs;
}

test('语言文件：已安装的写入用户目录，schema_list 随之更新，已卸载的文件被删除；同名文件和缺少方案时拒绝', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-lang-'));
  try {
    const dirs = langDirs(root);
    const lf = new LangFiles(dirs, ['clover.custom.yaml']);
    const zh = lang(root, 'yanuo.zh', 'clover', {});
    const demo = lang(root, 'test.demo', 'demo', { 'demo.schema.yaml': 'a', 'demo.dict.yaml': 'b', 'lua/demo.lua': 'c' });
    lf.check(demo, [zh]);

    assert.equal(lf.sync([zh, demo]), true);
    assert.equal(fs.readFileSync(path.join(dirs.user, 'lua', 'demo.lua'), 'utf8'), 'c');
    assert.equal(lf.sync([zh, demo]), false);
    const packs: Lang[] = [zh, demo].map(c => ({ ...c.ime, id: c.manifest.id, name: c.manifest.name }));
    assert.equal(lf.writeSchemaList(packs), true);
    assert.equal(lf.writeSchemaList(packs), false);
    assert.match(fs.readFileSync(path.join(dirs.user, 'default.custom.yaml'), 'utf8'), /- schema: clover\n {4}- schema: demo\n/);

    const clash = (id: string, files: Record<string, string>, re: RegExp): void =>
      assert.throws(() => lf.check(lang(root, `test.${id}`, id, { [`${id}.schema.yaml`]: '', ...files }), [zh, demo]), re);
    clash('c1', { 'clover.schema.yaml': '' }, /内置文件/);
    clash('c2', { 'demo.dict.yaml': '' }, /test\.demo/);
    clash('c3', { 'clover.custom.yaml': '' }, /程序自己的配置/);
    assert.throws(() => lf.check(lang(root, 'test.c4', 'nope', {}), [zh]), /nope\.schema\.yaml/);

    assert.equal(lf.sync([zh]), true);
    assert.ok(!fs.existsSync(path.join(dirs.user, 'demo.schema.yaml')));
    assert.ok(!fs.existsSync(path.join(dirs.user, 'lua')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('方案的词库名：取方案文件里 translator 一节的 dictionary，文件在用户目录或内置数据里；没有该节、没有该项、没有方案文件时为 null；预装的三种拼音均为 clover', () => {
  assert.equal(dictionaryOf('schema:\n  schema_id: a\n\ntranslator:\n  # 说明\n  dictionary: clover\n  prism: a\n\npunctuator:\n  dictionary: other\n'), 'clover');
  assert.equal(dictionaryOf('translator:\r\n  enable_user_dict: true\r\n  dictionary: easy_en\r\n'), 'easy_en');
  assert.equal(dictionaryOf('translator:\n  prism: a'), null);
  assert.equal(dictionaryOf('reverse_lookup:\n  dictionary: stroke\ntranslator:\n  prism: a\n'), null);
  assert.equal(dictionaryOf('my_translator:\n  dictionary: x\n'), null);
  assert.equal(dictionaryOf(''), null);
  for (const [folder, schema] of [['lang-xiaohe', 'xiaohe'], ['lang-t9', 't9_pinyin']] as const) {
    assert.equal(dictionaryOf(fs.readFileSync(path.join(import.meta.dirname, '../components', folder, 'rime', `${schema}.schema.yaml`), 'utf8')), 'clover', folder);
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-lang-'));
  try {
    const dirs = langDirs(root);
    const lf = new LangFiles(dirs, []);
    fs.writeFileSync(path.join(dirs.shared, 'clover.schema.yaml'), 'translator:\n  dictionary: clover\n');
    fs.writeFileSync(path.join(dirs.user, 'demo.schema.yaml'), 'translator:\n  dictionary: clover\n  prism: demo\n');
    fs.writeFileSync(path.join(dirs.user, 'other.schema.yaml'), 'translator:\n  dictionary: other\n');
    assert.deepEqual(['clover', 'demo', 'other', 'nope', ''].map(schema => lf.dictionary(schema)), ['clover', 'clover', 'other', null, null]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('语言文件：apply 跳过 contributes.keyboard 无效或缺少方案的组件并记录日志，其余同步至用户目录；无变化时返回未变更', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-lang-'));
  try {
    const dirs = langDirs(root);
    const lf = new LangFiles(dirs, []);
    const installed = [
      lang(root, 'yanuo.zh', 'clover', {}),
      lang(root, 'test.demo', 'demo', { 'demo.schema.yaml': 'a' }),
      lang(root, 'test.nope', 'nope', {}),
      lang(root, 'test.bad', 'bad', { 'bad.schema.yaml': '' }, { schema: 'bad', enter: 'x' }),
    ].map(({ dir, manifest }) => ({ dir, manifest }));
    const logs: string[] = [];
    const log = (text: string): void => { logs.push(text); };

    const first = lf.apply(installed, log);
    assert.deepEqual(first.packs.map(p => p.id), ['yanuo.zh', 'test.demo']);
    assert.deepEqual(first.packs[1], { ...parseIme({ schema: 'demo' }, 'test.demo'), id: 'test.demo', name: 'test.demo' });
    assert.equal(first.changed, true);
    assert.deepEqual(logs.map(l => l.split(' ')[0]).sort(), ['test.bad', 'test.nope']);
    assert.match(logs.join('\n'), /nope\.schema\.yaml/);
    assert.equal(fs.readFileSync(path.join(dirs.user, 'demo.schema.yaml'), 'utf8'), 'a');
    assert.ok(!fs.existsSync(path.join(dirs.user, 'bad.schema.yaml')));
    assert.match(fs.readFileSync(path.join(dirs.user, 'default.custom.yaml'), 'utf8'), /- schema: clover\n {4}- schema: demo\n$/);

    assert.equal(lf.apply(installed, log).changed, false);
    const left = lf.apply(installed.slice(0, 1), log);
    assert.deepEqual(left.packs.map(p => p.id), ['yanuo.zh']);
    assert.equal(left.changed, true);
    assert.ok(!fs.existsSync(path.join(dirs.user, 'demo.schema.yaml')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('writeIfChanged：内容一样时不写，修改时间不变', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'foxpanel-lang-'));
  try {
    const file = path.join(root, 'a.yaml');
    assert.equal(writeIfChanged(file, 'a'), true);
    const old = new Date(2020, 0, 1);
    fs.utimesSync(file, old, old);
    assert.equal(writeIfChanged(file, 'a'), false);
    assert.equal(fs.statSync(file).mtimeMs, old.getTime());
    assert.equal(writeIfChanged(file, 'b'), true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'b');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('语言用的键盘布局：取提供清单里必需的服务名的布局，多个布局均提供时取排在前面的；均不提供时为 null', () => {
  // 可选的服务名不参与匹配
  assert.deepEqual([requiredOf({ requires: {} }), requiredOf({ requires: { 'full-keys': {}, 't9-keys': { optional: true }, osc: {} } })], [[], ['full-keys', 'osc']]);
  const layouts = [{ id: 'a.wide', provides: ['full-keys'] }, { id: 'a.d68', provides: ['full-keys', 'legacy'] }, { id: 'a.nine', provides: ['t9-keys'] }];
  assert.deepEqual(layoutOf(['full-keys'], layouts), { id: 'a.wide', name: 'full-keys' });
  assert.deepEqual(layoutOf(['osc', 't9-keys'], layouts), { id: 'a.nine', name: 't9-keys' });
  assert.deepEqual(layoutOf(['legacy'], layouts), { id: 'a.d68', name: 'legacy' });
  // 写了两个布局名：取排在前面的布局，名字是它提供的那个；它两个都提供时取清单里写在前面的
  assert.deepEqual(layoutOf(['t9-keys', 'legacy'], layouts), { id: 'a.d68', name: 'legacy' });
  assert.deepEqual(layoutOf(['legacy', 'full-keys'], layouts.slice(1)), { id: 'a.d68', name: 'legacy' });
  assert.deepEqual([layoutOf([], layouts), layoutOf(['keyboard'], layouts), layoutOf(['full-keys'], [])], [null, null, null]);
  assert.deepEqual([FALLBACK_PACK.layout, FALLBACK_PACK.layoutName], ['', '']);
});

test('contributes.keyboard：模式的 predict 写明上屏后查哪份联想表，没写的模式没有；预装的三种拼音简体查简体的表、繁体查繁体的表', () => {
  const p = parseIme({ schema: 's', modes: [{ id: 'a', label: 'a', predict: 'hans' }, { id: 'b', label: 'b', predict: 'hant' }, { id: 'c', label: 'c' }] }, 'x');
  assert.deepEqual(p.modes.map(m => m.predict), ['hans', 'hant', undefined]);
  for (const dir of ['components/lang-zh', 'components/lang-xiaohe', 'components/lang-t9']) {
    const m = manifestOf(dir);
    assert.deepEqual(parseIme(m.contributes['keyboard'], m.name).modes.map(mode => [mode.id, mode.predict]), [['simplified', 'hans'], ['traditional', 'hant']], dir);
  }
  for (const dir of ['components/lang-en', 'components/lang-ja', 'components/lang-ko']) {
    const m = manifestOf(dir);
    assert.ok(parseIme(m.contributes['keyboard'], m.name).modes.every(mode => mode.predict === undefined), dir);
  }
});

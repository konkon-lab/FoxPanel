import test from 'node:test';
import assert from 'node:assert/strict';
import { COMPONENT_KINDS, defaultConfig, isInnerPath, isVisible, needsOf, parseManifest, parsePanel, singleKey, singleSlots, SINGLE_KINDS, SKIN_KEY, slotKey, textOf } from '../src/shared/manifest.ts';

const base = { id: 'yanuo.side-numpad', kind: 'sidepage', slot: 'sidepage', name: { 'zh-Hans': '小键盘', en: 'Numpad' }, version: '1.0.0', author: 'yanuo', license: 'MIT', page: 'page.js' };
// 不是部件的清单从 base 改出来时去掉的两项
const bare = { slot: undefined, page: undefined };

test('合格的清单：没写 config 时没有设置', () => {
  const r = parseManifest(base);
  assert.ok(r.ok);
  assert.deepEqual(r.manifest.settings, []);
  assert.deepEqual(r.manifest.sections, []);
  assert.equal(r.manifest.page, 'page.js');
});

test('缺字段、id 格式、kind 不对都报错', () => {
  const r = parseManifest({ ...base, id: 'Numpad', kind: 'widget', version: '1', license: '' });
  assert.ok(!r.ok);
  assert.equal(r.errors.length, 4);
});

test('页面类组件缺 page；media 入口哪个类别都能写，要是组件包内的相对路径；没有 output、input、translator 这三个类别', () => {
  assert.ok(!parseManifest({ ...base, page: undefined }).ok);
  const r = parseManifest({ ...base, ...bare, kind: 'service', main: 'main.js', media: 'media.js', provides: ['output'] });
  assert.ok(r.ok);
  assert.equal(r.manifest.media, 'media.js');
  assert.ok(parseManifest({ ...base, media: 'media.js' }).ok);
  assert.ok(!('media' in (parseManifest(base) as { manifest: object }).manifest));
  assert.ok(!parseManifest({ ...base, media: '../media.js' }).ok);
  for (const kind of ['output', 'input', 'translator']) assert.ok(!parseManifest({ ...base, kind, page: undefined, main: 'main.js' }).ok, kind);
});

test('没有 shell 这个类别；清单最外层不认识的字段各报一条', () => {
  const r = parseManifest({ ...base, kind: 'shell' });
  assert.ok(!r.ok);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0] ?? '', /^kind 要是 panel \/ candidates \/ /);
  assert.ok(!COMPONENT_KINDS.some(kind => String(kind) === 'shell'));
  assert.ok(!SINGLE_KINDS.has('panel'));
  const stray = parseManifest({ ...base, shell: { width: 1400, height: 490 }, own: true, ime: { schema: 'clover' }, layout: 'layout.json' });
  assert.deepEqual(stray.ok ? [] : stray.errors, ['不认识的字段 shell', '不认识的字段 own', '不认识的字段 ime', '不认识的字段 layout']);
  // 认的字段写错了值时报的是各自的错
  const known = [
    'id', 'kind', 'name', 'version', 'author', 'license', 'description', 'repository', 'bugs', 'icon', 'enabled',
    'page', 'media', 'panel', 'window', 'main', 'process', 'slot', 'data', 'renderer', 'skin', 'contributes', 'config', 'usage', 'dashboard', 'provides', 'requires', 'uses',
  ];
  const all = parseManifest(Object.fromEntries(known.map(key => [key, 0])));
  assert.ok(!all.ok);
  assert.deepEqual(all.errors.filter(e => e.startsWith('不认识的字段')), []);
});

test('入口和图标路径不能越出组件包', () => {
  for (const p of ['../x.js', 'a/../../x.js', '/x.js', 'C:\\x.js', 'a//b.js']) assert.ok(!isInnerPath(p), p);
  for (const p of ['page.js', 'dist/page.js', 'a\\b.svg']) assert.ok(isInnerPath(p), p);
  assert.ok(!parseManifest({ ...base, page: '../evil.js' }).ok);
});

// 一节设置
const section = (dict: object, description?: string): object => ({ type: 'object', dict, ...(description ? { meta: { description } } : {}) });
const options = (...vs: string[]): object[] => vs.map(v => ({ type: 'const', value: v, meta: { description: v.toUpperCase() } }));

test('config：各类型的默认值、下拉的默认值要在选项里', () => {
  const dict = {
    on: { type: 'boolean', meta: { description: '开关', default: true } },
    voice: { type: 'union', list: options('a', 'b'), meta: { description: '音色', default: 'a' } },
    rate: { type: 'number', meta: { description: '语速', default: 1, min: 0.5, max: 2 } },
    url: { type: 'string', meta: { description: '地址', default: '' } },
    apiKey: { type: 'string', meta: { description: 'API Key', role: 'secret' } },
  };
  const r = parseManifest({ ...base, config: section(dict) });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(defaultConfig(r.manifest.settings), { on: true, voice: 'a', rate: 1, url: '' });
  assert.deepEqual(r.manifest.settings.map(d => d.type), ['toggle', 'select', 'number', 'text', 'secret']);
  assert.ok(!parseManifest({ ...base, config: section({ voice: { ...dict.voice, meta: { description: '音色', default: 'c' } } }) }).ok);
  assert.ok(!parseManifest({ ...base, config: section({ on: { type: 'boolean', meta: { default: true } } }) }).ok);
});

test('config：多节、同名键报错、按条件显示、数字列表', () => {
  const config = {
    type: 'intersect',
    list: [
      section({
        mode: { type: 'union', list: options('auto', 'fixed'), meta: { description: '方式', default: 'auto' } },
        port: { type: 'number', meta: { description: '端口', default: 9001, visible: { mode: 'fixed' } } },
      }),
      section({ ports: { type: 'array', inner: { type: 'number', meta: { min: 1, max: 65535 } }, meta: { description: '目标端口', default: [9002] } } }, '高级设置'),
    ],
  };
  const r = parseManifest({ ...base, config });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.sections, [{ keys: ['mode', 'port'] }, { title: '高级设置', keys: ['ports'] }]);
  const [, port, ports] = r.manifest.settings;
  assert.ok(port && ports);
  assert.ok(!isVisible(port, { mode: 'auto' }));
  assert.ok(isVisible(port, { mode: 'fixed' }));
  assert.deepEqual(ports, { key: 'ports', label: '目标端口', type: 'tags', item: 'number', default: [9002], min: 1, max: 65535 });
  const dup = { type: 'intersect', list: [section({ a: { type: 'boolean', meta: { description: 'a', default: true } } }), section({ a: { type: 'boolean', meta: { description: 'a', default: true } } })] };
  assert.ok(!parseManifest({ ...base, config: dup }).ok);
  assert.ok(!parseManifest({ ...base, config: section({ p: { type: 'number', meta: { description: 'p', default: 1, visible: { none: 1 } } } }) }).ok);
});

test('文案按界面语言取，缺的回退', () => {
  assert.equal(textOf({ 'zh-Hans': '小键盘', en: 'Numpad' }, 'en'), 'Numpad');
  assert.equal(textOf({ 'zh-Hans': '小键盘', en: 'Numpad' }, 'ja'), '小键盘');
  assert.equal(textOf('Numpad', 'ko'), 'Numpad');
});

test('config：选用组件的设置项是 string 加 role: provider，要写 service(服务名)；默认值是空串', () => {
  const pick = (meta: object): object => section({ provider: { type: 'string', meta: { description: '合成服务', role: 'provider', ...meta } } });
  const r = parseManifest({ ...base, config: pick({ service: 'synthesizer' }) });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.settings, [{ key: 'provider', label: '合成服务', type: 'provider', service: 'synthesizer', default: '' }]);
  assert.deepEqual(defaultConfig(r.manifest.settings), { provider: '' });
  // meta.default 写了也不用，和音频设备一样：默认值还是空串
  const preset = parseManifest({ ...base, config: pick({ service: 'synthesizer', default: 'yanuo.synth' }) });
  assert.ok(preset.ok, JSON.stringify(!preset.ok && preset.errors));
  assert.deepEqual(defaultConfig(preset.manifest.settings), { provider: '' });
  for (const meta of [{}, { service: 5 }, { service: 'Bad Name' }, { service: '' }]) {
    const x = parseManifest({ ...base, config: pick(meta) });
    assert.deepEqual(x.ok ? [] : x.errors, ['config.dict.provider 的 role: provider 要有 service(服务名，只用小写字母、数字和 -)'], JSON.stringify(meta));
  }
});

test('config：下拉可自填、选项取自表格、表格、音频设备、共用 secret', () => {
  const dict = {
    voice: { type: 'union', list: options('a'), meta: { description: '音色', default: 'my-own', custom: true, optionsFrom: { setting: 'voices', value: 'id', label: 'name' } } },
    voices: { type: 'array', inner: { type: 'object', dict: { name: { type: 'string', meta: { description: '名字' } }, id: { type: 'string', meta: { description: 'ID' } } } }, meta: { description: '自定义', default: [{ name: 'x', id: 'y' }] } },
    out: { type: 'string', meta: { description: '播放到', role: 'audioOutput' } },
    mic: { type: 'string', meta: { description: '麦克风', role: 'audioInput' } },
    apiKey: { type: 'string', meta: { description: 'Key', role: 'secret', share: 'aliyun-bailian' } },
  };
  const r = parseManifest({ ...base, ...bare, kind: 'service', main: 'main.js', provides: ['output'], config: section(dict) });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(defaultConfig(r.manifest.settings), { voice: 'my-own', voices: [{ name: 'x', id: 'y' }], out: '', mic: '' });
  const bad = (field: object): void => assert.ok(!parseManifest({ ...base, config: section({ ...dict, f: field }) }).ok, JSON.stringify(field));
  bad({ ...dict.voice, meta: { description: '音色', default: 'my-own' } });
  bad({ ...dict.voice, meta: { description: '音色', default: 'a', optionsFrom: { setting: 'x' } } });
  bad({ type: 'array', inner: { type: 'object', dict: {} }, meta: { description: 't' } });
  bad({ ...dict.voices, meta: { description: 't', default: [{ name: 1 }] } });
  bad({ type: 'string', meta: { description: 'k', role: 'secret', share: 'Bad Name' } });
});

test('config：meta.expose 只能写 true，普通设置项和带 share 的 secret 都能写，带进设置项里；没写的设置项没有这一栏', () => {
  const service = { ...base, ...bare, kind: 'service', main: 'main.js', provides: ['cloud'] };
  const dict = {
    apiKey: { type: 'string', meta: { description: 'Key', role: 'secret', share: 'cloud-key', expose: true } },
    token: { type: 'string', meta: { description: 'Token', role: 'secret', expose: true } },
    domain: { type: 'string', meta: { description: '域名', default: 'a.com', expose: true } },
    retry: { type: 'number', meta: { description: '重试', default: 2, expose: true } },
    note: { type: 'string', meta: { description: '备注', default: '' } },
    own: { type: 'string', meta: { description: 'Own', role: 'secret', share: 'own-key' } },
  };
  const r = parseManifest({ ...service, config: section(dict) });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.settings, [
    { key: 'apiKey', label: 'Key', type: 'secret', share: 'cloud-key', expose: true },
    { key: 'token', label: 'Token', type: 'secret', expose: true },
    { key: 'domain', label: '域名', type: 'text', default: 'a.com', expose: true },
    { key: 'retry', label: '重试', type: 'number', default: 2, expose: true },
    { key: 'note', label: '备注', type: 'text', default: '' },
    { key: 'own', label: 'Own', type: 'secret', share: 'own-key' },
  ]);
  assert.deepEqual(r.manifest.settings.filter(d => 'expose' in d).map(d => d.key), ['apiKey', 'token', 'domain', 'retry']);
  // secret 没有默认值，写不写 expose 都一样
  assert.deepEqual(defaultConfig(r.manifest.settings), { domain: 'a.com', retry: 2, note: '' });
  for (const expose of [false, 'true', [true], 1, null]) {
    const x = parseManifest({ ...service, config: section({ ...dict, domain: { type: 'string', meta: { description: '域名', default: 'a.com', expose } } }) });
    assert.deepEqual(x.ok ? [] : x.errors, ['config.dict.domain.meta.expose 只能写 true'], JSON.stringify(expose));
    const secret = parseManifest({ ...service, config: section({ apiKey: { type: 'string', meta: { description: 'Key', role: 'secret', share: 'cloud-key', expose } } }) });
    assert.deepEqual(secret.ok ? [] : secret.errors, ['config.dict.apiKey.meta.expose 只能写 true'], JSON.stringify(expose));
  }
});

test('config：有设置项写了 expose 的清单要有 provides，报错里写第一个这样的键；没有设置项写 expose 时不要求', () => {
  const dict = {
    note: { type: 'string', meta: { description: '备注', default: '' } },
    domain: { type: 'string', meta: { description: '域名', default: 'a.com', expose: true } },
    apiKey: { type: 'string', meta: { description: 'Key', role: 'secret', share: 'cloud-key', expose: true } },
  };
  const errorsOf = (more: Record<string, unknown>, fields: object = dict): string[] => {
    const r = parseManifest({ ...base, ...more, config: section(fields) });
    return r.ok ? [] : r.errors;
  };
  const missing = 'config 里的 domain 写了 expose，清单要有 provides';
  const win = { ...bare, id: 'yanuo.window-x', kind: 'window', window: 'window.js' };
  // 侧栏页不能声明 provides，主窗口组件没写 provides
  assert.deepEqual(errorsOf({}), [missing]);
  assert.deepEqual(errorsOf(win), [missing]);
  assert.deepEqual(errorsOf({}, { apiKey: dict.apiKey }), ['config 里的 apiKey 写了 expose，清单要有 provides']);
  // 服务组件的 provides 是空数组时两条都报
  assert.deepEqual(errorsOf({ ...bare, kind: 'service', main: 'main.js', provides: [] }), ['service 组件要声明 provides', missing]);
  assert.deepEqual(errorsOf({ ...win, provides: ['cloud'] }), []);
  assert.deepEqual(errorsOf({ ...bare, kind: 'service', main: 'main.js', provides: ['cloud'] }), []);
  assert.deepEqual(errorsOf({}, { note: dict.note }), []);
});

test('config：optionsFrom 的 sub(选项旁的小字取自表格的哪一列)可以不写，写了要是标识符', () => {
  const rows = { type: 'array', inner: { type: 'object', dict: { name: { type: 'string', meta: { description: '名字' } }, id: { type: 'string', meta: { description: 'ID' } }, model: { type: 'string', meta: { description: '模型' } } } }, meta: { description: '自定义' } };
  const parse = (optionsFrom: object): ReturnType<typeof parseManifest> => parseManifest({
    ...base,
    config: section({ voice: { type: 'union', list: options('a'), meta: { description: '音色', default: 'a', optionsFrom } }, rows }),
  });
  const from = (r: ReturnType<typeof parseManifest>): unknown => {
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
    const voice = r.manifest.settings[0];
    return voice?.type === 'select' ? voice.optionsFrom : undefined;
  };
  assert.deepEqual(from(parse({ setting: 'rows', value: 'id', label: 'name' })), { setting: 'rows', value: 'id', label: 'name' });
  assert.deepEqual(from(parse({ setting: 'rows', value: 'id', label: 'name', sub: 'model' })), { setting: 'rows', value: 'id', label: 'name', sub: 'model' });
  for (const sub of [1, '', 'two words', null]) {
    const r = parse({ setting: 'rows', value: 'id', label: 'name', sub });
    assert.ok(!r.ok, JSON.stringify(sub));
    assert.deepEqual(r.errors, ['config.dict.voice.meta.optionsFrom 要是 { setting, value, label, sub? }']);
  }
  // 指向的设置要是表格
  assert.ok(!parse({ setting: 'voice', value: 'id', label: 'name' }).ok);
});

test('config：报错写明位置，一个设置项只报第一处', () => {
  const errorsOf = (dict: object): string[] => {
    const r = parseManifest({ ...base, config: section(dict) });
    return r.ok ? [] : r.errors;
  };
  assert.deepEqual(errorsOf({ '1a': { type: 'boolean' } }), ['config.dict.1a 的键要是字母开头的标识符']);
  assert.deepEqual(errorsOf({ a: { type: 'color', meta: { description: 'a' } } }), ['config.dict.a.type 要是 boolean / number / string / union / array']);
  assert.deepEqual(errorsOf({ a: { type: 'number', meta: { description: 'a', default: 1, max: '9' } } }), ['config.dict.a.meta.max 要是数字']);
  assert.deepEqual(errorsOf({ a: { type: 'string', meta: { description: 'a', role: 'password' } } }), ['config.dict.a.meta.role 要是 secret / audioOutput / audioInput / directory / provider']);
  assert.deepEqual(errorsOf({ a: { type: 'string', meta: { description: 'a', role: 'directory' } } }), ['config.dict.a.meta.default 要是字符串']);
  assert.deepEqual(errorsOf({ a: { type: 'union', list: [{ type: 'const', value: 1 }], meta: { description: 'a', default: 'x' } } }), ['config.dict.a.list 每项要是 { type: "const", value: 字符串 }']);
  assert.deepEqual(errorsOf({ a: { type: 'array', meta: { description: 'a' } } }), ['config.dict.a.inner 缺少']);
  assert.deepEqual(errorsOf({ a: { type: 'array', inner: { type: 'number', meta: { min: 'x' } }, meta: { description: 'a' } } }), ['config.dict.a.inner.meta.min 要是数字']);
  assert.deepEqual(errorsOf({ a: { type: 'array', inner: { type: 'string' }, meta: { description: 'a', default: [1] } } }), ['config.dict.a.meta.default 每项要是 string']);
  // 说明和显示条件格式不对时接着查后面的
  assert.deepEqual(
    errorsOf({ a: { type: 'boolean', meta: { description: 'a', hint: 1, visible: { a: [] } } } }),
    ['config.dict.a.meta.hint 格式不对', 'config.dict.a.meta.visible 要是 { 设置键: 值或值的数组 }', 'config.dict.a.meta.default 要是布尔值'],
  );
});

test('清单：几处不合格时按字段顺序全部报出', () => {
  const r = parseManifest({ id: 'a.b', kind: 'sidepage', slot: 'sidepage', name: 'n', version: '1.0.0', author: 'a', license: 'MIT', page: '../p.js', provides: 'x', usage: { currency: 'cny' }, process: 'own', dashboard: [] });
  assert.ok(!r.ok);
  assert.deepEqual(r.errors, [
    'provides 要是服务名数组(小写字母、数字和 -)',
    'usage 要是 { currency: 三个大写字母, units: { 用量名: 文案 } }',
    'process 要和 main 入口一起用',
    'page 要是组件包内的相对路径',
    'dashboard 要是 { title, keys: [config 里的键], area?: left / right, order?, toggle?, link?, grow? }',
  ]);
});

test('config：分段按钮(union role radio)和滑块(number role slider，要有 min / max)', () => {
  const dict = {
    theme: { type: 'union', list: options('light', 'dark'), meta: { description: '主题', default: 'light', role: 'radio' } },
    zoom: { type: 'number', meta: { description: '缩放', default: 1, min: 0.5, max: 1.5, step: 0.05, role: 'slider' } },
  };
  const r = parseManifest({ ...base, config: section(dict) });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const [theme, zoom] = r.manifest.settings;
  assert.ok(theme?.type === 'select' && theme.radio === true);
  assert.ok(zoom?.type === 'number' && zoom.slider === true);
  const bad = (field: object): void => assert.ok(!parseManifest({ ...base, config: section({ f: field }) }).ok, JSON.stringify(field));
  bad({ type: 'number', meta: { description: 'z', default: 1, role: 'slider' } });
  bad({ type: 'number', meta: { description: 'z', default: 1, role: 'knob' } });
  bad({ ...dict.theme, meta: { ...dict.theme.meta, role: 'tabs' } });
});

test('仪表盘卡片：keys 要是 config 里的键；area 默认 left，order 默认 0', () => {
  const cfg = { type: 'object', dict: { target: { type: 'string', meta: { description: '目标', default: 'ja' } } } };
  const ok = parseManifest({ ...base, config: cfg, dashboard: { title: '翻译', keys: ['target'], toggle: '朗读前翻译' } });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.dashboard, { title: '翻译', keys: ['target'], area: 'left', order: 0, link: false, grow: false, toggle: '朗读前翻译' });
  assert.ok(!parseManifest({ ...base, config: cfg, dashboard: { title: '翻译', keys: ['nope'] } }).ok);
  assert.ok(!parseManifest({ ...base, config: cfg, dashboard: { title: '翻译', keys: ['target'], area: 'top' } }).ok);
});

test('存储库、问题反馈、设置项说明', () => {
  const config = section({ a: { type: 'boolean', meta: { description: 'a', hint: '说明', default: true } } });
  const r = parseManifest({ ...base, repository: 'https://example.com/r', bugs: 'http://example.com/b', config });
  assert.ok(r.ok);
  assert.equal(r.manifest.repository, 'https://example.com/r');
  assert.equal(r.manifest.settings[0]?.description, '说明');
  const bad = parseManifest({ ...base, repository: 'file:///c:/x', bugs: 'nope' });
  assert.ok(!bad.ok);
  assert.equal(bad.errors.length, 2);
});

test('布局组件：要在 provides 里写布局名(语言组件在 requires 里写它)；可以同时开多个', () => {
  const layout = { id: 'yanuo.nine', kind: 'layout', slot: 'layout', name: 'n', version: '1.0.0', author: 'y', license: 'MIT', page: 'page.js' };
  const none = parseManifest(layout);
  assert.ok(!none.ok && none.errors.some(e => e.startsWith('layout 组件要在 provides 里写布局名')));
  assert.ok(!parseManifest({ ...layout, provides: [] }).ok);
  const ok = parseManifest({ ...layout, provides: ['t9-keys'] });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.provides, ['t9-keys']);
  // 只有数据文件的布局一样要写
  const drawn = { ...layout, page: undefined, data: 'layout.json', renderer: 'keys', requires: ['keys'] };
  assert.ok(!parseManifest(drawn).ok);
  assert.ok(parseManifest({ ...drawn, provides: ['full-keys'] }).ok);
  // 语言组件在 requires 里写布局名
  const lang = parseManifest({ ...layout, ...bare, id: 'yanuo.zh', kind: 'lang', contributes: { keyboard: { schema: 'clover' } }, requires: ['full-keys'] });
  assert.ok(lang.ok);
  assert.deepEqual(lang.manifest.requires, ['full-keys']);
  assert.ok(!SINGLE_KINDS.has('layout'));
  assert.deepEqual([...SINGLE_KINDS].sort(), ['candidates', 'skin', 'textfield']);
});

test('data 和 renderer：没有页面代码的部件的数据文件和画它的服务名，一起写、不和 page 一起写，renderer 在 requires 里；写了 slot 的组件要有 page 或 data', () => {
  const part = { id: 'yanuo.ru', kind: 'layout', slot: 'layout', name: 'r', version: '1.0.0', author: 'y', license: 'MIT', provides: ['full-keys'], requires: ['keys'] };
  const errors = (more: Record<string, unknown>): string[] => {
    const r = parseManifest({ ...part, ...more });
    return r.ok ? [] : r.errors;
  };
  const ok = parseManifest({ ...part, data: 'layout.json', renderer: 'keys' });
  assert.ok(ok.ok);
  assert.deepEqual([ok.manifest.data, ok.manifest.renderer, ok.manifest.page], ['layout.json', 'keys', undefined]);
  assert.deepEqual(errors({ data: 'layout.json' }), ['data 和 renderer 要一起写']);
  assert.deepEqual(errors({ page: 'page.js', renderer: 'keys' }), ['data 和 renderer 要一起写']);
  assert.deepEqual(errors({ page: 'page.js', data: 'layout.json', renderer: 'keys' }), ['data 是没有页面代码的部件的数据，不和 page 一起写']);
  for (const renderer of ['kb', 'Keys', 5]) assert.deepEqual(errors({ data: 'layout.json', renderer }), ['renderer 要是清单 requires 里写了的服务名'], String(renderer));
  assert.deepEqual(errors({ data: 'layout.json', renderer: 'keys', requires: undefined }), ['renderer 要是清单 requires 里写了的服务名']);
  assert.deepEqual(errors({}), ['写了 slot 的组件要有 page 入口或 data 数据文件']);
  // data 要和 slot 一起写
  assert.deepEqual(errors({ data: 'layout.json', renderer: 'keys', slot: undefined }), ['layout 组件要写 slot', 'data 要和 slot 一起写']);
  // data 是组件包内的相对路径
  assert.ok(errors({ data: '../layout.json', renderer: 'keys' }).length > 0);
  // 都没写的清单里没有这两个字段
  const plain = parseManifest(base);
  assert.ok(plain.ok && !('data' in plain.manifest) && !('renderer' in plain.manifest));
});

test('slot：部件挂进的插槽名(小写字母、数字和 -)，不必和类别同名；五个部件类别都要写；page 要和 slot 一起写，或清单有 provides', () => {
  const errorsOf = (raw: Record<string, unknown>): string[] => {
    const r = parseManifest(raw);
    return r.ok ? [] : r.errors;
  };
  const paged = 'page 要和 slot 一起写(部件)，或清单有 provides(面板页面里提供服务)';
  const ok = parseManifest(base);
  assert.ok(ok.ok && ok.manifest.slot === 'sidepage');
  // 插槽名由面板起，类别是哪个都行
  const named = parseManifest({ ...base, slot: 'widgets' });
  assert.ok(named.ok && named.manifest.slot === 'widgets');
  const service = parseManifest({ ...base, kind: 'service', slot: 'widgets', provides: ['notes'] });
  assert.ok(service.ok && service.manifest.slot === 'widgets');
  for (const slot of ['Widgets', 'side page', 'a.b', '', 5, null, ['widgets']]) {
    assert.deepEqual(errorsOf({ ...base, slot }), ['slot 要是插槽名(小写字母、数字和 -)'], JSON.stringify(slot));
  }
  // 部件类别没写 slot
  for (const kind of ['candidates', 'textfield', 'layout', 'sidepage', 'sidebutton']) {
    assert.ok(errorsOf({ ...base, kind, slot: undefined }).includes(`${kind} 组件要写 slot`), kind);
  }
  assert.deepEqual(errorsOf({ ...base, slot: undefined }), ['sidepage 组件要写 slot', paged]);
  assert.deepEqual(errorsOf({ ...base, page: undefined }), ['写了 slot 的组件要有 page 入口或 data 数据文件']);
  // 有 page 没有 slot：提供服务的可以，别的报错；主窗口组件的 page 报它自己的那一条
  const lang = { ...base, ...bare, kind: 'lang', contributes: { keyboard: {} } };
  assert.deepEqual(errorsOf(lang), []);
  assert.ok(!('slot' in (parseManifest(lang) as { manifest: object }).manifest));
  assert.deepEqual(errorsOf({ ...lang, page: 'page.js' }), [paged]);
  assert.deepEqual(errorsOf({ ...lang, page: 'page.js', slot: 'widgets' }), []);
  assert.deepEqual(errorsOf({ ...base, kind: 'service', slot: undefined, provides: ['notes'] }), []);
  assert.deepEqual(errorsOf({ ...base, kind: 'service', slot: undefined }), ['service 组件要声明 provides', paged]);
});

test('contributes：{ 服务名: 数据 }，数据原样留在清单里；这些服务名和 requires 的合起来是必需的；lang 组件要写', () => {
  const ok = parseManifest({ ...base, requires: ['keys', 'keyboard'], contributes: { keyboard: { schema: 'clover' }, 'full-keys': [1, 'a'], osc: null } });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.contributes, { keyboard: { schema: 'clover' }, 'full-keys': [1, 'a'], osc: null });
  // 必需的服务名：requires 在前，contributes 的键跟在后面，重复的只留一个
  assert.deepEqual(needsOf(ok.manifest), ['keys', 'keyboard', 'full-keys', 'osc']);
  assert.deepEqual([needsOf({}), needsOf({ requires: ['a'] }), needsOf({ contributes: { b: 1 } })], [[], ['a'], ['b']]);
  const empty = parseManifest({ ...base, contributes: {} });
  assert.ok(empty.ok);
  assert.deepEqual([empty.manifest.contributes, needsOf(empty.manifest)], [{}, []]);
  assert.ok(!('contributes' in (parseManifest(base) as { manifest: object }).manifest));
  // 键不是服务名、不是对象
  for (const contributes of [{ Keyboard: {} }, { 'key board': {} }, { 'a.b': {} }, { '': {} }, [], ['keyboard'], 'keyboard', 5, null]) {
    const r = parseManifest({ ...base, contributes });
    assert.deepEqual(r.ok ? [] : r.errors, ['contributes 要是 { 服务名: 数据 }'], JSON.stringify(contributes));
  }
  const lang = { id: 'yanuo.zh', kind: 'lang', name: 'z', version: '1.0.0', author: 'y', license: 'MIT' };
  const none = parseManifest(lang);
  assert.deepEqual(none.ok ? [] : none.errors, ['lang 组件要有 contributes']);
  assert.ok(parseManifest({ ...lang, contributes: { keyboard: {} } }).ok);
});

test('服务组件：要声明 provides，服务、主窗口、布局以外的类别不能声明；requires 是服务名数组；window 入口哪个类别都能写；process 是 own 或进程名', () => {
  const svc = { id: 'yanuo.cloud', kind: 'service', name: 'c', version: '1.0.0', author: 'y', license: 'MIT' };
  assert.ok(!parseManifest(svc).ok);
  const ok = parseManifest({ ...svc, provides: ['cloud', 'cloud'] });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.provides, ['cloud']);
  assert.ok(!parseManifest({ ...base, provides: ['x'] }).ok);
  assert.ok(!parseManifest({ ...base, requires: ['Bad Name'] }).ok);
  // 主窗口入口：哪个类别都写在 window，page 是面板页面里的代码
  const both = parseManifest({ ...svc, provides: ['cloud'], page: 'page.js', window: 'window.js' });
  assert.ok(both.ok && both.manifest.page === 'page.js' && both.manifest.window === 'window.js');
  const out = parseManifest({ ...base, window: 'window.js' });
  assert.ok(out.ok && out.manifest.window === 'window.js');
  assert.ok(!parseManifest({ ...svc, provides: ['cloud'], window: '../x.js' }).ok);
  // 进程：要和 main 一起用，写 own 或进程名
  const errorsOf = (more: Record<string, unknown>): string[] => {
    const x = parseManifest({ ...svc, provides: ['cloud'], ...more });
    return x.ok ? [] : x.errors;
  };
  for (const name of ['own', 'voice', 'voice-2']) {
    const x = parseManifest({ ...svc, provides: ['cloud'], main: 'main.js', process: name });
    assert.ok(x.ok && x.manifest.process === name, name);
  }
  assert.ok(!('process' in (parseManifest({ ...svc, provides: ['cloud'], main: 'main.js' }) as { manifest: object }).manifest));
  assert.deepEqual(errorsOf({ process: 'own' }), ['process 要和 main 入口一起用']);
  for (const bad of ['Voice', 'my voice', 'a.b', '', true, 5, ['own'], null]) {
    assert.deepEqual(errorsOf({ main: 'main.js', process: bad }), ['process 要是 own 或进程名(小写字母、数字和 -)'], JSON.stringify(bad));
  }
  const r = parseManifest({ ...base, requires: ['cloud'] });
  assert.ok(r.ok);
  assert.deepEqual(r.manifest.requires, ['cloud']);
});

test('uses：会用的远程服务名数组，哪个类别都能写；重复的只留一个，空数组等于没写；和 requires 各记各的', () => {
  const r = parseManifest({ ...base, uses: ['keyboard', 'panels', 'keyboard'] });
  assert.ok(r.ok);
  assert.deepEqual([r.manifest.uses, r.manifest.requires], [['keyboard', 'panels'], undefined]);
  const both = parseManifest({ ...base, ...bare, kind: 'service', main: 'main.js', provides: ['dictation'], requires: ['usage'], uses: ['keyboard', 'usage'] });
  assert.ok(both.ok);
  assert.deepEqual([both.manifest.requires, both.manifest.uses], [['usage'], ['keyboard', 'usage']]);
  const none = parseManifest({ ...base, uses: [] });
  assert.ok(none.ok && !('uses' in none.manifest));
  assert.ok(!('uses' in (parseManifest(base) as { manifest: object }).manifest));
  for (const bad of ['keyboard', ['Bad Name'], [5], { keyboard: true }, [''], null]) {
    const x = parseManifest({ ...base, uses: bad });
    assert.deepEqual(x.ok ? [] : x.errors, ['uses 要是服务名数组(小写字母、数字和 -)'], JSON.stringify(bad));
  }
});

test('主窗口页面组件：要有 window 入口，写了 page 报错', () => {
  const win = { id: 'yanuo.window-x', kind: 'window', name: 'x', version: '1.0.0', author: 'y', license: 'MIT' };
  const errorsOf = (more: Record<string, unknown>): string[] => {
    const r = parseManifest({ ...win, ...more });
    return r.ok ? [] : r.errors;
  };
  const paged = 'page 是面板页面里的代码，主窗口里的代码写在 window';
  const ok = parseManifest({ ...win, window: 'window.js' });
  assert.ok(ok.ok && ok.manifest.window === 'window.js' && ok.manifest.page === undefined);
  assert.deepEqual(errorsOf({}), ['window 组件要有 window 入口']);
  assert.deepEqual(errorsOf({ page: 'page.js' }), [paged, 'window 组件要有 window 入口']);
  assert.deepEqual(errorsOf({ page: 'page.js', window: 'window.js' }), [paged]);
});

// ---- panel 字段 ----

const panelBase = { id: 'me.clock', kind: 'panel', name: { 'zh-Hans': '时钟', en: 'Clock' }, version: '1.0.0', author: 'me', license: 'MIT' };
const panelMin = { page: 'panel.js', width: 480, height: 200 };

// 只换 panel 字段的清单的错误(合格时为空)
function panelErrors(panel: unknown, more: Record<string, unknown> = {}): string[] {
  const r = parseManifest({ ...panelBase, panel, ...more });
  return r.ok ? [] : r.errors;
}

test('panel：三项必填，其余用默认值；panel 组件的入口只写在 panel.page', () => {
  const r = parseManifest({ ...panelBase, panel: panelMin });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.panel, {
    page: 'panel.js', width: 480, height: 200, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2,
    anchor: 'world', spawn: 'front', glance: false, keep: false, sound: false, focusable: true, slots: [], single: [],
  });
  assert.equal(r.manifest.page, undefined);
  assert.deepEqual(panelErrors(undefined), ['panel 组件要有 panel 字段']);
  const paged = 'page 要和 slot 一起写(部件)，或清单有 provides(面板页面里提供服务)';
  assert.deepEqual(panelErrors(panelMin, { page: 'page.js' }), [paged, 'panel 组件的入口写在 panel.page，不写 page']);
  assert.deepEqual(panelErrors(undefined, { page: 'page.js' }), [paged, 'panel 组件的入口写在 panel.page，不写 page', 'panel 组件要有 panel 字段']);
  for (const bad of [null, 5, 'panel.js', [panelMin]]) assert.deepEqual(panelErrors(bad), ['panel 要是对象'], JSON.stringify(bad));
});

test('panel：写全的清单原样读出来，不认识的键不带出来；插槽读成名字(按清单里的顺序)，写了 single 的另列在 single 里；附着在手上时 glance 默认开', () => {
  const full = {
    page: 'dist/panel.js', width: 1400, height: 490, scale: 2, fps: 60, meters: 0.8, minMeters: 0.4, maxMeters: 1.6,
    anchor: 'head', spawn: 'low', glance: true, keep: true, sound: true, focusable: false,
    slots: { textfield: { single: true }, candidates: { single: true }, layout: {}, sidepage: {}, sidebutton: {} },
  };
  const r = parseManifest({ ...panelBase, panel: { ...full, unknown: 1, open: true, listed: 'no' } });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.panel, { ...full, slots: ['textfield', 'candidates', 'layout', 'sidepage', 'sidebutton'], single: ['textfield', 'candidates'] });
  const glance = (panel: Record<string, unknown>): boolean | undefined => {
    const m = parseManifest({ ...panelBase, panel: { ...panelMin, ...panel } });
    return m.ok ? m.manifest.panel?.glance : undefined;
  };
  assert.deepEqual([glance({ anchor: 'left' }), glance({ anchor: 'right' }), glance({ anchor: 'head' }), glance({}), glance({ anchor: 'left', glance: false })], [true, true, false, false, false]);
});

test('panel：别的类别也能声明面板，照常要自己的入口；没写 panel 的没有这个字段', () => {
  const side = parseManifest({ ...base, panel: panelMin });
  assert.ok(side.ok);
  assert.deepEqual([side.manifest.page, side.manifest.panel?.page], ['page.js', 'panel.js']);
  const service = parseManifest({ ...base, ...bare, kind: 'service', provides: ['notes'], main: 'main.js', panel: { ...panelMin, slots: { wrist: {} } } });
  assert.ok(service.ok);
  assert.deepEqual([service.manifest.panel?.slots, service.manifest.panel?.single], [['wrist'], []]);
  // 别的类别缺自己的入口照样报错；panel 字段不合格也报
  assert.ok(!parseManifest({ ...base, page: undefined, panel: panelMin }).ok);
  assert.ok(!parseManifest({ ...base, panel: { ...panelMin, width: 10 } }).ok);
  const plain = parseManifest(base);
  assert.ok(plain.ok && !('panel' in plain.manifest));
});

test('panel：入口要是包内的相对路径；宽高要是 64–4096 的整数；纹理(宽 × 高 × scale²)不能超过 4194304 像素', () => {
  for (const page of [undefined, '', '../panel.js', '/panel.js', 'C:\\panel.js', 5]) {
    assert.deepEqual(panelErrors({ ...panelMin, page }), ['panel.page 要是组件包内的相对路径'], String(page));
  }
  const size = 'panel.width 和 panel.height 要是 64–4096 的整数';
  for (const [width, height] of [[63, 200], [480, 63], [4097, 200], [480, 4097], [480.5, 200], ['480', 200], [undefined, 200], [480, null], [0, 0], [-480, 200]]) {
    assert.deepEqual(panelErrors({ ...panelMin, width, height }), [size], `${String(width)}×${String(height)}`);
  }
  for (const [width, height] of [[64, 64], [4096, 1024], [1024, 4096], [2048, 2048]]) assert.deepEqual(panelErrors({ ...panelMin, width, height }), [], `${String(width)}×${String(height)}`);
  const texture = 'panel 的纹理(宽 × 高 × scale²)不能超过 4194304 像素';
  assert.deepEqual(panelErrors({ ...panelMin, width: 4096, height: 1025 }), [texture]);
  assert.deepEqual(panelErrors({ ...panelMin, width: 2048, height: 2048, scale: 1.5 }), [texture]);
  assert.deepEqual(panelErrors({ ...panelMin, width: 1024, height: 1024, scale: 2 }), []);
  assert.deepEqual(panelErrors({ ...panelMin, width: 1025, height: 1024, scale: 2 }), [texture]);
  // 键盘的尺寸开 2 倍在上限里
  assert.deepEqual(panelErrors({ ...panelMin, width: 1400, height: 490, scale: 2 }), []);
});

test('panel：scale 只能是 1、1.5、2；fps 要是 1–60 的整数；anchor、spawn 只认名单里的；开关要是 true / false', () => {
  for (const scale of [1, 1.5, 2]) assert.deepEqual(panelErrors({ ...panelMin, scale }), []);
  for (const scale of [0.5, 1.25, 3, '2', null, true]) assert.deepEqual(panelErrors({ ...panelMin, scale }), ['panel.scale 只能是 1、1.5、2'], String(scale));
  for (const fps of [1, 30, 60]) assert.deepEqual(panelErrors({ ...panelMin, fps }), []);
  for (const fps of [0, 61, 29.97, '30', null]) assert.deepEqual(panelErrors({ ...panelMin, fps }), ['panel.fps 要是 1–60 的整数'], String(fps));
  for (const anchor of ['world', 'head', 'left', 'right']) assert.deepEqual(panelErrors({ ...panelMin, anchor }), []);
  for (const anchor of ['hand', 'World', '', 0, null]) assert.deepEqual(panelErrors({ ...panelMin, anchor }), ['panel.anchor 只能是 world / head / left / right'], String(anchor));
  for (const spawn of ['front', 'low', 'side']) assert.deepEqual(panelErrors({ ...panelMin, spawn }), []);
  for (const spawn of ['back', 'Front', 1, null]) assert.deepEqual(panelErrors({ ...panelMin, spawn }), ['panel.spawn 只能是 front / low / side'], String(spawn));
  for (const key of ['glance', 'keep', 'sound', 'focusable']) {
    assert.deepEqual(panelErrors({ ...panelMin, [key]: true }), []);
    assert.deepEqual(panelErrors({ ...panelMin, [key]: false }), []);
    for (const v of ['true', 1, null, 'yes']) assert.deepEqual(panelErrors({ ...panelMin, [key]: v }), [`panel.${key} 要是 true / false`], `${key} ${String(v)}`);
  }
});

test('panel：宽度要 minMeters ≤ meters ≤ maxMeters，都在 0.05–3 米；没写范围时用 0.1–2，默认宽度在这之外时范围放到默认宽度', () => {
  const range = 'panel.minMeters ≤ panel.meters ≤ panel.maxMeters，都在 0.05–3 米';
  const meters = (panel: Record<string, unknown>): number[] | string[] => {
    const r = parseManifest({ ...panelBase, panel: { ...panelMin, ...panel } });
    return r.ok && r.manifest.panel ? [r.manifest.panel.minMeters, r.manifest.panel.meters, r.manifest.panel.maxMeters] : r.ok ? [] : r.errors;
  };
  assert.deepEqual(meters({}), [0.1, 0.5, 2]);
  assert.deepEqual(meters({ meters: 0.8, minMeters: 0.4, maxMeters: 1.6 }), [0.4, 0.8, 1.6]);
  assert.deepEqual(meters({ meters: 0.05, minMeters: 0.05, maxMeters: 3 }), [0.05, 0.05, 3]);
  assert.deepEqual(meters({ meters: 1, minMeters: 1, maxMeters: 1 }), [1, 1, 1]);
  // 没写范围：默认宽度比 0.1 小或比 2 大时范围跟到它
  assert.deepEqual(meters({ meters: 0.08 }), [0.08, 0.08, 2]);
  assert.deepEqual(meters({ meters: 2.5 }), [0.1, 2.5, 2.5]);
  assert.deepEqual(meters({ minMeters: 0.3 }), [0.3, 0.5, 2]);
  // 写了的值不合格一律报错，不替它换成合格的值
  for (const bad of [
    { meters: 0.04 }, { meters: 3.01 }, { meters: '0.5' }, { meters: null }, { minMeters: 0.01 }, { maxMeters: 4 },
    { meters: 0.3, minMeters: 0.4 }, { meters: 1.7, maxMeters: 1.6 }, { minMeters: 1, maxMeters: 0.2 }, { meters: 0.08, minMeters: 0.1 }, { meters: 2.5, maxMeters: 2 },
    { minMeters: 0.6 }, { maxMeters: 0.4 }, { meters: Number.NaN },
  ]) assert.deepEqual(meters(bad), [range], JSON.stringify(bad));
});

test('panel：slots 要是 { 插槽名: {} }(名字用小写字母、数字和 -)，值里只认 single: true；几处不合格时每处报一条', () => {
  const slots = 'panel.slots 要是 { 插槽名: {} }(名字用小写字母、数字和 -)，只放一个部件的插槽写 { "single": true }';
  for (const ok of [{}, { wrist: {} }, { 'side-page': {}, slot2: { single: true } }]) assert.deepEqual(panelErrors({ ...panelMin, slots: ok }), []);
  for (const bad of [
    'layout', [], ['layout'], null, { Layout: {} }, { 'side page': {} }, { '': {} },
    { layout: true }, { layout: null }, { layout: [] }, { layout: 'single' },
    { layout: { single: false } }, { layout: { single: 'yes' } }, { layout: { single: true, max: 2 } }, { layout: { max: 2 } },
  ]) assert.deepEqual(panelErrors({ ...panelMin, slots: bad }), [slots], JSON.stringify(bad));
  assert.deepEqual(panelErrors({ page: '../x.js', width: 10, height: 200, scale: 3, fps: 0, meters: 9, anchor: 'hand', spawn: 'up', keep: 'yes', slots: 'a' }), [
    'panel.page 要是组件包内的相对路径',
    'panel.width 和 panel.height 要是 64–4096 的整数',
    'panel.scale 只能是 1、1.5、2',
    'panel.fps 要是 1–60 的整数',
    'panel.minMeters ≤ panel.meters ≤ panel.maxMeters，都在 0.05–3 米',
    'panel.anchor 只能是 world / head / left / right',
    'panel.spawn 只能是 front / low / side',
    'panel.keep 要是 true / false',
    slots,
  ]);
});

test('parsePanel：只校验 panel 字段；别的类别没写时没有面板也不报错', () => {
  const errors: string[] = [];
  assert.equal(parsePanel(undefined, 'sidepage', errors), undefined);
  assert.equal(parsePanel(undefined, undefined, errors), undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(parsePanel(panelMin, 'service', errors)?.page, 'panel.js');
  assert.equal(parsePanel(undefined, 'panel', errors), undefined);
  assert.equal(parsePanel({ ...panelMin, width: 1 }, 'panel', errors), undefined);
  assert.deepEqual(errors, ['panel 组件要有 panel 字段', 'panel.width 和 panel.height 要是 64–4096 的整数']);
});

test('类别：panel 是类别之一，可以开多个；同类里只用一个的是皮肤和挂进单选插槽的部件，各有选用记录的键', () => {
  assert.ok(COMPONENT_KINDS.includes('panel'));
  assert.ok(!SINGLE_KINDS.has('panel'));
  const panelOf = (slots: object): { panel?: NonNullable<ReturnType<typeof parsePanel>> } => {
    const panel = parsePanel({ ...panelMin, slots }, 'panel', []);
    return panel ? { panel } : {};
  };
  // 单选的插槽名：各块面板清单里写了 single 的合在一起
  const single = singleSlots([panelOf({ candidates: { single: true }, layout: {} }), panelOf({ badge: { single: true }, candidates: {} }), {}]);
  assert.deepEqual([...single].sort(), ['badge', 'candidates']);
  assert.deepEqual([...singleSlots([])], []);
  assert.deepEqual([slotKey('badge'), SKIN_KEY], ['slot:badge', 'skin:']);
  assert.equal(singleKey({ slot: 'candidates' }, single), 'slot:candidates');
  assert.equal(singleKey({ slot: 'badge' }, single), 'slot:badge');
  assert.equal(singleKey({ slot: 'layout' }, single), null);
  assert.equal(singleKey({}, single), null);
  assert.equal(singleKey({ skin: 'skin.css' }, single), 'skin:');
  // 皮肤又挂进单选插槽的按皮肤算
  assert.equal(singleKey({ skin: 'skin.css', slot: 'candidates' }, single), 'skin:');
});

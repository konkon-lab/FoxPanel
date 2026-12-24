import test from 'node:test';
import assert from 'node:assert/strict';
import { everyServices, isInnerPath, isProviderOf, needsOf, parseManifest, parsePanel, providesOf, shapeOf, singleKey, singleSlots, SKIN_KEY, slotKey, textOf, wantsOf } from '../src/shared/manifest.ts';
import { defaultConfig, isVisible } from '../src/shared/schema.ts';
import { COMPONENT_FORMS } from '../src/shared/public/manifest.ts';

const base = { id: 'yanuo.side-numpad', slot: 'sidepage', name: { 'zh-Hans': '小键盘', en: 'Numpad' }, version: '1.0.0', author: 'yanuo', license: 'MIT', page: 'page.js' };
// 由 base 派生非部件清单时移除的两项
const bare = { slot: undefined, page: undefined };

test('合格的清单：没写 config 时没有设置', () => {
  const r = parseManifest(base);
  assert.ok(r.ok);
  assert.deepEqual(r.manifest.settings, []);
  assert.deepEqual(r.manifest.sections, []);
  assert.equal(r.manifest.page, 'page.js');
});

test('缺字段、id 格式不对、写了 kind 都报错', () => {
  const r = parseManifest({ ...base, id: 'Numpad', kind: 'widget', version: '1', license: '' });
  assert.ok(!r.ok);
  assert.equal(r.errors.length, 4);
  assert.equal(r.errors[0], '未知字段 kind');
});

test('部件缺 page；media 入口哪种组件都能写，要是组件包内的相对路径', () => {
  assert.ok(!parseManifest({ ...base, page: undefined }).ok);
  const r = parseManifest({ ...base, ...bare, main: 'main.js', media: 'media.js', provides: { output: {} } });
  assert.ok(r.ok);
  assert.equal(r.manifest.media, 'media.js');
  assert.ok(parseManifest({ ...base, media: 'media.js' }).ok);
  assert.ok(!('media' in (parseManifest(base) as { manifest: object }).manifest));
  assert.ok(!parseManifest({ ...base, media: '../media.js' }).ok);
});

test('清单没有 kind 字段；清单最外层不认识的字段各报一条', () => {
  for (const kind of ['sidepage', 'service', 'panel', 'shell']) {
    const r = parseManifest({ ...base, kind });
    assert.deepEqual(r.ok ? [] : r.errors, ['未知字段 kind'], kind);
  }
  const stray = parseManifest({ ...base, shell: { width: 1400, height: 490 }, own: true, ime: { schema: 'clover' }, layout: 'layout.json' });
  assert.deepEqual(stray.ok ? [] : stray.errors, ['未知字段 shell', '未知字段 own', '未知字段 ime', '未知字段 layout']);
  // 已识别字段的值有误时报告各自的错误
  const known = [
    'id', 'name', 'version', 'author', 'license', 'description', 'repository', 'bugs', 'icon', 'enabled', 'accepts',
    'page', 'media', 'panel', 'window', 'main', 'process', 'slot', 'data', 'renderer', 'skin', 'contributes', 'config', 'provides', 'requires',
  ];
  const all = parseManifest(Object.fromEntries(known.map(key => [key, 0])));
  assert.ok(!all.ok);
  assert.deepEqual(all.errors.filter(e => e.startsWith('未知字段')), []);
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
  // meta.default 即使填写也不采用，与音频设备相同：默认值仍为空串
  const preset = parseManifest({ ...base, config: pick({ service: 'synthesizer', default: 'yanuo.synth' }) });
  assert.ok(preset.ok, JSON.stringify(!preset.ok && preset.errors));
  assert.deepEqual(defaultConfig(preset.manifest.settings), { provider: '' });
  for (const meta of [{}, { service: 5 }, { service: 'Bad Name' }, { service: '' }]) {
    const x = parseManifest({ ...base, config: pick(meta) });
    assert.deepEqual(x.ok ? [] : x.errors, ['config.dict.provider 的 role: provider 须包含 service(服务名，仅可包含小写字母、数字和 -)'], JSON.stringify(meta));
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
  const r = parseManifest({ ...base, ...bare, main: 'main.js', provides: { output: {} }, config: section(dict) });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(defaultConfig(r.manifest.settings), { voice: 'my-own', voices: [{ name: 'x', id: 'y' }], out: '', mic: '' });
  const bad = (field: object): void => assert.ok(!parseManifest({ ...base, config: section({ ...dict, f: field }) }).ok, JSON.stringify(field));
  bad({ ...dict.voice, meta: { description: '音色', default: 'my-own' } });
  bad({ ...dict.voice, meta: { description: '音色', default: 'a', optionsFrom: { setting: 'x' } } });
  bad({ type: 'array', inner: { type: 'object', dict: {} }, meta: { description: 't' } });
  bad({ ...dict.voices, meta: { description: 't', default: [{ name: 1 }] } });
  bad({ type: 'string', meta: { description: 'k', role: 'secret', share: 'Bad Name' } });
});

test('config：meta.expose 只能写 true，普通设置项和带 share 的 secret 都能写，写入设置项；未填写的设置项不含该字段', () => {
  const service = { ...base, ...bare, main: 'main.js', provides: { cloud: {} } };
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
  // secret 无默认值，是否填写 expose 结果相同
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
  const missing = 'config 中的 domain 声明了 expose，清单须声明 provides';
  const win = { ...bare, id: 'yanuo.window-x', window: 'window.js' };
  // 部件和主窗口组件都没写 provides
  assert.deepEqual(errorsOf({}), [missing]);
  assert.deepEqual(errorsOf(win), [missing]);
  assert.deepEqual(errorsOf({}, { apiKey: dict.apiKey }), ['config 中的 apiKey 声明了 expose，清单须声明 provides']);
  // provides 为空对象时同样报错
  assert.deepEqual(errorsOf({ ...bare, main: 'main.js', provides: {} }), [missing]);
  assert.deepEqual(errorsOf({ ...win, provides: { cloud: {} } }), []);
  assert.deepEqual(errorsOf({ provides: { cloud: {} } }), []);
  assert.deepEqual(errorsOf({ ...bare, main: 'main.js', provides: { cloud: {} } }), []);
  assert.deepEqual(errorsOf({}, { note: dict.note }), []);
});

test('config：下拉选项的小字写在 meta.sub，可省略、可按语言分写；格式不对时报出是第几项，分段按钮的选项不能写', () => {
  const sub = { 'zh-Hans': '女声', en: 'Female' };
  const list = (value: unknown): object[] => [{ type: 'const', value: 'a', meta: { description: '甲 · 一' } }, { type: 'const', value: 'b', meta: { description: '乙', sub: value } }];
  const parse = (value: unknown, meta: object = {}): ReturnType<typeof parseManifest> =>
    parseManifest({ ...base, config: section({ voice: { type: 'union', list: list(value), meta: { description: '音色', default: 'a', ...meta } } }) });
  for (const value of ['女声', sub]) {
    const r = parse(value);
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
    const voice = r.manifest.settings[0];
    assert.deepEqual(voice?.type === 'select' && voice.options, [{ value: 'a', label: '甲 · 一' }, { value: 'b', label: '乙', sub: value }]);
  }
  for (const value of ['', 1, null, {}, ['女声'], { 'zh-Hans': 1 }]) {
    const r = parse(value);
    assert.deepEqual(r.ok ? [] : r.errors, ['config.dict.voice.list[1].meta.sub 格式不对'], JSON.stringify(value));
  }
  const radio = parse(sub, { role: 'radio' });
  assert.deepEqual(radio.ok ? [] : radio.errors, ['config.dict.voice 的 role: radio 的选项不能填写 sub']);
});

test('config：optionsFrom 的 sub(选项旁的小字取自表格的哪一列)可省略，填写时须为标识符', () => {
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
    assert.deepEqual(r.errors, ['config.dict.voice.meta.optionsFrom 应为 { setting, value, label, sub? }']);
  }
  // 分段按钮没有位置显示小字
  const radio = parseManifest({
    ...base,
    config: section({ voice: { type: 'union', list: options('a'), meta: { description: '音色', default: 'a', role: 'radio', optionsFrom: { setting: 'rows', value: 'id', label: 'name', sub: 'model' } } }, rows }),
  });
  assert.deepEqual(radio.ok ? [] : radio.errors, ['config.dict.voice 的 role: radio 的 optionsFrom 不能填写 sub']);
  // 指向的设置要是表格
  assert.ok(!parse({ setting: 'voice', value: 'id', label: 'name' }).ok);
});

test('config：报错写明位置，一个设置项只报第一处', () => {
  const errorsOf = (dict: object): string[] => {
    const r = parseManifest({ ...base, config: section(dict) });
    return r.ok ? [] : r.errors;
  };
  assert.deepEqual(errorsOf({ '1a': { type: 'boolean' } }), ['config.dict.1a 的键应为以字母开头的标识符']);
  assert.deepEqual(errorsOf({ a: { type: 'color', meta: { description: 'a' } } }), ['config.dict.a.type 应为 boolean / number / string / union / array 之一']);
  assert.deepEqual(errorsOf({ a: { type: 'number', meta: { description: 'a', default: 1, max: '9' } } }), ['config.dict.a.meta.max 应为数字']);
  assert.deepEqual(errorsOf({ a: { type: 'string', meta: { description: 'a', role: 'password' } } }), ['config.dict.a.meta.role 应为 secret / audioOutput / audioInput / directory / provider 之一']);
  assert.deepEqual(errorsOf({ a: { type: 'string', meta: { description: 'a', role: 'directory' } } }), ['config.dict.a.meta.default 应为字符串']);
  assert.deepEqual(errorsOf({ a: { type: 'union', list: [{ type: 'const', value: 1 }], meta: { description: 'a', default: 'x' } } }), ['config.dict.a.list 每项应为 { type: "const", value: 字符串 }']);
  assert.deepEqual(errorsOf({ a: { type: 'array', meta: { description: 'a' } } }), ['config.dict.a.inner 缺少']);
  assert.deepEqual(errorsOf({ a: { type: 'array', inner: { type: 'number', meta: { min: 'x' } }, meta: { description: 'a' } } }), ['config.dict.a.inner.meta.min 应为数字']);
  assert.deepEqual(errorsOf({ a: { type: 'array', inner: { type: 'string' }, meta: { description: 'a', default: [1] } } }), ['config.dict.a.meta.default 每项应为 string']);
  // 说明和显示条件格式有误时继续检查后续项
  assert.deepEqual(
    errorsOf({ a: { type: 'boolean', meta: { description: 'a', hint: 1, visible: { a: [] } } } }),
    ['config.dict.a.meta.hint 格式不对', 'config.dict.a.meta.visible 应为 { 设置键: 值或值的数组 }', 'config.dict.a.meta.default 应为布尔值'],
  );
});

// provides 不合格时所报的错误
const PROVIDES = 'provides 应为 { 服务名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "version"(服务接口的版本，如 "1.0.0")';

test('清单：几处不合格时按字段顺序全部报出', () => {
  const r = parseManifest({ id: 'a.b', slot: 'sidepage', name: 'n', version: '1.0.0', author: 'a', license: 'MIT', page: '../p.js', provides: 'x', process: 'own', contributes: { osc: 1 } });
  assert.ok(!r.ok);
  assert.deepEqual(r.errors, [
    PROVIDES,
    'process 须与 main 入口同时声明',
    'page 应为组件包内的相对路径',
    'contributes 中的服务名须同时写在 requires 中',
  ]);
});

test('config：分段按钮(union role radio)和滑块(number role slider，要有 min / max)', () => {
  const dict = {
    theme: { type: 'union', list: options('light', 'dark'), meta: { description: '主题', default: 'light', role: 'radio' } },
    zoom: { type: 'number', meta: { description: '缩放', default: 1, min: 0.5, max: 1.5, step: 0.05, role: 'slider' } },
    port: { type: 'number', meta: { description: '端口', default: 9000, max: 65535 } },
  };
  const r = parseManifest({ ...base, config: section(dict) });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const [theme, zoom, port] = r.manifest.settings;
  assert.ok(theme?.type === 'select' && theme.radio === true);
  assert.deepEqual(zoom, { key: 'zoom', label: '缩放', type: 'number', default: 1, min: 0.5, max: 1.5, step: 0.05, slider: true });
  assert.deepEqual(port, { key: 'port', label: '端口', type: 'number', default: 9000, max: 65535 });
  const bad = (field: object): void => assert.ok(!parseManifest({ ...base, config: section({ f: field }) }).ok, JSON.stringify(field));
  bad({ type: 'number', meta: { description: 'z', default: 1, role: 'slider' } });
  bad({ type: 'number', meta: { description: 'z', default: 1, min: 0, role: 'slider' } });
  bad({ type: 'number', meta: { description: 'z', default: 1, min: 0, max: 2, step: 'x', role: 'slider' } });
  bad({ type: 'number', meta: { description: 'z', default: 1, role: 'knob' } });
  bad({ ...dict.theme, meta: { ...dict.theme.meta, role: 'tabs' } });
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

test('布局是挂进 layout 插槽的部件：provides 里写布局名，语言在 requires 里写它；部件写了 provides 仍是部件', () => {
  const layout = { id: 'yanuo.nine', slot: 'layout', name: 'n', version: '1.0.0', author: 'y', license: 'MIT', page: 'page.js' };
  const ok = parseManifest({ ...layout, provides: { 't9-keys': {} } });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.provides, { 't9-keys': {} });
  assert.deepEqual(shapeOf(ok.manifest), { form: 'part', of: 'layout' });
  // 只有数据文件的布局
  const drawn = parseManifest({ ...layout, page: undefined, data: 'layout.json', renderer: 'keys', requires: { keys: {} }, provides: { 'full-keys': {} } });
  assert.ok(drawn.ok);
  assert.deepEqual(shapeOf(drawn.manifest), { form: 'part', of: 'layout' });
  // 没写 provides 的清单也合格
  assert.ok(parseManifest(layout).ok);
  // 语言在 requires 里写布局名
  const lang = parseManifest({ ...layout, ...bare, id: 'yanuo.zh', contributes: { keyboard: { schema: 'clover' } }, requires: { 'full-keys': {}, keyboard: {} } });
  assert.ok(lang.ok);
  assert.deepEqual(lang.manifest.requires, { 'full-keys': {}, keyboard: {} });
  assert.deepEqual(shapeOf(lang.manifest), { form: 'data', of: 'keyboard' });
});

test('data 和 renderer：没有页面代码的部件的数据文件和画它的服务名，一起写、不和 page 一起写，renderer 是 requires 里必需的服务；写了 slot 的组件要有 page 或 data', () => {
  const part = { id: 'yanuo.ru', slot: 'layout', name: 'r', version: '1.0.0', author: 'y', license: 'MIT', provides: { 'full-keys': {} }, requires: { keys: {} } };
  const errors = (more: Record<string, unknown>): string[] => {
    const r = parseManifest({ ...part, ...more });
    return r.ok ? [] : r.errors;
  };
  const ok = parseManifest({ ...part, data: 'layout.json', renderer: 'keys' });
  assert.ok(ok.ok);
  assert.deepEqual([ok.manifest.data, ok.manifest.renderer, ok.manifest.page], ['layout.json', 'keys', undefined]);
  assert.deepEqual(errors({ data: 'layout.json' }), ['data 与 renderer 须同时声明']);
  assert.deepEqual(errors({ page: 'page.js', renderer: 'keys' }), ['data 与 renderer 须同时声明']);
  assert.deepEqual(errors({ page: 'page.js', data: 'layout.json', renderer: 'keys' }), ['data 为无页面代码部件的数据，不能与 page 同时声明']);
  for (const renderer of ['kb', 'Keys', 'constructor', 5]) assert.deepEqual(errors({ data: 'layout.json', renderer }), ['renderer 应为清单 requires 中声明的必需服务名'], String(renderer));
  for (const requires of [undefined, { keys: { optional: true } }]) {
    assert.deepEqual(errors({ data: 'layout.json', renderer: 'keys', requires }), ['renderer 应为清单 requires 中声明的必需服务名'], JSON.stringify(requires));
  }
  assert.deepEqual(errors({}), ['声明 slot 的组件须提供 page 入口或 data 数据文件']);
  // data 要和 slot 一起写
  assert.deepEqual(errors({ data: 'layout.json', renderer: 'keys', slot: undefined }), ['data 须与 slot 同时声明']);
  // data 是组件包内的相对路径
  assert.ok(errors({ data: '../layout.json', renderer: 'keys' }).length > 0);
  // 都没写的清单里没有这两个字段
  const plain = parseManifest(base);
  assert.ok(plain.ok && !('data' in plain.manifest) && !('renderer' in plain.manifest));
});

// 有 page 但无 slot 和 provides 的清单所报的错误
const PAGED = 'page 为面板页面代码：须与 slot 同时声明(部件)，或清单声明 provides(在面板页面中提供服务)；主窗口代码应声明于 window';
// 未填写任何内容的清单所报的错误
const EMPTY = '清单无有效内容：panel、slot、skin、contributes、page、media、window、main、provides、config 至少须声明一项';

test('slot：部件挂进的插槽名(小写字母、数字和 -)，由面板命名；page 须与 slot 同时填写，或清单含 provides', () => {
  const errorsOf = (raw: Record<string, unknown>): string[] => {
    const r = parseManifest(raw);
    return r.ok ? [] : r.errors;
  };
  const ok = parseManifest(base);
  assert.ok(ok.ok && ok.manifest.slot === 'sidepage');
  const named = parseManifest({ ...base, slot: 'widgets' });
  assert.ok(named.ok && named.manifest.slot === 'widgets');
  assert.deepEqual(shapeOf(named.manifest), { form: 'part', of: 'widgets' });
  // 部件也能提供服务
  const service = parseManifest({ ...base, slot: 'widgets', provides: { notes: {} } });
  assert.ok(service.ok && service.manifest.slot === 'widgets');
  for (const slot of ['Widgets', 'side page', 'a.b', '', 5, null, ['widgets']]) {
    assert.deepEqual(errorsOf({ ...base, slot }), ['slot 应为插槽名(小写字母、数字和 -)'], JSON.stringify(slot));
  }
  assert.deepEqual(errorsOf({ ...base, slot: undefined }), [PAGED]);
  assert.deepEqual(errorsOf({ ...base, page: undefined }), ['声明 slot 的组件须提供 page 入口或 data 数据文件']);
  // 有 page 没有 slot：提供服务的可以，别的报错
  const lang = { ...base, ...bare, contributes: { keyboard: {} }, requires: { keyboard: {} } };
  assert.deepEqual(errorsOf(lang), []);
  assert.ok(!('slot' in (parseManifest(lang) as { manifest: object }).manifest));
  assert.deepEqual(errorsOf({ ...lang, page: 'page.js' }), [PAGED]);
  assert.deepEqual(errorsOf({ ...lang, page: 'page.js', slot: 'widgets' }), []);
  assert.deepEqual(errorsOf({ ...base, slot: undefined, provides: { notes: {} } }), []);
  assert.deepEqual(errorsOf({ ...base, slot: undefined, provides: {} }), [PAGED]);
});

test('contributes：{ 服务名: 数据 }，数据原样留在清单里；服务名须写在 requires 里，必需与否由那里定；未填写任何内容的清单报错', () => {
  const optional = { optional: true } as const;
  const contributes = { keyboard: { schema: 'clover' }, usage: [1, 'a'], osc: null };
  const ok = parseManifest({ ...base, requires: { keys: {}, usage: optional, keyboard: {}, osc: optional }, contributes });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.contributes, contributes);
  // 必需的服务名是没写 optional 的；用到的全部服务名里必需的在前，可选的跟在后面
  assert.deepEqual(needsOf(ok.manifest), ['keys', 'keyboard']);
  assert.deepEqual(wantsOf(ok.manifest), ['keys', 'keyboard', 'usage', 'osc']);
  assert.deepEqual([needsOf({ requires: {} }), needsOf({ requires: { a: {} } }), needsOf({ requires: { c: optional } })], [[], ['a'], []]);
  assert.deepEqual([wantsOf({ requires: {} }), wantsOf({ requires: { c: optional } }), wantsOf({ requires: { c: optional, b: optional, a: {} } })], [[], ['c'], ['a', 'c', 'b']]);
  // 有一个服务名没写在 requires 里
  for (const requires of [undefined, {}, { keyboard: {}, usage: optional }, { keys: {} }]) {
    const r = parseManifest({ ...base, requires, contributes });
    assert.deepEqual(r.ok ? [] : r.errors, ['contributes 中的服务名须同时写在 requires 中'], JSON.stringify(requires));
  }
  assert.ok(!parseManifest({ ...base, contributes: { constructor: {} } }).ok);
  for (const none of [{}, undefined]) {
    const empty = parseManifest({ ...base, contributes: none });
    assert.ok(empty.ok);
    assert.deepEqual([empty.manifest.contributes, needsOf(empty.manifest)], [{}, []]);
  }
  // 键不是服务名、不是对象
  for (const contributes of [{ Keyboard: {} }, { 'key board': {} }, { 'a.b': {} }, { '': {} }, [], ['keyboard'], 'keyboard', 5, null]) {
    const r = parseManifest({ ...base, contributes });
    assert.deepEqual(r.ok ? [] : r.errors, ['contributes 应为 { 服务名: 数据 }'], JSON.stringify(contributes));
  }
  const lang = { id: 'yanuo.zh', name: 'z', version: '1.0.0', author: 'y', license: 'MIT' };
  const none = parseManifest({ ...lang, requires: { 'full-keys': {}, osc: { optional: true } }, icon: 'icon.svg', description: 'd' });
  assert.deepEqual(none.ok ? [] : none.errors, [EMPTY]);
  // 十项中填写任意一项即视为有内容
  const config = { type: 'object', dict: { a: { type: 'boolean', meta: { description: 'a', default: true } } } };
  const contents: Record<string, unknown>[] = [
    { panel: { page: 'panel.js', width: 480, height: 200 } }, { slot: 'sidepage', page: 'page.js' }, { skin: 'skin.css' }, { contributes: { keyboard: {} }, requires: { keyboard: {} } },
    { page: 'page.js', provides: { notes: {} } }, { media: 'media.js' }, { window: 'window.js' }, { main: 'main.js' }, { provides: { notes: {} } }, { config },
  ];
  for (const content of contents) {
    const r = parseManifest({ ...lang, ...content });
    assert.deepEqual(r.ok ? [] : r.errors, [], JSON.stringify(Object.keys(content)));
  }
});

test('accepts：{ 服务名: 名字 }，服务名要在清单的 provides 里，名字是文字或按语言写；没写的清单没有这个字段', () => {
  const svc = { id: 'yanuo.ime', name: 'i', version: '1.0.0', author: 'y', license: 'MIT', main: 'main.js', provides: { keyboard: {}, notes: {} } };
  const errorsOf = (more: Record<string, unknown>): string[] => {
    const r = parseManifest({ ...svc, ...more });
    return r.ok ? [] : r.errors;
  };
  const accepts = { keyboard: { 'zh-Hans': '语言', en: 'Languages' }, notes: '便签' };
  const ok = parseManifest({ ...svc, accepts });
  assert.ok(ok.ok);
  assert.deepEqual(ok.manifest.accepts, accepts);
  assert.deepEqual(errorsOf({ accepts: {} }), []);
  assert.ok(!('accepts' in (parseManifest(svc) as { manifest: object }).manifest));
  const bad = 'accepts 应为 { 服务名: 名字 }，且服务名须在清单的 provides 中';
  for (const wrong of [{ osc: '地址' }, { keyboard: '' }, { keyboard: 5 }, { keyboard: { fr: 'Langues' } }, { keyboard: '语言', osc: '地址' }, ['keyboard'], 'keyboard', null]) {
    assert.deepEqual(errorsOf({ accepts: wrong }), [bad], JSON.stringify(wrong));
  }
  // 没有 provides 的清单写了也报
  assert.deepEqual(errorsOf({ provides: undefined, accepts: { keyboard: '语言' } }), [bad]);
});

test('provides：{ 服务名: {} }，可写服务接口的版本 version；哪种组件都能写，空对象视为未填写；数组写法和不认识的键报错', () => {
  const provides = { cloud: {}, panels: { version: '1.2.0' } };
  for (const more of [{}, bare]) {
    const r = parseManifest({ ...base, ...more, provides });
    assert.ok(r.ok);
    assert.deepEqual([r.manifest.provides, providesOf(r.manifest)], [provides, ['cloud', 'panels']]);
  }
  for (const none of [{}, undefined]) {
    const r = parseManifest({ ...base, provides: none });
    assert.ok(r.ok);
    assert.deepEqual([r.manifest.provides, providesOf(r.manifest)], [{}, []]);
  }
  const bads = [
    ['cloud'], [], 'cloud', 5, null, { 'Bad Name': {} }, { '': {} }, { cloud: true }, { cloud: null }, { cloud: [] }, { cloud: '1.0.0' },
    { cloud: { version: 1 } }, { cloud: { version: null } }, { cloud: { optional: true } }, { cloud: { version: '1.0.0', every: true } }, { cloud: {}, panels: [] },
  ];
  for (const bad of bads) {
    const x = parseManifest({ ...base, provides: bad });
    assert.deepEqual(x.ok ? [] : x.errors, [PROVIDES], JSON.stringify(bad));
  }
});

test('提供的服务：服务名与对象的内置属性同名时，仅清单里写了的算提供', () => {
  const none = { provides: { cloud: {} } };
  for (const name of ['constructor', 'cloud-2']) assert.ok(!isProviderOf(none, name), name);
  assert.ok(!isProviderOf({ provides: {} }, 'constructor') && isProviderOf(none, 'cloud'));
  const r = parseManifest({ ...base, provides: { constructor: {} } });
  assert.ok(r.ok && isProviderOf(r.manifest, 'constructor'));
  // accepts 中的服务名同样只认写在 provides 里的
  assert.ok(!parseManifest({ ...base, ...none, accepts: { constructor: 'x' } }).ok);
});

test('window 入口哪种组件都能写；process 是 own 或进程名', () => {
  const svc = { id: 'yanuo.cloud', name: 'c', version: '1.0.0', author: 'y', license: 'MIT' };
  assert.ok(!parseManifest(svc).ok);
  // 主窗口入口：哪种组件都写在 window，page 是面板页面里的代码
  const both = parseManifest({ ...svc, provides: { cloud: {} }, page: 'page.js', window: 'window.js' });
  assert.ok(both.ok && both.manifest.page === 'page.js' && both.manifest.window === 'window.js');
  const out = parseManifest({ ...base, window: 'window.js' });
  assert.ok(out.ok && out.manifest.window === 'window.js');
  assert.ok(!parseManifest({ ...svc, provides: { cloud: {} }, window: '../x.js' }).ok);
  // 进程：要和 main 一起用，写 own 或进程名
  const errorsOf = (more: Record<string, unknown>): string[] => {
    const x = parseManifest({ ...svc, provides: { cloud: {} }, ...more });
    return x.ok ? [] : x.errors;
  };
  for (const name of ['own', 'voice', 'voice-2']) {
    const x = parseManifest({ ...svc, provides: { cloud: {} }, main: 'main.js', process: name });
    assert.ok(x.ok && x.manifest.process === name, name);
  }
  assert.ok(!('process' in (parseManifest({ ...svc, provides: { cloud: {} }, main: 'main.js' }) as { manifest: object }).manifest));
  assert.deepEqual(errorsOf({ process: 'own' }), ['process 须与 main 入口同时声明']);
  for (const bad of ['Voice', 'my voice', 'a.b', '', true, 5, ['own'], null]) {
    assert.deepEqual(errorsOf({ main: 'main.js', process: bad }), ['process 应为 own 或进程名(小写字母、数字和 -)'], JSON.stringify(bad));
  }
});

test('requires：{ 服务名: {} }，没有提供者也能工作的写 optional，全部提供者都用的写 every，接受的版本范围写 version；哪种组件都能写，空对象视为未填写；数组写法和不认识的键报错，uses 是未知字段', () => {
  const requires = {
    keyboard: {}, panels: { optional: true }, output: { optional: true, every: true }, clock: { every: true },
    lyrics: { version: '^1.2.0' }, notes: { optional: true, version: '>=1.0.0' },
  };
  const r = parseManifest({ ...base, requires });
  assert.ok(r.ok);
  assert.deepEqual(r.manifest.requires, requires);
  const service = parseManifest({ ...base, ...bare, main: 'main.js', provides: { dictation: {} }, requires });
  assert.ok(service.ok);
  assert.deepEqual(service.manifest.requires, requires);
  for (const none of [{}, undefined]) {
    const empty = parseManifest({ ...base, requires: none });
    assert.ok(empty.ok);
    assert.deepEqual(empty.manifest.requires, {});
  }
  const wrong = 'requires 应为 { 服务名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "optional": true(没有提供者也能工作)、"every": true(全部提供者都用)和 "version"(接受的版本范围，如 "^1.2.0")';
  const bads = [
    ['keyboard'], [], 'keyboard', 5, null, { 'Bad Name': {} }, { '': {} }, { keyboard: true }, { keyboard: null }, { keyboard: [] },
    { keyboard: { optional: false } }, { keyboard: { optional: 'true' } }, { keyboard: { must: true } }, { keyboard: { optional: true, must: true } },
    { keyboard: { every: false } }, { keyboard: { optional: true, every: 1 } }, { keyboard: { version: 1 } }, { keyboard: { version: null } }, { keyboard: '^1.0.0' },
  ];
  for (const bad of bads) {
    const x = parseManifest({ ...base, requires: bad });
    assert.deepEqual(x.ok ? [] : x.errors, [wrong], JSON.stringify(bad));
  }
  // 全部提供者都用的服务不能写范围，每个这样的服务名报一条
  const both = parseManifest({ ...base, requires: { a: { every: true, version: '^1.0.0' }, b: { version: '^1.0.0' }, c: { optional: true, every: true, version: '*' } } });
  assert.deepEqual(both.ok ? [] : both.errors, ['requires 中 a 的 every 与 version 不能同时声明', 'requires 中 c 的 every 与 version 不能同时声明']);
  // every、version 与是否必需无关；任何一个组件写了 every，这个服务名就是全部提供者都用的
  assert.deepEqual(needsOf(r.manifest), ['keyboard', 'clock', 'lyrics']);
  assert.deepEqual([...everyServices([{ requires: { keyboard: {} } }, r.manifest, { requires: {} }])], ['output', 'clock']);
  assert.deepEqual([...everyServices([{ requires: { output: { optional: true } } }])], []);
  const old = parseManifest({ ...base, uses: ['keyboard'] });
  assert.deepEqual(old.ok ? [] : old.errors, ['未知字段 uses']);
});

test('主窗口里的代码写在 window；没有 slot 也没有 provides 的 page 报错', () => {
  const win = { id: 'yanuo.window-x', name: 'x', version: '1.0.0', author: 'y', license: 'MIT' };
  const errorsOf = (more: Record<string, unknown>): string[] => {
    const r = parseManifest({ ...win, ...more });
    return r.ok ? [] : r.errors;
  };
  const ok = parseManifest({ ...win, window: 'window.js' });
  assert.ok(ok.ok && ok.manifest.window === 'window.js' && ok.manifest.page === undefined);
  assert.deepEqual(errorsOf({}), [EMPTY]);
  assert.deepEqual(errorsOf({ page: 'page.js' }), [PAGED]);
  assert.deepEqual(errorsOf({ page: 'page.js', window: 'window.js' }), [PAGED]);
  assert.deepEqual(errorsOf({ page: 'page.js', window: 'window.js', provides: { notes: {} } }), []);
});

test('shapeOf：形式由清单填写的字段决定，panel、slot、skin 依次优先；部件带插槽名，数据带 contributes 的第一个服务名', () => {
  const panel = { page: 'panel.js', width: 480, height: 200 };
  const cases: [Record<string, unknown>, ReturnType<typeof shapeOf>][] = [
    [{ panel }, { form: 'panel' }],
    [{ panel, slot: 'sidepage', page: 'page.js', provides: { notes: {} }, window: 'window.js' }, { form: 'panel' }],
    [{ slot: 'sidepage', page: 'page.js' }, { form: 'part', of: 'sidepage' }],
    [{ slot: 'layout', data: 'layout.json', renderer: 'keys', requires: { keys: {} }, provides: { 'full-keys': {} }, window: 'window.js' }, { form: 'part', of: 'layout' }],
    [{ skin: 'skin.css' }, { form: 'skin' }],
    [{ skin: 'skin.css', window: 'window.js', contributes: { keyboard: {} } }, { form: 'skin' }],
    // 数据：只在 contributes 里给数据，没有代码入口、不提供服务
    [{ contributes: { keyboard: {} } }, { form: 'data', of: 'keyboard' }],
    [{ contributes: { osc: [], keyboard: {} }, requires: { 'full-keys': {} }, config: { type: 'object', dict: {} } }, { form: 'data', of: 'osc' }],
    [{ contributes: {}, window: 'window.js' }, { form: 'window' }],
    [{ contributes: { keyboard: {} }, window: 'window.js' }, { form: 'window' }],
    [{ contributes: { keyboard: {} }, main: 'main.js' }, { form: 'service' }],
    [{ contributes: { keyboard: {} }, media: 'media.js' }, { form: 'service' }],
    [{ contributes: { keyboard: {} }, provides: { notes: {} } }, { form: 'service' }],
    // 主窗口页面：有 window 入口，并且不提供服务或没有别的代码入口
    [{ window: 'window.js' }, { form: 'window' }],
    [{ window: 'window.js', main: 'main.js' }, { form: 'window' }],
    [{ window: 'window.js', media: 'media.js' }, { form: 'window' }],
    [{ window: 'window.js', provides: { notes: {} } }, { form: 'window' }],
    [{ window: 'window.js', main: 'main.js', provides: { notes: {} } }, { form: 'service' }],
    [{ window: 'window.js', page: 'page.js', provides: { notes: {} } }, { form: 'service' }],
    // 其余是服务
    [{ main: 'main.js', provides: { notes: {} } }, { form: 'service' }],
    [{ main: 'main.js' }, { form: 'service' }],
    [{ media: 'media.js' }, { form: 'service' }],
    [{ provides: { notes: {} } }, { form: 'service' }],
    [{ provides: { notes: {} }, config: { type: 'object', dict: {} } }, { form: 'service' }],
    [{ config: { type: 'object', dict: {} } }, { form: 'service' }],
  ];
  for (const [fields, shape] of cases) {
    // contributes 里的服务名都写进 requires
    const given = Object.fromEntries(Object.keys(fields['contributes'] ?? {}).map(name => [name, {}]));
    const requires = { ...fields['requires'] as object | undefined, ...given };
    const r = parseManifest({ id: 'me.x', name: 'x', version: '1.0.0', author: 'me', license: 'MIT', ...fields, requires });
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
    assert.deepEqual(shapeOf(r.manifest), shape, JSON.stringify(Object.keys(fields)));
  }
  assert.deepEqual([...COMPONENT_FORMS], ['panel', 'part', 'skin', 'data', 'window', 'service']);
});

// ---- panel 字段 ----

const panelBase = { id: 'me.clock', name: { 'zh-Hans': '时钟', en: 'Clock' }, version: '1.0.0', author: 'me', license: 'MIT' };
const panelMin = { page: 'panel.js', width: 480, height: 200 };

// 只换 panel 字段的清单的错误(合格时为空)
function panelErrors(panel: unknown, more: Record<string, unknown> = {}): string[] {
  const r = parseManifest({ ...panelBase, panel, ...more });
  return r.ok ? [] : r.errors;
}

test('panel：三项必填，其余用默认值；面板的入口写在 panel.page', () => {
  const r = parseManifest({ ...panelBase, panel: panelMin });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.panel, {
    page: 'panel.js', width: 480, height: 200, scale: 1, fps: 30, meters: 0.5, minMeters: 0.1, maxMeters: 2,
    anchor: 'world', spawn: 'front', glance: false, keep: false, sound: false, focusable: true, slots: [], single: [], names: {}, pieces: [],
  });
  assert.equal(r.manifest.page, undefined);
  assert.deepEqual(panelErrors(undefined), [EMPTY]);
  assert.deepEqual(panelErrors(panelMin, { page: 'page.js' }), [PAGED]);
  for (const bad of [null, 5, 'panel.js', [panelMin]]) assert.deepEqual(panelErrors(bad), ['panel 应为对象'], JSON.stringify(bad));
});

test('panel：完整填写的清单按原样读取，未识别的键不保留；插槽读成名字(按清单里的顺序)，写了 single 的另列在 single 里，起了名字的记在 names 里；附着在手上时 glance 默认开', () => {
  const layoutName = { 'zh-Hans': '键盘布局', en: 'Keyboard layout' };
  const full = {
    page: 'dist/panel.js', width: 1400, height: 490, scale: 2, fps: 60, meters: 0.8, minMeters: 0.4, maxMeters: 1.6,
    anchor: 'head', spawn: 'low', glance: true, keep: true, sound: true, focusable: false,
    slots: { textfield: { single: true, name: '输入框' }, candidates: { single: true }, layout: { name: layoutName }, sidepage: {}, sidebutton: {} },
  };
  const r = parseManifest({ ...panelBase, panel: { ...full, unknown: 1, open: true, listed: 'no' } });
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  assert.deepEqual(r.manifest.panel, {
    ...full, slots: ['textfield', 'candidates', 'layout', 'sidepage', 'sidebutton'], single: ['textfield', 'candidates'], names: { textfield: '输入框', layout: layoutName }, pieces: [],
  });
  const glance = (panel: Record<string, unknown>): boolean | undefined => {
    const m = parseManifest({ ...panelBase, panel: { ...panelMin, ...panel } });
    return m.ok ? m.manifest.panel?.glance : undefined;
  };
  assert.deepEqual([glance({ anchor: 'left' }), glance({ anchor: 'right' }), glance({ anchor: 'head' }), glance({}), glance({ anchor: 'left', glance: false })], [true, true, false, false, false]);
});

test('panel：部件和服务也可填写 panel，仍须有各自的入口；未填写 panel 的不含该字段', () => {
  const side = parseManifest({ ...base, panel: panelMin });
  assert.ok(side.ok);
  assert.deepEqual([side.manifest.page, side.manifest.panel?.page], ['page.js', 'panel.js']);
  const service = parseManifest({ ...base, ...bare, provides: { notes: {} }, main: 'main.js', panel: { ...panelMin, slots: { wrist: {} } } });
  assert.ok(service.ok);
  assert.deepEqual([service.manifest.panel?.slots, service.manifest.panel?.single], [['wrist'], []]);
  // 部件缺少自身入口时同样报错；panel 字段不合格时也报错
  assert.ok(!parseManifest({ ...base, page: undefined, panel: panelMin }).ok);
  assert.ok(!parseManifest({ ...base, panel: { ...panelMin, width: 10 } }).ok);
  const plain = parseManifest(base);
  assert.ok(plain.ok && !('panel' in plain.manifest));
});

test('panel：入口要是包内的相对路径；宽高要是 64–4096 的整数；纹理(宽 × 高 × scale²)不能超过 4194304 像素', () => {
  for (const page of [undefined, '', '../panel.js', '/panel.js', 'C:\\panel.js', 5]) {
    assert.deepEqual(panelErrors({ ...panelMin, page }), ['panel.page 应为组件包内的相对路径'], String(page));
  }
  const size = 'panel.width 和 panel.height 应为 64–4096 的整数';
  for (const [width, height] of [[63, 200], [480, 63], [4097, 200], [480, 4097], [480.5, 200], ['480', 200], [undefined, 200], [480, null], [0, 0], [-480, 200]]) {
    assert.deepEqual(panelErrors({ ...panelMin, width, height }), [size], `${String(width)}×${String(height)}`);
  }
  for (const [width, height] of [[64, 64], [4096, 1024], [1024, 4096], [2048, 2048]]) assert.deepEqual(panelErrors({ ...panelMin, width, height }), [], `${String(width)}×${String(height)}`);
  const texture = 'panel 的纹理(宽 × 高 × scale²)不能超过 4194304 像素';
  assert.deepEqual(panelErrors({ ...panelMin, width: 4096, height: 1025 }), [texture]);
  assert.deepEqual(panelErrors({ ...panelMin, width: 2048, height: 2048, scale: 1.5 }), [texture]);
  assert.deepEqual(panelErrors({ ...panelMin, width: 1024, height: 1024, scale: 2 }), []);
  assert.deepEqual(panelErrors({ ...panelMin, width: 1025, height: 1024, scale: 2 }), [texture]);
  // 键盘尺寸按 2 倍缩放时未超出上限
  assert.deepEqual(panelErrors({ ...panelMin, width: 1400, height: 490, scale: 2 }), []);
});

test('panel：scale 只能是 1、1.5、2；fps 要是 1–60 的整数；anchor、spawn 仅接受列表中的值；开关要是 true / false', () => {
  for (const scale of [1, 1.5, 2]) assert.deepEqual(panelErrors({ ...panelMin, scale }), []);
  for (const scale of [0.5, 1.25, 3, '2', null, true]) assert.deepEqual(panelErrors({ ...panelMin, scale }), ['panel.scale 只能是 1、1.5、2'], String(scale));
  for (const fps of [1, 30, 60]) assert.deepEqual(panelErrors({ ...panelMin, fps }), []);
  for (const fps of [0, 61, 29.97, '30', null]) assert.deepEqual(panelErrors({ ...panelMin, fps }), ['panel.fps 应为 1–60 的整数'], String(fps));
  for (const anchor of ['world', 'head', 'left', 'right']) assert.deepEqual(panelErrors({ ...panelMin, anchor }), []);
  for (const anchor of ['hand', 'World', '', 0, null]) assert.deepEqual(panelErrors({ ...panelMin, anchor }), ['panel.anchor 只能是 world / head / left / right'], String(anchor));
  for (const spawn of ['front', 'low', 'side']) assert.deepEqual(panelErrors({ ...panelMin, spawn }), []);
  for (const spawn of ['back', 'Front', 1, null]) assert.deepEqual(panelErrors({ ...panelMin, spawn }), ['panel.spawn 只能是 front / low / side'], String(spawn));
  for (const key of ['glance', 'keep', 'sound', 'focusable']) {
    assert.deepEqual(panelErrors({ ...panelMin, [key]: true }), []);
    assert.deepEqual(panelErrors({ ...panelMin, [key]: false }), []);
    for (const v of ['true', 1, null, 'yes']) assert.deepEqual(panelErrors({ ...panelMin, [key]: v }), [`panel.${key} 应为 true / false`], `${key} ${String(v)}`);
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
  // 未填写范围：默认宽度小于 0.1 或大于 2 时，范围扩展至该宽度
  assert.deepEqual(meters({ meters: 0.08 }), [0.08, 0.08, 2]);
  assert.deepEqual(meters({ meters: 2.5 }), [0.1, 2.5, 2.5]);
  assert.deepEqual(meters({ minMeters: 0.3 }), [0.3, 0.5, 2]);
  // 已填写的值不合格时一律报错，不自动替换为合格值
  for (const bad of [
    { meters: 0.04 }, { meters: 3.01 }, { meters: '0.5' }, { meters: null }, { minMeters: 0.01 }, { maxMeters: 4 },
    { meters: 0.3, minMeters: 0.4 }, { meters: 1.7, maxMeters: 1.6 }, { minMeters: 1, maxMeters: 0.2 }, { meters: 0.08, minMeters: 0.1 }, { meters: 2.5, maxMeters: 2 },
    { minMeters: 0.6 }, { maxMeters: 0.4 }, { meters: Number.NaN },
  ]) assert.deepEqual(meters(bad), [range], JSON.stringify(bad));
});

test('panel：slots 要是 { 插槽名: {} }(名字用小写字母、数字和 -)，值中仅接受 single: true 和 name(文字或按语言写)；几处不合格时每处报一条', () => {
  const slots = 'panel.slots 应为 { 插槽名: {} }(名称使用小写字母、数字和 -)，其中仅支持 "single": true(仅放一个部件)和 "name"(插槽名称)';
  for (const ok of [{}, { wrist: {} }, { 'side-page': {}, slot2: { single: true } }, { wrist: { name: '手腕' } }, { wrist: { single: true, name: { ja: '手首', en: 'Wrist' } } }]) {
    assert.deepEqual(panelErrors({ ...panelMin, slots: ok }), [], JSON.stringify(ok));
  }
  for (const bad of [
    'layout', [], ['layout'], null, { Layout: {} }, { 'side page': {} }, { '': {} },
    { layout: true }, { layout: null }, { layout: [] }, { layout: 'single' },
    { layout: { single: false } }, { layout: { single: 'yes' } }, { layout: { single: true, max: 2 } }, { layout: { max: 2 } },
    { layout: { name: '' } }, { layout: { name: 5 } }, { layout: { name: { fr: 'Clavier' } } }, { layout: { name: '布局', label: '布局' } },
  ]) assert.deepEqual(panelErrors({ ...panelMin, slots: bad }), [slots], JSON.stringify(bad));
  assert.deepEqual(panelErrors({ page: '../x.js', width: 10, height: 200, scale: 3, fps: 0, meters: 9, anchor: 'hand', spawn: 'up', keep: 'yes', slots: 'a' }), [
    'panel.page 应为组件包内的相对路径',
    'panel.width 和 panel.height 应为 64–4096 的整数',
    'panel.scale 只能是 1、1.5、2',
    'panel.fps 应为 1–60 的整数',
    'panel.minMeters ≤ panel.meters ≤ panel.maxMeters，都在 0.05–3 米',
    'panel.anchor 只能是 world / head / left / right',
    'panel.spawn 只能是 front / low / side',
    'panel.keep 应为 true / false',
    slots,
  ]);
});

test('panel：pieces 为手柄输入面板的各块，共 1–8 块，每块的范围位于页面内、跟随头显或一只手、位置各在 ±1 米以内、宽度为 0.05–3 米', () => {
  const pieces = 'panel.pieces 应为 1–8 块的数组，每块为 { rect: [左, 上, 宽, 高](位于页面内), anchor: head / left / right, at: [x, y, z](各在 ±1 米以内), meters: 0.05–3 }';
  const piece = { rect: [0, 0, 240, 200], anchor: 'left', at: [0.02, 0.08, -0.01], meters: 0.08 };
  const read = (list: unknown): unknown => {
    const r = parseManifest({ ...panelBase, panel: { ...panelMin, pieces: list } });
    return r.ok ? r.manifest.panel?.pieces : r.errors;
  };
  assert.deepEqual(read([piece, { ...piece, rect: [240, 0, 240, 200], anchor: 'head' }]), [piece, { ...piece, rect: [240, 0, 240, 200], anchor: 'head' }]);
  for (const bad of [
    [], {}, 'left', Array.from({ length: 9 }, () => piece), [null],
    [{ ...piece, rect: [0, 0, 481, 200] }], [{ ...piece, rect: [0, 1, 240, 200] }], [{ ...piece, rect: [0, 0, 0, 10] }], [{ ...piece, rect: [-1, 0, 10, 10] }],
    [{ ...piece, rect: [0, 0, 10.5, 10] }], [{ ...piece, rect: [0, 0, 10] }], [{ ...piece, anchor: 'world' }], [{ ...piece, at: [0, 0, 1.5] }],
    [{ ...piece, at: [0, 0] }], [{ ...piece, meters: 0.01 }], [{ ...piece, label: 'x' }],
  ]) assert.deepEqual(read(bad), [pieces], JSON.stringify(bad));
});

test('parsePanel：只校验 panel 字段；没写时没有面板也不报错', () => {
  const errors: string[] = [];
  assert.equal(parsePanel(undefined, errors), undefined);
  assert.deepEqual(errors, []);
  assert.deepEqual(parsePanel(panelMin, errors)?.page, 'panel.js');
  assert.equal(parsePanel({ ...panelMin, width: 1 }, errors), undefined);
  assert.deepEqual(errors, ['panel.width 和 panel.height 应为 64–4096 的整数']);
});

test('同类里只用一个的是皮肤和挂进单选插槽的部件，各有选用记录的键', () => {
  const panelOf = (slots: object): { panel?: NonNullable<ReturnType<typeof parsePanel>> } => {
    const panel = parsePanel({ ...panelMin, slots }, []);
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

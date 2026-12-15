// 本地的翻译服务(components/mt-local)：提示词、模型文件的下载地址、翻译的调度。模型用假的，不加载原生库。
import test from 'node:test';
import assert from 'node:assert/strict';
import { languageName } from '../components/_shared/language.ts';
import { Desk, NO_MODEL } from '../components/mt-local/src/desk.ts';
import type { Engine } from '../components/mt-local/src/engine.ts';
import { MODEL, SOURCES } from '../components/mt-local/src/models.ts';
import { promptFor } from '../components/mt-local/src/prompt.ts';

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(`等待超时：${what}`);
}

test('模型文件：每个下载源的地址均固定指定提交', () => {
  assert.match(MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.ok(SOURCES.length > 0);
  for (const source of SOURCES) assert.match(source, /^https:\/\/.+\/resolve\/[0-9a-f]{40}$/);
  assert.deepEqual(MODEL.urls, SOURCES.map(source => `${source}/${MODEL.name}`));
  assert.equal(MODEL.name, 'Hy-MT3-1.8B-IQ4_XS.gguf');
});

test('提示词：目标语言使用中文名，翻译组件的十种目标语言均可识别', () => {
  const names = ['ja', 'en', 'zh-Hans', 'zh-Hant', 'ko', 'yue', 'fr', 'de', 'es', 'ru'].map(tag => languageName(tag, 'zh-Hans'));
  assert.deepEqual(names, ['日语', '英语', '简体中文', '繁体中文', '韩语', '粤语', '法语', '德语', '西班牙语', '俄语']);
  assert.equal(promptFor('你好', 'ja'), '将以下文本翻译为日语，注意只需要输出翻译后的结果，不要额外解释：\n\n你好');
  assert.equal(promptFor('你好', 'not a tag'), null);
});

test('提示词：原文含用语表中的词时附加其译法，目标语言无对应译法时不附加；标签不区分大小写和地区', () => {
  assert.match(promptFor('我的头显快没电了', 'ja') ?? '', /^参考下面的翻译：\n头显 翻译成 ヘッドセット\n将以下文本翻译为日语/);
  assert.match(promptFor('头显和手柄都没电了', 'en') ?? '', /头显 翻译成 headset\n手柄 翻译成 controller\n/);
  assert.match(promptFor('我的头显快没电了', 'fr') ?? '', /^将以下文本翻译为法语/);
  assert.match(promptFor('我的头显快没电了', 'JA') ?? '', /头显 翻译成 ヘッドセット\n将以下文本翻译为日语/);
  assert.match(promptFor('我的头显快没电了', 'en-us') ?? '', /头显 翻译成 headset\n/);
});

// 假模型：回答是提示词最后一行加上前后的空白，交给它的提示词都记在 asked 里；hold 为真时等到中止才结束
function fakeModel() {
  const m = {
    loads: 0, closes: 0, busy: 0, most: 0, hold: false, asked: [] as string[],
    load: (): Promise<Engine> => {
      m.loads++;
      return Promise.resolve({
        async answer(prompt, signal) {
          m.asked.push(prompt);
          m.most = Math.max(m.most, ++m.busy);
          try {
            if (m.hold) await new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error)); });
            await new Promise(resolve => setImmediate(resolve));
            return ` <${prompt.split('\n').at(-1) ?? ''}>\n`;
          } finally {
            m.busy--;
          }
        },
        close: () => { m.closes++; return Promise.resolve(); },
      });
    },
  };
  return m;
}

const never = new AbortController().signal;

test('调度：逐句处理，仅加载一次；空闲超时后释放模型，下一句时重新加载', async () => {
  const model = fakeModel();
  const desk = new Desk({ load: model.load, idleMs: 30, ready: () => true, log: () => undefined, changed: () => undefined });
  assert.deepEqual(await Promise.all(['a', 'b', 'c'].map(p => desk.answer(p, never))), [' <a>\n', ' <b>\n', ' <c>\n']);
  assert.deepEqual([model.loads, model.most], [1, 1]);
  await until('释放模型', () => model.closes === 1);
  await desk.answer('d', never);
  assert.equal(model.loads, 2);
  await desk.close();
  assert.equal(model.closes, 2);
});

test('调度：某句超时后，后续语句正常处理；停用时中止进行中的语句，不再处理后续语句', async () => {
  const model = fakeModel();
  const desk = new Desk({ load: model.load, idleMs: 60_000, ready: () => true, log: () => undefined, changed: () => undefined });
  model.hold = true;
  const stop = new AbortController();
  const late = desk.answer('a', stop.signal);
  await until('开始做', () => model.busy === 1);
  stop.abort(new Error('late'));
  await assert.rejects(late, /late/);
  model.hold = false;
  assert.equal(await desk.answer('b', never), ' <b>\n');
  model.hold = true;
  const cut = desk.answer('c', never);
  await until('开始做', () => model.busy === 1);
  const closed = desk.close();
  await assert.rejects(cut, /closing/);
  await closed;
  assert.equal(model.closes, 1);
  await assert.rejects(desk.answer('d', never), /closing/);
});

test('调度：排队中的语句中止时立即失败，轮到时不再处理；模型文件未下载完整时不加载，也不视为加载出错', async () => {
  const model = fakeModel();
  let ready = true;
  const desk = new Desk({ load: model.load, idleMs: 60_000, ready: () => ready, log: () => undefined, changed: () => undefined });
  model.hold = true;
  const first = new AbortController();
  const a = desk.answer('a', first.signal);
  await until('开始做', () => model.busy === 1);
  const second = new AbortController();
  const b = desk.answer('b', second.signal);
  second.abort(new Error('gave up'));
  await assert.rejects(b, /gave up/);
  assert.equal(model.busy, 1);
  first.abort(new Error('late'));
  await assert.rejects(a, /late/);
  model.hold = false;
  assert.equal(await desk.answer('c', never), ' <c>\n');
  assert.equal(model.most, 1);

  // 释放模型及其后续操作在队列中作为同一项：排在其后的语句执行时文件已不存在
  const order: string[] = [];
  const gone = desk.vacate(() => { order.push(`closed ${model.closes}`); ready = false; return Promise.resolve(); });
  const after = desk.answer('d', never);
  await gone;
  await assert.rejects(after, { message: NO_MODEL });
  assert.deepEqual([order, model.loads, desk.error], [['closed 1'], 1, null]);
  await desk.close();
});

test('调度：加载失败时记录原因，再次加载成功后清除', async () => {
  const model = fakeModel();
  let broken = true;
  let changes = 0;
  const desk = new Desk({
    load: () => (broken ? Promise.reject(new Error('bad file')) : model.load()),
    idleMs: 60_000, ready: () => true, log: () => undefined, changed: () => { changes++; },
  });
  await assert.rejects(desk.answer('a', never), /bad file/);
  assert.deepEqual([desk.error?.message, changes], ['bad file', 1]);
  // 即将变更模型文件(删除)：清除上次加载失败的原因
  await desk.vacate(() => Promise.resolve());
  assert.deepEqual([desk.error, changes], [null, 2]);
  await assert.rejects(desk.answer('a', never), /bad file/);
  broken = false;
  await desk.answer('a', never);
  assert.deepEqual([desk.error, changes], [null, 4]);
  await desk.close();
});

// 截图翻译的译文页(components/screen-translate/src/canvas.ts)：在假的页面里照收到的内容画各块，画好后回执。
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Block, Sheet } from '../components/screen-translate/src/blocks.ts';
import canvas from '../components/screen-translate/src/canvas.ts';
import { DRAWN, SHEET, SHEET_READY } from '../components/screen-translate/src/channels.ts';
import { loadCanvas } from './component-context.ts';

// 假的页面元素：仅包含译文页用到的属性和方法。文字排成一行，一个字宽一个字号、高 1.25 个字号，到了右边就换行
class FakeBox {
  className = '';
  textContent = '';
  children: FakeBox[] = [];
  readonly style: Record<string, string> & { setProperty(name: string, value: string): void };
  readonly classList = { add: (name: string): void => { this.className += ` ${name}`; } };

  constructor() {
    const style: Record<string, string> = {};
    this.style = Object.assign(style, { setProperty: (name: string, value: string) => { style[name] = value; } }) as unknown as FakeBox['style'];
  }

  append(...nodes: FakeBox[]): void { this.children.push(...nodes); }
  replaceChildren(...nodes: FakeBox[]): void { this.children = nodes; }
  private px(name: string): number { return Number.parseFloat(this.style[name] ?? '0'); }
  get clientWidth(): number { return this.px('width'); }
  get clientHeight(): number { return this.px('height'); }
  get scrollWidth(): number { return Math.max(this.clientWidth, this.px('fontSize')); }
  get scrollHeight(): number {
    const size = this.px('fontSize');
    const rows = Math.ceil([...this.textContent].length / Math.max(1, Math.floor(this.clientWidth / size)));
    return Math.max(this.clientHeight, rows * size * 1.25);
  }
}

// 加载译文页：draw 发一版内容，返回画出来的各块
async function page(t: TestContext) {
  const root = new FakeBox();
  const sent: [string, unknown][] = [];
  const logs: string[] = [];
  let receive: (data: unknown) => void = () => assert.fail('未监听内容频道');
  const fakes: Record<string, unknown> = {
    document: { createElement: () => new FakeBox() },
    window: { innerWidth: 1280, innerHeight: 720, addEventListener: () => undefined, removeEventListener: () => undefined },
    requestAnimationFrame: (fn: () => void) => { fn(); },
  };
  const before = Object.keys(fakes).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(fakes)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  await loadCanvas(t, canvas, {
    bus: {
      on: (channel, fn) => {
        assert.equal(channel, SHEET);
        receive = fn;
        return () => undefined;
      },
      send: (channel, data) => { sent.push([channel, data]); },
    },
    log: text => { logs.push(text); },
    slot: { mount: render => render(root as unknown as HTMLElement) ?? assert.fail('没有清理函数') },
  });
  // 页面的全局对象在译文页卸载之后还原
  t.after(() => {
    for (const [name, had] of before) {
      if (had) Object.defineProperty(globalThis, name, had);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const draw = (data: unknown): FakeBox[] => {
    receive(data);
    return root.children[1]?.children ?? assert.fail('没有放各块的元素');
  };
  return { sent, logs, draw };
}

const BLOCK: Block = { x: 10, y: 20, width: 300, height: 40, line: 30, text: '你好', align: 'left', bg: '#102030', fg: '#ffeedd' };
const sheet = (blocks: Block[], more: Partial<Sheet> = {}): Sheet => ({ rev: 1, width: 1280, height: 720, backdrop: 1, blocks, ...more });

test('译文页：底色采用本次内容的不透明度，字色不变淡；对齐方式按各块的设定', async t => {
  const p = await page(t);
  const look = (boxes: FakeBox[]): unknown[] => boxes.map(b => [b.textContent, b.style['background'], b.style['color'], b.style['textAlign']]);
  const blocks: Block[] = [BLOCK, { ...BLOCK, y: 80, align: 'center', bg: '#ffffff', fg: '#000000' }, { ...BLOCK, y: 140, align: 'right' }];
  assert.deepEqual(look(p.draw(sheet(blocks))), [['你好', '#102030ff', '#ffeedd', 'left'], ['你好', '#ffffffff', '#000000', 'center'], ['你好', '#102030ff', '#ffeedd', 'right']]);
  assert.deepEqual(look(p.draw(sheet([BLOCK], { rev: 2, backdrop: 0.5 }))), [['你好', '#10203080', '#ffeedd', 'left']]);
  assert.deepEqual(look(p.draw(sheet([BLOCK], { rev: 3, backdrop: 0 }))), [['你好', '#10203000', '#ffeedd', 'left']]);
});

test('译文页：还没有译文的块是没有底色的虚线框；画好后回执这一版和页面的宽高；格式不对的内容不画', async t => {
  const p = await page(t);
  const [wait] = p.draw(sheet([{ ...BLOCK, text: null }], { rev: 7 }));
  assert.deepEqual([wait?.className, wait?.style['background'], wait?.style['left'], wait?.style['height']], ['st-block st-wait', undefined, '10px', '40px']);
  assert.deepEqual(p.sent, [[SHEET_READY, undefined], [DRAWN, { rev: 7, width: 1280, height: 720 }]]);
  const { backdrop: _, ...bad } = sheet([BLOCK]);
  assert.equal(p.draw(bad)[0], wait);
  assert.deepEqual([p.sent.length, p.logs], [2, ['the translation page got content it cannot read']]);
});

test('译文页：放不下的截在下边，末尾的省略号用带不透明度的底色', async t => {
  const p = await page(t);
  const [box] = p.draw(sheet([{ ...BLOCK, y: 660, height: 20, width: 100, text: '字'.repeat(200) }], { backdrop: 0.5 }));
  assert.deepEqual([box?.className, box?.style['--st-bg'], box?.style['height'], box?.style['fontSize']], ['st-block st-cut', '#10203080', '60px', '10px']);
});

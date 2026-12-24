// 键盘上的语言列表：已启用的语言组件在前，按语言面板顺序；外接输入引擎(远程服务 keyboard-engine)生效的提供方给的语言在后。
// 每种语言配上键盘布局：由清单 requires 里写的布局名、在用的布局组件生效着提供的名字匹配；没有布局的语言不列出。

import type { ImePack, KeyboardEngineInput } from '@konkon-lab/foxpanel-sdk';
import { externalId } from './external.ts';
import { layoutOf, onlyMode, type Lang, type LayoutMatch, type LayoutOffer } from './imepack.ts';

// 从应用信息读出的部分
export interface LangSources {
  installed: readonly Lang[];      // 已装且能用的语言，含未启用的
  active: readonly string[];       // 已启用的语言组件，按组件顺序
  layouts: readonly LayoutOffer[]; // 在用的布局组件和各自生效着提供的布局名
  requires: ReadonlyMap<string, readonly string[]>;   // 语言组件、外接输入引擎组件的 id → 清单里必需的服务名
}

export class LangList {
  private sources: LangSources = { installed: [], active: [], layouts: [], requires: new Map() };
  private provider: string | null = null;                 // 外接输入引擎生效的提供方
  private inputs: readonly KeyboardEngineInput[] = [];    // 它提供的语言
  private list: readonly ImePack[] = [];
  private readonly unlaid = new Set<string>();            // 没有键盘布局、已经记过日志的组件
  private readonly log: (text: string) => void;

  // log = 记一条错误
  constructor(log: (text: string) => void) {
    this.log = log;
  }

  // 键盘上的语言；列表重新生成之前为同一个数组
  get packs(): readonly ImePack[] {
    return this.list;
  }

  // 已装且能用的语言，含未启用、没有布局的
  get installed(): readonly Lang[] {
    return this.sources.installed;
  }

  // 应用信息有变
  arrange(sources: LangSources): void {
    this.sources = sources;
    this.list = this.build();
  }

  // 外接输入引擎的提供方或它提供的语言有变；返回语言列表是否随之变化
  offer(provider: string | null, inputs: readonly KeyboardEngineInput[]): boolean {
    this.provider = provider;
    this.inputs = inputs;
    const list = this.build();
    if (JSON.stringify(list) === JSON.stringify(this.list)) return false;
    this.list = list;
    return true;
  }

  private build(): ImePack[] {
    const { installed, active } = this.sources;
    const own = active.flatMap(id => installed.filter(p => p.id === id)).flatMap((p): ImePack[] => {
      const layout = this.layoutFor(p.id);
      return layout ? [{ ...p, layout: layout.id, layoutName: layout.name }] : [];
    });
    return [...own, ...this.external()];
  }

  // 外接输入引擎的语言：布局取自提供方组件的清单；没有语言时不匹配布局
  private external(): ImePack[] {
    const { provider, inputs } = this;
    const layout = provider !== null && inputs.length > 0 ? this.layoutFor(provider) : null;
    if (provider === null || !layout) return [];
    return inputs.map(({ id, name, short, lang }) => ({
      id: externalId(provider, id), engine: 'external', name, short, lang, layout: layout.id, layoutName: layout.name, modes: [onlyMode(name, lang)],
    }));
  }

  // 一个组件的语言用的键盘布局；没有时记一条错误，恢复之前不重复记录
  private layoutFor(component: string): LayoutMatch | null {
    const layout = layoutOf(this.sources.requires.get(component) ?? [], this.sources.layouts);
    if (layout) this.unlaid.delete(component);
    else if (!this.unlaid.has(component)) {
      this.unlaid.add(component);
      this.log(`${component} skipped: no keyboard layout in requires`);
    }
    return layout;
  }
}

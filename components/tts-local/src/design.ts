// 设计音色：按描述生成若干候选，候选予以保留(同时保存至磁盘，组件重新加载后仍可用)，直至其中一个保存为音色或重新生成。

import { errorText } from '../../_shared/util.ts';
import type { Takes, Voices } from './voices.ts';

export interface DesignDeps {
  voices: Voices;
  // 使用设计音色的模型按描述将 text 合成多次，每次成功生成音频时调用一次 each
  make(description: string, text: string, each: (samples: Float32Array) => void): Promise<void>;
  failed(what: string, e: unknown): void;   // 记一行出错的日志
  changed(): void;                          // 下面几个成员变了
}

export class Design {
  private readonly deps: DesignDeps;
  private takes: Takes | null;
  designing = false;
  error: Error | null = null;   // 最近一次设计失败的原因，重新设计时清除

  constructor(deps: DesignDeps) {
    this.deps = deps;
    this.takes = deps.voices.takes();
  }

  // 已生成但尚未保存的候选数量
  get count(): number {
    return this.takes?.samples.length ?? 0;
  }

  // 第 index 个候选的采样；没有时为 undefined
  sample(index: number): Float32Array | undefined {
    return this.takes?.samples[index];
  }

  // 按描述生成一批候选并丢弃已有候选；正在生成时忽略请求。每生成一个调用一次 changed
  async start(description: string, text: string): Promise<void> {
    if (this.designing) return;
    const { voices, make, failed, changed } = this.deps;
    const takes: Takes = { description, text, samples: [] };
    this.designing = true;
    this.error = null;
    this.takes = takes;
    changed();
    try {
      voices.dropTakes();
      await make(description, text, samples => {
        takes.samples.push(samples);
        changed();
      });
      if (!takes.samples.length) throw new Error('no sound was produced');
    } catch (e) {
      this.error = e instanceof Error ? e : new Error(errorText(e));
      failed('voice design failed', e);
    }
    // 保存到磁盘失败时候选仍保留在内存中，可正常试听和保存
    try {
      voices.keepTakes(takes);
    } catch (e) {
      failed('cannot keep the candidates', e);
    }
    this.designing = false;
    changed();
  }

  // 将第 index 个候选保存为音色并清除候选；返回新音色的 id。候选不存在或本批仍在生成时为 null
  keep(index: number, name: string): string | null {
    const { takes } = this;
    const samples = takes?.samples[index];
    if (!takes || !samples || this.designing) return null;
    const id = this.deps.voices.add({ name, description: takes.description, text: takes.text, samples });
    this.takes = null;
    this.deps.voices.dropTakes();
    return id;
  }
}

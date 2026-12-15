// 组件自己的元素(ctx.slot)：在元素里渲染内容，记下部件报的大小。

import type { ShallowRef } from 'vue';
import type { PartSize, SlotService } from '@konkon-lab/foxpanel-sdk';
import { partSize } from './parts.ts';

// el 是这个组件的元素；preferred = 这个部件报的大小记在哪(不占插槽的组件没有，报了也不记)
export function slotService(el: HTMLElement, preferred?: ShallowRef<PartSize | null>): SlotService {
  return {
    el,
    prefer(size) {
      if (preferred) preferred.value = partSize(size);
    },
    mount(render) {
      const cleanup = render(el);
      return () => {
        cleanup?.();
        el.replaceChildren();
      };
    },
  };
}

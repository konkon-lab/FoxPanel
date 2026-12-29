<!-- 按住说话的浮窗：放在空格键的元素里，浮在它正上方，不接收点击。由按住按键开始的一次语音输入期间显示：
     收音时是随音量变化的波形和「松开结束」，松开后等待结果时是三个圆点和「正在识别」，结果到齐后消失 -->
<script setup lang="ts">
import { computed } from 'vue';
import { useCtx, useWords } from './vue.ts';
import { VOICE_TEXT } from './voice-words.ts';
import Wave from './Wave.vue';

const ctx = useCtx();
const kb = ctx.kb.state;
const voice = ctx.kb.voice;
const t = useWords(VOICE_TEXT);

const shown = computed(() => kb.dictationRun?.hold === true);
const waiting = computed(() => kb.dictationRun?.waiting === true);
</script>

<template>
  <div v-if="shown" class="voice-float" :class="{ waiting }" role="status">
    <template v-if="waiting">
      <div class="dots" aria-hidden="true"><i /><i /><i /></div>
      <span class="tip">{{ t.recognizing }}</span>
    </template>
    <template v-else>
      <wave :level="voice.level" :flat="false" :label="t.listening" />
      <span class="tip">{{ t.release }}</span>
    </template>
  </div>
</template>

<style scoped>
.voice-float {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 12px);
  transform: translateX(-50%);
  z-index: 5;
  width: 360px;
  height: 112px;
  box-sizing: border-box;
  padding: 12px 20px 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--accent);
  border-radius: 16px;
  background: var(--surface);
  box-shadow: 0 8px 24px rgba(17, 24, 39, 0.18);
  pointer-events: none;
}
.voice-float .wave {
  width: 100%;
}
.tip {
  flex: 0 0 auto;
  font-size: 15px;
  font-weight: 600;
  color: var(--accent);
  white-space: nowrap;
}
.dots {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.dots i {
  width: 8px;
  height: 8px;
  border-radius: 4px;
  background: var(--accent);
}
.dots i:nth-child(2) {
  opacity: 0.6;
}
.dots i:nth-child(3) {
  opacity: 0.3;
}
</style>

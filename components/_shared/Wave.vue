<!-- 语音输入的波形：一排竖条，每隔一帧的时长把此刻的音量加在右端、其余左移；竖条数随宽度而定。
     flat 为真(没有声音、即将自动结束)时全部画成灰色的平线；level 为 null(取不到音量)时同样是平线 -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { barHeight, pushLevel, BAR_PITCH_PX, STEP_MS } from './wave.ts';

const props = defineProps<{ level: number | null; flat: boolean; label: string }>();

const box = ref<HTMLElement | null>(null);
const count = ref(0);            // 放得下的竖条数
const levels = ref<number[]>([]);   // 各竖条的音量，从左到右由旧到新
const heights = computed(() => levels.value.map(level => barHeight(props.flat ? 0 : level)));

const measure = (): void => {
  count.value = Math.floor((box.value?.clientWidth ?? 0) / BAR_PITCH_PX);
  levels.value = pushLevel(levels.value, null, count.value);
};
const resize = new ResizeObserver(measure);
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  measure();
  resize.observe(box.value!);
  timer = setInterval(() => { levels.value = pushLevel(levels.value, props.level ?? 0, count.value); }, STEP_MS);
});
onBeforeUnmount(() => {
  resize.disconnect();
  clearInterval(timer);
});
</script>

<template>
  <div ref="box" class="wave" :class="{ flat: props.flat }" role="img" :aria-label="props.label">
    <i v-for="(h, i) in heights" :key="i" :style="{ height: `${h}px` }" />
  </div>
</template>

<style scoped>
.wave {
  flex: 1;
  min-width: 0;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  overflow: hidden;
}
.wave i {
  flex: 0 0 auto;
  width: 4px;
  border-radius: 2px;
  background: var(--accent);
}
.wave.flat i {
  background: var(--switch-off);
}
</style>

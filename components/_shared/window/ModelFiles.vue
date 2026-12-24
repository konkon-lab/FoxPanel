<!-- 组件详情里的「模型文件」一节：一组模型文件一行，列出用途和大小；未下载完成的显示「下载」，下载中的显示进度条和「取消」，
     已下载完成或部分下载的显示「删除」(确认后删除)；同时仅下载一组。模型或运行库无法加载的原因(engineFault，空 = 没有)和下载失败的原因写在最上面 -->
<script setup lang="ts" generic="P extends string">
import { computed, ref, shallowRef } from 'vue';
import { NButton } from 'naive-ui';
import type { Fault } from '../fault.ts';
import { percentOf, type ModelsOp } from '../pack-state.ts';
import { gb, t, type PackRow } from './model-files.ts';
import AskDialog from './AskDialog.vue';
import DetailSection from './DetailSection.vue';
import Notice from './Notice.vue';

const props = defineProps<{ packs: readonly PackRow<P>[]; downloading: P | null; fault: Fault<'disk'> | null; engineFault: string }>();
const emit = defineEmits<{ op: [op: ModelsOp<P>] }>();

// 用途后的说明：下载进度与剩余大小，下载完成后为占用空间
function sizeText(p: PackRow<P>): string {
  if (p.pack === props.downloading) return t('mf.progress', { percent: percentOf(p), have: gb(p.have), total: gb(p.total) });
  return p.ready ? gb(p.total) : t('mf.rest', { size: gb(p.total - p.have) });
}
const faultText = computed(() => {
  const f = props.fault;
  return f?.kind === 'disk' ? t('mf.diskFull', { free: gb(f.free, 1), need: gb(f.need, 1) }) : t('mf.failed');
});

const asking = ref(false);
const target = shallowRef<PackRow<P> | null>(null);   // 待确认删除的模型组
function ask(p: PackRow<P>): void {
  target.value = p;
  asking.value = true;
}
</script>

<template>
  <detail-section :title="t('mf.title')" legend="MODELS">
    <notice v-if="engineFault" class="fault" tone="error">{{ engineFault }}</notice>
    <notice v-if="fault" class="fault" tone="error"><span :title="fault.kind === 'other' ? fault.text : undefined">{{ faultText }}</span></notice>
    <div v-for="(p, i) in packs" :key="p.pack" class="pack">
      <div>
        <h3>{{ p.title }}</h3>
        <p>{{ p.desc }} · {{ sizeText(p) }}</p>
      </div>
      <div class="acts">
        <n-button v-if="p.pack === downloading" @click="emit('op', { action: 'cancel' })">{{ t('mf.cancel') }}</n-button>
        <template v-else-if="p.ready">
          <span class="badge">{{ t('mf.ready') }}</span>
          <n-button v-if="p.removable" @click="ask(p)">{{ t('mf.remove') }}</n-button>
        </template>
        <template v-else>
          <n-button v-if="p.removable" @click="ask(p)">{{ t('mf.remove') }}</n-button>
          <n-button :type="i === 0 ? 'primary' : 'default'" :disabled="downloading !== null" @click="emit('op', { action: 'download', pack: p.pack })">{{ t('mf.download') }}</n-button>
        </template>
      </div>
      <div v-if="p.pack === downloading" class="bar" role="progressbar" :aria-label="p.title" :aria-valuenow="percentOf(p)" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: `${percentOf(p)}%` }" />
      </div>
    </div>
    <template #body>
      <ask-dialog
        v-model:show="asking" :title="t('mf.removeTitle', { name: target?.title ?? '' })" :body="t('mf.removeBody')" :ok="t('mf.remove')" danger
        @ok="target && emit('op', { action: 'remove', pack: target.pack })"
      />
    </template>
  </detail-section>
</template>

<style scoped>
.fault {
  margin-bottom: 12px;
}
.pack {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  column-gap: 16px;
  row-gap: 8px;
  min-height: 72px;
  padding: 10px 16px;
  border-top: 1px solid var(--line);
}
.pack:last-child {
  border-bottom: 1px solid var(--line);
}
h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
}
p {
  margin: 2px 0 0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}
.acts {
  display: flex;
  align-items: center;
  gap: 8px;
}
.badge {
  height: 24px;
  display: inline-flex;
  align-items: center;
  padding: 0 10px;
  border-radius: 12px;
  font-size: 12px;
  white-space: nowrap;
  background: rgba(31, 122, 71, 0.12);
  color: var(--success);
}
.bar {
  grid-column: 1 / -1;
  height: 4px;
  border-radius: 2px;
  background: var(--track);
  overflow: hidden;
}
.bar i {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
}
</style>

// 本组件的界面文案(组件详情里的「模型文件」一节)。
import { defineMessages } from '@konkon-lab/foxpanel-window';

export default defineMessages({
  'ml.model': '翻译模型',
  'ml.modelDesc': '翻译期间约占用 1.3 GB 内存，闲置 {n} 分钟后释放',
  'ml.engineFault': '模型加载失败：{text}',
}, {
  'zh-Hant': {
    'ml.model': '翻譯模型',
    'ml.modelDesc': '翻譯期間約佔用 1.3 GB 記憶體，閒置 {n} 分鐘後釋放',
    'ml.engineFault': '模型載入失敗：{text}',
  },
  ja: {
    'ml.model': '翻訳モデル',
    'ml.modelDesc': '翻訳中はメモリを約 1.3 GB 使用し、{n} 分間使用しないと解放します',
    'ml.engineFault': 'モデルを読み込めませんでした：{text}',
  },
  en: {
    'ml.model': 'Translation model',
    'ml.modelDesc': 'Uses about 1.3 GB of memory while translating, released after {n} idle minutes',
    'ml.engineFault': 'The model could not be loaded: {text}',
  },
  ko: {
    'ml.model': '번역 모델',
    'ml.modelDesc': '번역하는 동안 메모리를 약 1.3 GB 사용하며 {n}분간 사용하지 않으면 해제합니다',
    'ml.engineFault': '모델을 불러오지 못했습니다: {text}',
  },
});

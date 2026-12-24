// 本组件的界面文案(组件详情里的「模型文件」一节)。
import { defineMessages } from '@konkon-lab/foxpanel-window';

export default defineMessages({
  'al.instant': '即时',
  'al.instantDesc': '使用时约占用 300 MB 内存',
  'al.accurate': '高精度',
  'al.accurateDesc': '使用时约占用 600 MB 内存',
  'al.best': '最高精度',
  'al.bestDesc': '使用时约占用 1.3 GB 内存',
  'al.engineFault': '识别引擎出错：{text}',
}, {
  'zh-Hant': {
    'al.instant': '即時',
    'al.instantDesc': '使用時約佔用 300 MB 記憶體',
    'al.accurate': '高精度',
    'al.accurateDesc': '使用時約佔用 600 MB 記憶體',
    'al.best': '最高精度',
    'al.bestDesc': '使用時約佔用 1.3 GB 記憶體',
    'al.engineFault': '辨識引擎出錯：{text}',
  },
  ja: {
    'al.instant': '即時',
    'al.instantDesc': '使用中はメモリを約 300 MB 使用します',
    'al.accurate': '高精度',
    'al.accurateDesc': '使用中はメモリを約 600 MB 使用します',
    'al.best': '最高精度',
    'al.bestDesc': '使用中はメモリを約 1.3 GB 使用します',
    'al.engineFault': '認識エンジンでエラーが発生しました：{text}',
  },
  en: {
    'al.instant': 'Instant',
    'al.instantDesc': 'Uses about 300 MB of memory while in use',
    'al.accurate': 'Accurate',
    'al.accurateDesc': 'Uses about 600 MB of memory while in use',
    'al.best': 'Most accurate',
    'al.bestDesc': 'Uses about 1.3 GB of memory while in use',
    'al.engineFault': 'The recognition engine failed: {text}',
  },
  ko: {
    'al.instant': '즉시',
    'al.instantDesc': '사용하는 동안 메모리를 약 300 MB 사용합니다',
    'al.accurate': '고정밀',
    'al.accurateDesc': '사용하는 동안 메모리를 약 600 MB 사용합니다',
    'al.best': '최고 정밀',
    'al.bestDesc': '사용하는 동안 메모리를 약 1.3 GB 사용합니다',
    'al.engineFault': '인식 엔진에 오류가 발생했습니다: {text}',
  },
});

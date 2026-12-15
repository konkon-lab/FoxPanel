// 本组件的界面文案(组件详情里的「模型文件」一节)。
import { defineMessages } from '@konkon-lab/foxpanel-window';

export default defineMessages({
  'tl.speak': '合成模型',
  'tl.speakDesc': '朗读文字时使用',
  'tl.design': '音色设计模型',
  'tl.designDesc': '仅在设计新音色时使用',
  'tl.lowMemory': '显存不足：剩余 {free}，需要 {need}。请关闭占用显存的程序',
  'tl.lowMemorySmall': '显存不足：剩余 {free}，需要 {need}。请关闭占用显存的程序，或将合成模型改为「节省显存」',
  'tl.engineFault': '模型加载失败：{text}',
}, {
  'zh-Hant': {
    'tl.speak': '合成模型',
    'tl.speakDesc': '朗讀文字時使用',
    'tl.design': '音色設計模型',
    'tl.designDesc': '僅在設計新音色時使用',
    'tl.lowMemory': '顯示記憶體不足：剩餘 {free}，需要 {need}。請關閉佔用顯示記憶體的程式',
    'tl.lowMemorySmall': '顯示記憶體不足：剩餘 {free}，需要 {need}。請關閉佔用顯示記憶體的程式，或將合成模型改為「節省顯示記憶體」',
    'tl.engineFault': '模型載入失敗：{text}',
  },
  ja: {
    'tl.speak': '合成モデル',
    'tl.speakDesc': '文章の読み上げに使用します',
    'tl.design': '声の設計モデル',
    'tl.designDesc': '新しい声を設計するときだけ使用します',
    'tl.lowMemory': 'GPU メモリが不足しています。残り {free}、必要 {need}。GPU メモリを使用しているプログラムを終了してください',
    'tl.lowMemorySmall': 'GPU メモリが不足しています。残り {free}、必要 {need}。GPU メモリを使用しているプログラムを終了するか、合成モデルを「GPU メモリ節約」に変更してください',
    'tl.engineFault': 'モデルを読み込めませんでした：{text}',
  },
  en: {
    'tl.speak': 'Synthesis model',
    'tl.speakDesc': 'Used to read text aloud',
    'tl.design': 'Voice design model',
    'tl.designDesc': 'Used only to design new voices',
    'tl.lowMemory': 'Not enough GPU memory: {free} free, {need} needed. Close programs that use GPU memory',
    'tl.lowMemorySmall': 'Not enough GPU memory: {free} free, {need} needed. Close programs that use GPU memory, or set Synthesis model to “Less GPU memory”',
    'tl.engineFault': 'The model could not be loaded: {text}',
  },
  ko: {
    'tl.speak': '합성 모델',
    'tl.speakDesc': '글을 읽을 때 사용',
    'tl.design': '음색 설계 모델',
    'tl.designDesc': '새 음색을 설계할 때만 사용',
    'tl.lowMemory': '그래픽 메모리가 부족합니다. 남은 용량 {free}, 필요한 용량 {need}. 그래픽 메모리를 사용하는 프로그램을 종료하세요',
    'tl.lowMemorySmall': '그래픽 메모리가 부족합니다. 남은 용량 {free}, 필요한 용량 {need}. 그래픽 메모리를 사용하는 프로그램을 종료하거나 합성 모델을 「그래픽 메모리 절약」으로 바꾸세요',
    'tl.engineFault': '모델을 불러오지 못했습니다: {text}',
  },
});

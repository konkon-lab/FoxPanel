# 开放代码许可

| 名称 | 许可证 | 链接 |
|---|---|---|
| Electron | MIT | https://github.com/electron/electron |
| Cordis | MIT | https://github.com/cordiverse/cordis |
| Vue | MIT | https://github.com/vuejs/core |
| Naive UI | MIT | https://github.com/tusen-ai/naive-ui |
| Lucide | ISC | https://github.com/lucide-icons/lucide |
| koffi | MIT | https://github.com/Koromix/koffi |
| node-osc | Apache-2.0 | https://github.com/MylesBorins/node-osc |
| bonjour-service | MIT | https://github.com/onlxltd/bonjour-service |
| electron-updater | MIT | https://github.com/electron-userland/electron-builder |
| pngjs | MIT | https://github.com/pngjs/pngjs |
| Yarn 4.18.1 | BSD-2-Clause | https://github.com/yarnpkg/berry |
| OpenVR | BSD-3-Clause | https://github.com/ValveSoftware/openvr |
| librime 1.17.0 | BSD-3-Clause | https://github.com/rime/librime |
| librime-lua | BSD-3-Clause | https://github.com/hchunhui/librime-lua |
| librime-octagram | GPL-3.0 | https://github.com/lotem/librime-octagram |
| librime-predict | BSD-3-Clause | https://github.com/rime/librime-predict |
| Lua 5.4.8 | MIT | https://www.lua.org/ |
| glog 0.7.1 | BSD-3-Clause | https://github.com/google/glog |
| LevelDB 1.23 | BSD-3-Clause | https://github.com/google/leveldb |
| marisa-trie 0.3.1 | BSD-2-Clause 或 LGPL-2.1-or-later | https://github.com/s-yata/marisa-trie |
| darts-clone | BSD-3-Clause | https://github.com/s-yata/darts-clone |
| yaml-cpp 0.8.0 | MIT | https://github.com/jbeder/yaml-cpp |
| Boost | BSL-1.0 | https://www.boost.org/ |
| OpenCC 1.1.9 | Apache-2.0 | https://github.com/BYVoid/OpenCC |
| 四叶草拼音 1.1.4 | LGPL-3.0 | https://github.com/fkxxyz/rime-cloverpinyin |
| THUOCL | MIT | https://github.com/thunlp/THUOCL |
| rime-emoji | 随四叶草的发布包分发 | https://github.com/rime/rime-emoji |
| rime-symbols | 随四叶草的发布包分发 | https://github.com/fkxxyz/rime-symbols |
| rime-prelude | LGPL-3.0 | https://github.com/rime/rime-prelude |
| rime-jaroomaji | Apache-2.0 | https://github.com/lazyfoxchan/rime-jaroomaji |
| Mozc 词库 | BSD-3-Clause，另含 IPAdic 的条款 | https://github.com/google/mozc |
| JMdict / KANJIDIC2 | CC BY-SA 4.0 | https://www.edrdg.org/ |
| rime-easy-en | LGPL-3.0 | https://github.com/BlindingDark/rime-easy-en |
| libhangul | BSD-3-Clause | https://github.com/libhangul/libhangul |
| rime-double-pinyin | LGPL-3.0 | https://github.com/rime/rime-double-pinyin |
| sherpa-onnx 2.0.4 | Apache-2.0 | https://github.com/k2-fsa/sherpa-onnx |
| ONNX Runtime | MIT | https://github.com/microsoft/onnxruntime |
| kaldi-decoder | Apache-2.0 | https://github.com/k2-fsa/kaldi-decoder |
| kaldifst | Apache-2.0 | https://github.com/k2-fsa/kaldifst |
| OpenFst | Apache-2.0 | https://github.com/csukuangfj/openfst |
| kaldi-native-fbank | Apache-2.0 | https://github.com/csukuangfj/kaldi-native-fbank |
| kaldi_native_io | Apache-2.0 | https://github.com/csukuangfj/kaldi_native_io |
| kaldi-hmm-gmm | Apache-2.0 | https://github.com/csukuangfj/kaldi-hmm-gmm |
| simple-sentencepiece | Apache-2.0 | https://github.com/pkufool/simple-sentencepiece |
| JSON for Modern C++ | MIT | https://github.com/nlohmann/json |
| Zipformer 中文流式识别模型 | Apache-2.0 | https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30 |
| SenseVoiceSmall | FunASR Model Open Source License Agreement 1.1 | https://github.com/FunAudioLLM/SenseVoice |
| Fun-ASR-Nano | Apache-2.0 | https://github.com/FunAudioLLM/Fun-ASR |
| Qwen3-0.6B 分词器 | Apache-2.0 | https://huggingface.co/Qwen/Qwen3-0.6B |
| Silero VAD | MIT | https://github.com/snakers4/silero-vad |

输入法引擎 `rime.dll` 带着 GPL-3.0 的 librime-octagram，再分发整个安装包时还要满足 GPL-3.0 的条件。

本地的识别服务(`components/asr-local`)用 sherpa-onnx 和它带着的 ONNX Runtime 运行四个模型。sherpa-onnx 的原生库里静态带着
kaldi-decoder、kaldifst、OpenFst、kaldi-native-fbank、kaldi_native_io、kaldi-hmm-gmm、simple-sentencepiece 和 JSON for Modern C++。模型随安装包分发(`vendor/asr/`)，
来源写在 `vendor/asr/NOTICE.txt`，许可证全文在 `vendor/asr/licenses/`(静态链接的几个 Apache-2.0 的库沿用 sherpa-onnx 附带的许可证全文)。SenseVoiceSmall 由阿里巴巴集团的 FunASR 团队发布，
按它的模型开源协议分发：注明来源和作者、保留模型名称。

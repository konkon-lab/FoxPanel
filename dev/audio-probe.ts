// 开发用的探针：列出系统中播放和录音的各音频端点，每个端点输出一行 JSON(状态、设备接口名称、显示名称、设备描述、外形、音量、静音)。
// 只读，不发声、不修改设置。用法：node dev/audio-probe.ts

import { listEndpoints } from '../src/main/virtual-mic/endpoints.ts';

for (const flow of ['render', 'capture'] as const) {
  for (const endpoint of listEndpoints(flow)) console.log(JSON.stringify(endpoint));
}

// 单声道 16 位小端 PCM 和 WAV 文件：PCM 与浮点采样的换算，加上文件头，从这种文件里取出 PCM。

// PCM → 浮点采样(-1 到 1)；末尾不足一个采样的字节予以忽略
export function fromPcm(pcm: Uint8Array): Float32Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  return Float32Array.from({ length: pcm.byteLength >> 1 }, (_, i) => view.getInt16(i * 2, true) / 32768);
}

// 浮点采样 → PCM；超出 -1 到 1 的截断至边界
export function toPcm(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const pcm = new Uint8Array(samples.length * 2);
  const view = new DataView(pcm.buffer);
  samples.forEach((sample, i) => {
    const s = Math.max(-1, Math.min(1, sample));
    view.setInt16(i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
  });
  return pcm;
}

const HEADER = 44;   // 只有 fmt 和 data 两块时文件头的字节数

// pcm 前面加上文件头；sampleRate 是采样率(Hz)
export function wavFile(pcm: Uint8Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(HEADER + pcm.byteLength);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string): void => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, 'RIFF');
  v.setUint32(4, HEADER - 8 + pcm.byteLength, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);               // fmt 块的长度
  v.setUint16(20, 1, true);                // PCM
  v.setUint16(22, 1, true);                // 声道数
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);   // 每秒字节数
  v.setUint16(32, 2, true);                // 每个采样的字节数
  v.setUint16(34, 16, true);               // 位深
  tag(36, 'data');
  v.setUint32(40, pcm.byteLength, true);
  out.set(pcm, HEADER);
  return out;
}

// wavFile 生成的文件中的 PCM(与输入共享同一块内存)；不是 sampleRate 的单声道 16 位 WAV 时抛出异常
export function wavPcm(file: Uint8Array, sampleRate: number): Uint8Array {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const tag = (at: number): string => String.fromCharCode(...file.subarray(at, at + 4));
  if (file.length < HEADER || tag(0) !== 'RIFF' || tag(36) !== 'data' || v.getUint16(22, true) !== 1 || v.getUint32(24, true) !== sampleRate || v.getUint16(34, true) !== 16) {
    throw new Error(`not a ${sampleRate} Hz mono 16-bit WAV`);
  }
  return file.subarray(HEADER, HEADER + Math.min(v.getUint32(40, true), file.length - HEADER));
}

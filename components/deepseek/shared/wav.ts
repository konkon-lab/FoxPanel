// 单声道 16 位 PCM 包成 WAV 文件。

const HEADER = 44;   // WAV 文件头的字节数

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

// 百炼的接入域名 → 合成、识别、翻译的接口地址。

export interface BailianUrls {
  tts: string;
  asr: string;
  mt: string;
}

// 用户填写的域名 → 小写的主机名(不带协议、路径和首尾空白)
export function normalizeDomain(input: string): string {
  return input.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
}

// 规整后为空时抛出。默认域名是清单里这一项设置的默认值，此处不另设
export function bailianUrls(domain: string): BailianUrls {
  const d = normalizeDomain(domain);
  if (!d) throw new Error('bailian endpoint domain not set');
  return {
    tts: `https://${d}/api/v1/services/audio/tts/SpeechSynthesizer`,
    asr: `wss://${d}/api-ws/v1/inference`,
    mt: `https://${d}/compatible-mode/v1/chat/completions`,
  };
}

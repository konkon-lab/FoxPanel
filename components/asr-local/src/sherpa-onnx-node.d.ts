// sherpa-onnx-node 里用到的那部分的类型(包自己不带类型声明)。

declare module 'sherpa-onnx-node' {
  interface Waveform { samples: Float32Array; sampleRate: number }
  interface FeatureConfig { sampleRate: number; featureDim: number }
  interface Runtime { tokens: string; numThreads: number; provider: string; debug: number }

  interface OnlineRecognizerConfig {
    featConfig: FeatureConfig;
    modelConfig: Runtime & { transducer: { encoder: string; decoder: string; joiner: string } };
    decodingMethod: string;
    enableEndpoint: number;
    rule1MinTrailingSilence: number;
    rule2MinTrailingSilence: number;
    rule3MinUtteranceLength: number;
  }
  class OnlineStream {
    acceptWaveform(wave: Waveform): void;
  }
  class OnlineRecognizer {
    constructor(config: OnlineRecognizerConfig);
    createStream(): OnlineStream;
    isReady(stream: OnlineStream): boolean;
    decode(stream: OnlineStream): void;
    isEndpoint(stream: OnlineStream): boolean;
    getResult(stream: OnlineStream): { text: string };
  }

  interface OfflineRecognizerConfig {
    featConfig: FeatureConfig;
    modelConfig: Runtime & (
      | { senseVoice: { model: string; language: string; useInverseTextNormalization: number } }
      | { funasrNano: { encoderAdaptor: string; llm: string; embedding: string; tokenizer: string; itn: number } }
    );
  }
  class OfflineStream {
    acceptWaveform(wave: Waveform): void;
  }
  class OfflineRecognizer {
    constructor(config: OfflineRecognizerConfig);
    createStream(): OfflineStream;
    decode(stream: OfflineStream): void;
    getResult(stream: OfflineStream): { text: string };
  }

  interface VadConfig {
    sileroVad: { model: string; threshold: number; minSilenceDuration: number; minSpeechDuration: number; windowSize: number; maxSpeechDuration: number };
    sampleRate: number;
    numThreads: number;
    provider: string;
    debug: number;
  }
  class Vad {
    constructor(config: VadConfig, bufferSizeInSeconds: number);
    acceptWaveform(samples: Float32Array): void;
    isEmpty(): boolean;
    isDetected(): boolean;
    front(enableExternalBuffer: boolean): { start: number; samples: Float32Array };
    pop(): void;
    flush(): void;
    reset(): void;
  }

  const sherpa: { OnlineRecognizer: typeof OnlineRecognizer; OfflineRecognizer: typeof OfflineRecognizer; Vad: typeof Vad };
  export default sherpa;
}

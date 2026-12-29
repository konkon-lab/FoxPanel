// 识别服务的约定(平台的能力约定，任何功能均可使用)：远程服务 recognizer，由负责语音识别的组件实现。
// 实现的组件清单写 provides: { "recognizer": {} }，主进程代码里用 ctx.relay.serve 登记并发布状态(发布后视为可用；还没出过结果时 seq、session、failed、done 是 0，text 是空串，final 是 false，audio 一直写着要不要音频)。
// 使用方负责取得声音，将音频逐帧发送给全程序选用的识别服务；识别结果写在该识别服务发布的状态中：每产生一条结果发布一次。
// 预装的使用方是语音输入组件，麦克风、跟随静音键、说完自动发送由其负责。
// 状态中 audio 为假的识别服务自行获取音频：使用方不开启麦克风、不发送音频，其余不变。
// 音频为 16 kHz 单声道 16 位 PCM(小端)，一帧 100 毫秒。接收音频的识别同一时间仅有一次(见下)，多个使用方同时发送音频时后开始的将取消前一次。宿主仅转发，不检查内容。
// 仅接受主进程组件的调用(调用者的 where 是 process)：面板页面、媒体页面、画布页面发的，实现应予以忽略。
//
// 一次识别(编号 session)先后是三种情形：
//   收音频：begin 之后。这时又来一个 begin，这一次算取消。
//   等结果：end 之后。它的音频到此为止；它的结果照常以它自己的编号发布(整段识别的结果这时才出)，后面开始的各次不影响它。
//   作废：cancel 过。它的结果从此不发布。

// 远程服务 recognizer 的状态
export interface RecognizerState {
  audio: boolean;    // true = 要使用方采集麦克风、把音频送来；false = 声音由识别方自己取得，不要音频
  seq: number;       // 识别结果的序号：每出一条加 1，还没出过时为 0；一次登记里只增不减，换一次识别不归零
  session: number;   // 第 seq 条结果是哪一次识别的(begin 给的编号)；还没出过时为 0
  text: string;      // 那条结果的文字；不应发布空结果：说完的空结果使用方不用，未完成的空结果会清除使用方显示的未完成语句
  final: boolean;    // true = 说完的一句；false = 这一句到目前的内容，后面的结果会替换它
  failed: number;    // 识别方自己停下、或没法开始的最近那一次的编号(连不上服务、没填密钥)；没有时为 0
  done: number;      // end 之后结果已全部发布的最近那一次的编号；没有时为 0。取消的、失败的各次不写在这里
}

// 远程服务 recognizer 能调的方法。session 是这一次识别的编号(正整数，后一次比前一次大)
export interface RecognizerCalls {
  begin(session: number): void;                    // 开始一次识别
  audio(session: number, pcm: Uint8Array): void;   // 这一次的一帧音频；编号不是最近一次 begin 的编号时忽略。状态的 audio 为假时不调
  end(session: number): void;                      // 说完了，音频到此为止；停下之后才出结果的实现这时把结果出完，出完后状态的 done 写这一次的编号
  cancel(session: number): void;                   // 取消本次及之前的所有识别：其结果不再发布
}

declare module '../src/shared/public/services.ts' {
  interface RemoteMap {
    recognizer: { state: RecognizerState; calls: RecognizerCalls };
  }
}

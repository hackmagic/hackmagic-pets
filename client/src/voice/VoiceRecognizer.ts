/** Web Speech Recognition 的最小接口（跨浏览器） */
interface SpeechRecognitionLike {
  start(): void;
  stop(): void;
  abort(): void;
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onend: (() => void) | null;
}

/** 浏览器 SpeechRecognition 构造器类型 */
interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
}

/**
 * 语音识别：基于 Web Speech API。
 * 支持唤醒词 + 语音输入转文本，将结果交给解析系统。
 */
export class VoiceRecognizer {
  private recognition: SpeechRecognitionLike | null = null;
  private wakeWord = "小宠";
  private listening = false;
  private onResultCb: ((text: string) => void) | null = null;
  private onWakeCb: (() => void) | null = null;

  private getRecognition(): SpeechRecognitionLike | null {
    if (this.recognition) return this.recognition;
    const w = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) return null;
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = true;
    r.lang = "zh-CN";
    this.recognition = r;
    return r;
  }

  /** 是否支持语音识别 */
  get supported(): boolean {
    return !!this.getRecognition();
  }

  /** 开始持续监听 */
  start(onResult: (text: string) => void, onWake?: () => void): void {
    const r = this.getRecognition();
    if (!r) return;
    this.onResultCb = onResult;
    this.onWakeCb = onWake ?? null;
    this.listening = true;

    r.onresult = (evt) => {
      const e = evt as unknown as {
        results: ArrayLike<ArrayLike<{ transcript: string }>>;
      };
      const text = Array.from(e.results)
        .map((r) => Array.from(r)[0]?.transcript ?? "")
        .join("");
      const clean = text.trim();
      if (!clean) return;
      if (this.onWakeCb && clean.includes(this.wakeWord)) {
        this.onWakeCb();
        const after = clean.replace(this.wakeWord, "").trim();
        if (after) this.onResultCb?.(after);
        return;
      }
      this.onResultCb?.(clean);
    };
    r.onerror = () => this.restart();
    r.onend = () => {
      if (this.listening) this.restart();
    };
    r.start();
  }

  private restart(): void {
    const r = this.recognition;
    if (r && this.listening) {
      try {
        r.start();
      } catch {
        /* ignore */
      }
    }
  }

  /** 停止监听 */
  stop(): void {
    this.listening = false;
    this.recognition?.stop();
  }

  setLanguage(lang: string): void {
    if (this.recognition) this.recognition.lang = lang;
  }

  dispose(): void {
    this.stop();
    this.recognition = null;
  }
}

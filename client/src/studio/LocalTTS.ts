/**
 * 本地语音合成：基于 Web Speech API，在浏览器内真实生成语音。
 * 无需外部模型，输入文本 → 生成可播放的语音。
 */
export class LocalTTS {
  private synth: SpeechSynthesis | null = null;
  private voiceCache: SpeechSynthesisVoice[] = [];

  get supported(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window;
  }

  /** 列出可用中文/英文语音 */
  listVoices(): SpeechSynthesisVoice[] {
    if (!this.supported) return [];
    if (this.voiceCache.length) return this.voiceCache;
    this.synth = window.speechSynthesis;
    this.voiceCache = this.synth.getVoices();
    return this.voiceCache;
  }

  /** 生成并播放一段语音（返回 Promise，播放结束 resolve） */
  speak(
    text: string,
    opts: { pitch?: number; rate?: number; lang?: string } = {},
  ): Promise<void> {
    return new Promise((resolve) => {
      if (!this.supported) {
        resolve();
        return;
      }
      this.synth = window.speechSynthesis;
      this.synth.cancel();

      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = opts.lang ?? "zh-CN";
      utter.pitch = opts.pitch ?? 1.2;
      utter.rate = opts.rate ?? 1.0;
      const voices = this.listVoices();
      if (voices.length) {
        // 优先中文女声
        const target =
          voices.find((v) => v.lang === "zh-CN") ?? voices[0];
        utter.voice = target;
      }
      utter.onend = () => resolve();
      utter.onerror = () => resolve();
      this.synth.speak(utter);
    });
  }

  /** 预览一段语音时长（估算） */
  estimateDuration(text: string): number {
    return text.length * 250 + 400;
  }

  dispose(): void {
    if (this.synth) this.synth.cancel();
  }
}

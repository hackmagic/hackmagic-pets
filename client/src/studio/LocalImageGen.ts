/**
 * 本地 AI 生图（参数化生成）：用 Canvas 绘制宠物皮肤/表情/场景。
 * 在浏览器内真实生成图像 dataURL，无需外部模型。
 */
export interface GeneratedImage {
  kind: "skin" | "emotion" | "scene";
  dataUrl: string;
  colors: string[];
  prompt: string;
  size: { w: number; h: number };
}

export class LocalImageGen {
  /** 根据描述生成宠物皮肤图像 */
  generate(
    prompt: string,
    kind: "skin" | "emotion" | "scene" = "skin",
    colors: string[] = ["#ff8fb3", "#ff6b9d"],
  ): GeneratedImage {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d")!;

    this.drawBackground(ctx, prompt);
    if (kind === "scene") {
      this.drawScene(ctx, colors);
    } else {
      this.drawPet(ctx, colors, kind);
    }

    return {
      kind,
      dataUrl: canvas.toDataURL("image/png"),
      colors,
      prompt,
      size: { w: 512, h: 512 },
    };
  }

  private drawBackground(ctx: CanvasRenderingContext2D, prompt: string): void {
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    const dark = prompt.toLowerCase().includes("night") ||
      prompt.includes("星空") ||
      prompt.includes("夜晚");
    if (dark) {
      grad.addColorStop(0, "#1a1a3e");
      grad.addColorStop(1, "#10131a");
    } else {
      grad.addColorStop(0, "#ffe4ee");
      grad.addColorStop(1, "#e8f0ff");
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
  }

  private drawPet(
    ctx: CanvasRenderingContext2D,
    colors: string[],
    kind: "skin" | "emotion",
  ): void {
    const body = colors[0] ?? "#ff8fb3";
    const accent = colors[1] ?? colors[0] ?? "#ff6b9d";
    const cx = 256;

    // 阴影
    ctx.fillStyle = "rgba(0,0,0,0.12)";
    ctx.beginPath();
    ctx.ellipse(cx, 470, 130, 24, 0, 0, Math.PI * 2);
    ctx.fill();

    // 耳朵
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(cx - 90, 190);
    ctx.lineTo(cx - 60, 100);
    ctx.lineTo(cx - 15, 160);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx + 90, 190);
    ctx.lineTo(cx + 60, 100);
    ctx.lineTo(cx + 15, 160);
    ctx.closePath();
    ctx.fill();

    // 身体
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.ellipse(cx, 330, 110, 120, 0, 0, Math.PI * 2);
    ctx.fill();

    // 头
    ctx.beginPath();
    ctx.ellipse(cx, 190, 80, 75, 0, 0, Math.PI * 2);
    ctx.fill();

    // 眼睛（情绪影响）
    ctx.fillStyle = "#1a1a2e";
    if (kind === "emotion" || kind === "skin") {
      ctx.beginPath();
      ctx.arc(cx - 32, 185, 10, 0, Math.PI * 2);
      ctx.arc(cx + 32, 185, 10, 0, Math.PI * 2);
      ctx.fill();
    }

    // 嘴
    ctx.strokeStyle = "#1a1a2e";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(cx, 205, 20, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.stroke();

    // 脸颊红晕
    ctx.fillStyle = "rgba(255,120,150,0.4)";
    ctx.beginPath();
    ctx.arc(cx - 55, 200, 10, 0, Math.PI * 2);
    ctx.arc(cx + 55, 200, 10, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawScene(ctx: CanvasRenderingContext2D, colors: string[]): void {
    const main = colors[0] ?? "#ff8fb3";
    // 草地
    ctx.fillStyle = "#9be3a0";
    ctx.fillRect(0, 380, 512, 132);
    // 太阳/月亮
    ctx.fillStyle = main;
    ctx.beginPath();
    ctx.arc(80, 80, 40, 0, Math.PI * 2);
    ctx.fill();
    // 云
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.beginPath();
    ctx.arc(300, 90, 30, 0, Math.PI * 2);
    ctx.arc(340, 85, 24, 0, Math.PI * 2);
    ctx.arc(270, 95, 22, 0, Math.PI * 2);
    ctx.fill();
  }
}

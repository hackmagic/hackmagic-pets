import { InputHandler, PointerEventData } from "./InputTypes";

/**
 * 输入管理器：统一采集鼠标/点击/触摸/键盘事件，解析为手势后分发。
 * 支持：单击/双击/长按/拖拽/甩动/悬停 + 宠物热区命中。
 */
export class InputManager {
  private handlers = new Set<InputHandler>();
  private disposers: (() => void)[] = [];

  // 手势状态
  private down = false;
  private downTime = 0;
  private lastTap = 0;
  private lastX = 0;
  private lastY = 0;
  private dragDistance = 0;
  private moved = false;

  constructor(private target: HTMLElement) {}

  /** 注册处理器 */
  on(handler: InputHandler): void {
    this.handlers.add(handler);
  }

  private emit(e: Parameters<InputHandler>[0]): void {
    this.handlers.forEach((h) => h(e));
  }

  /** 开始监听 */
  attach(): void {
    const el = this.target;
    let pressTimer: number | null = null;

    const onDown = (e: PointerEvent) => {
      this.down = true;
      this.downTime = performance.now();
      this.dragDistance = 0;
      this.moved = false;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      el.setPointerCapture(e.pointerId);

      // 长按计时
      pressTimer = window.setTimeout(() => {
        if (this.down && !this.moved) {
          this.emit({ source: "mouse", x: this.lastX, y: this.lastY, dx: 0, dy: 0, speed: 0, gesture: "longPress" });
        }
      }, 600);
    };

    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      const speed = Math.abs(dx) + Math.abs(dy);
      this.lastX = e.clientX;
      this.lastY = e.clientY;

      if (!this.down) {
        this.emit({ source: "mouse", x: e.clientX, y: e.clientY, dx, dy, speed, gesture: "hover" });
        return;
      }

      this.dragDistance += speed;
      if (this.dragDistance > 12) {
        this.moved = true;
        if (pressTimer) {
          clearTimeout(pressTimer);
          pressTimer = null;
        }
        // 甩动判定：单帧速度超过阈值
        const gesture: PointerEventData["gesture"] = speed > 40 ? "flick" : "drag";
        this.emit({ source: "mouse", x: e.clientX, y: e.clientY, dx, dy, speed, gesture });
      }
    };

    const onUp = (e: PointerEvent) => {
      const now = performance.now();
      const held = now - this.downTime;
      this.down = false;
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
      }

      if (!this.moved && held < 400) {
        // 单击 / 双击判定
        const isDouble = now - this.lastTap < 300;
        this.lastTap = now;
        this.emit({
          source: "mouse",
          x: e.clientX,
          y: e.clientY,
          dx: 0,
          dy: 0,
          speed: 0,
          gesture: isDouble ? "doubleTap" : "tap",
        });
      }
      this.moved = false;
      this.dragDistance = 0;
    };

    /**
     * 键盘事件是否发生在可编辑控件里。
     *
     * 监听挂在 window 上，不加这道闸门的话，用户在聊天框/设置表单里打
     * d/s/m/q/i 会同时触发宠物命令（跳舞、静音…）—— 在宿主页面里这是严重事故。
     * 编辑中一律不消费，宠物快捷键只在「焦点不在输入框」时生效。
     */
    const isEditing = (node: EventTarget | null): boolean => {
      if (typeof HTMLElement === "undefined" || !(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      return node.isContentEditable;
    };

    /**
     * 按下的键集合。仅用于窗口失焦时补发 keyup——否则「按住 D 切走窗口」
     * 会让游戏里的宠物一直往右跑，回来还在动。
     */
    const pressedKeys = new Set<string>();

    const onKey = (e: KeyboardEvent) => {
      if (isEditing(e.target) || isEditing(document.activeElement)) return;
      // 带修饰键的组合交给宿主应用，避免抢 Cmd/Ctrl 快捷键
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      pressedKeys.add(e.key.toLowerCase());
      this.emit({
        source: "keyboard",
        key: e.key,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        meta: e.metaKey,
        repeated: e.repeat,
      });
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (isEditing(e.target) || isEditing(document.activeElement)) return;
      pressedKeys.delete(e.key.toLowerCase());
      this.emit({
        source: "keyboard",
        key: e.key,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
        meta: e.metaKey,
        repeated: false,
        released: true,
      });
    };

    const onBlur = () => {
      for (const key of pressedKeys) {
        this.emit({
          source: "keyboard",
          key,
          ctrl: false,
          alt: false,
          shift: false,
          meta: false,
          repeated: false,
          released: true,
        });
      }
      pressedKeys.clear();
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    this.disposers.push(() => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    });
  }

  /** 根据屏幕坐标判定宠物热区（由场景提供投影坐标后调用） */
  resolveZone(x: number, y: number): string | undefined {
    // 简化：中央区域为 body，上半为 head，两侧为 arm
    if (y < 0.3) return "head";
    if (x < 0.3) return "arm_l";
    if (x > 0.7) return "arm_r";
    return "body";
  }

  dispose(): void {
    this.disposers.forEach((d) => d());
    this.handlers.clear();
  }
}

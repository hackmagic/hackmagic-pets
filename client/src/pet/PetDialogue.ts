import i18n from "../i18n";

/** 互动类型（与 InputTypes.Gesture 的 tap/doubleTap 命名保持一致） */
export type DialogueTrigger =
  | "tap"
  | "doubleTap"
  | "drag"
  | "flick"
  | "care"
  | "levelUp"
  | "mischief"
  | "greeting"
  | "hungry"
  | "sleepy"
  | "excited";

/**
 * 宠物对话系统：根据互动类型/情绪生成多语言回应文本。
 * 文本走 i18next（随界面语言自动切换）。
 */
export class PetDialogue {
  /** 各互动类型的回应模板（i18n key） */
  private templates: Record<DialogueTrigger, string[]> = {
    tap: ["pet.dlg.click1", "pet.dlg.click2", "pet.dlg.click3"],
    doubleTap: ["pet.dlg.double1", "pet.dlg.double2"],
    drag: ["pet.dlg.drag1", "pet.dlg.drag2"],
    flick: ["pet.dlg.flick1"],
    care: ["pet.dlg.care1", "pet.dlg.care2"],
    levelUp: ["pet.dlg.level1"],
    mischief: ["pet.dlg.mischief1", "pet.dlg.mischief2"],
    greeting: ["pet.dlg.greeting1", "pet.dlg.greeting2"],
    hungry: ["pet.dlg.hungry1"],
    sleepy: ["pet.dlg.sleepy1"],
    excited: ["pet.dlg.excited1"],
  };

  /** 根据互动类型生成一条回应（随机模板） */
  respond(trigger: DialogueTrigger): string {
    const pool = this.templates[trigger] ?? this.templates.greeting;
    const idx = Math.floor(Math.random() * pool.length);
    const key = pool[idx];
    const text = i18n.t(key);
    // 若 key 未翻译（fallback 到 key 本身），给一个通用英文兜底
    if (text === key) {
      return this.fallback(trigger);
    }
    return text;
  }

  /** 未翻译时的英文兜底 */
  private fallback(trigger: DialogueTrigger): string {
    const map: Record<DialogueTrigger, string> = {
      tap: "Yes? I'm here!",
      doubleTap: "Wheee! Spin!",
      drag: "Haha, that tickles!",
      flick: "Icons!!",
      care: "You've been working hard, take a break~",
      levelUp: "I leveled up!",
      mischief: "Oops~",
      greeting: "Hello! Nice to see you!",
      hungry: "I'm a little hungry...",
      sleepy: "Zzz... so sleepy...",
      excited: "Yay! So fun!",
    };
    return map[trigger] ?? "Hello!";
  }
}

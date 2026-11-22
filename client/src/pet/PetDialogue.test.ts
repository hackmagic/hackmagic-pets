import { describe, expect, it } from "vitest";
import { PetDialogue, type DialogueTrigger } from "./PetDialogue";

/** 所有触发器（与 InputTypes.Gesture 对齐后的名称） */
const TRIGGERS: DialogueTrigger[] = [
  "tap",
  "doubleTap",
  "drag",
  "flick",
  "care",
  "levelUp",
  "mischief",
  "greeting",
  "hungry",
  "sleepy",
  "excited",
];

describe("PetDialogue", () => {
  const dialogue = new PetDialogue();

  it.each(TRIGGERS)("%s 触发器返回非空文本", (trigger) => {
    const text = dialogue.respond(trigger);
    expect(typeof text).toBe("string");
    expect(text.trim().length).toBeGreaterThan(0);
  });

  it("tap/doubleTap 使用已翻译文本（不再走 fallback）", () => {
    // 语言包中 pet.dlg.click1-3 / double1-2 均存在，因此不应返回英文兜底
    const tap = dialogue.respond("tap");
    const doubleTap = dialogue.respond("doubleTap");
    expect(tap).not.toBe("Yes? I'm here!");
    expect(doubleTap).not.toBe("Wheee! Spin!");
  });

  it("多次调用 tap 会在多个模板间随机", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) seen.add(dialogue.respond("tap"));
    expect(seen.size).toBeGreaterThan(1);
  });
});

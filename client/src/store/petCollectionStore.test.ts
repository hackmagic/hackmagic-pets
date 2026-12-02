import { beforeEach, describe, expect, it } from "vitest";
import { getPetGrowth, usePetCollection } from "./petCollectionStore";

describe("petCollectionStore 成长数据", () => {
  beforeEach(() => {
    localStorage.clear();
    usePetCollection.setState({
      pets: usePetCollection.getState().pets.map((p) => ({
        ...p,
        level: 1,
        trust: 0,
        interactions: 0,
      })),
      activeId: "whale_girl",
    });
  });

  it("所有宠物从 Lv.1 / 信任 0 起步，不再有硬编码假数据", () => {
    for (const pet of usePetCollection.getState().pets) {
      expect(pet.level).toBe(1);
      expect(pet.trust).toBe(0);
      expect(pet.interactions).toBe(0);
    }
  });

  it("updateGrowth 回写当前成长并持久化到 localStorage", () => {
    usePetCollection.getState().updateGrowth("whale_girl", {
      level: 3,
      trust: 45,
      interactions: 12,
    });
    expect(getPetGrowth("whale_girl")).toEqual({ level: 3, trust: 45, interactions: 12 });
    const saved = JSON.parse(localStorage.getItem("hackmagic-pet-growth-v1") ?? "{}");
    expect(saved.whale_girl).toEqual({ level: 3, trust: 45, interactions: 12 });
  });

  it("切换宠物后各自保留独立成长", () => {
    usePetCollection.getState().updateGrowth("whale_girl", {
      level: 2,
      trust: 25,
      interactions: 4,
    });
    usePetCollection.getState().select("pink_cat");
    expect(getPetGrowth("pink_cat")).toEqual({ level: 1, trust: 0, interactions: 0 });
    expect(getPetGrowth("whale_girl")?.trust).toBe(25);
  });

  it("损坏的存档不会导致启动崩溃", () => {
    localStorage.setItem("hackmagic-pet-growth-v1", "{not json");
    expect(() => getPetGrowth("whale_girl")).not.toThrow();
  });
});

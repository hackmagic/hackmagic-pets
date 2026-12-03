import { describe, expect, it } from "vitest";
import { GameHost, type PetPerformance } from "./GameHost";
import type {
  GameContext,
  GameController,
  GameEvent,
  GameSnapshot,
  GameStatus,
  PetIntent,
} from "./GameTypes";

/**
 * 构造一个可控的假玩法。
 *
 * 所有钩子都可被测试覆写，这样每个用例只关心自己那一条行为。
 */
function makeController(overrides: Partial<GameController> = {}) {
  const state = {
    score: 0,
    lives: 3,
    level: 1,
    timeLeft: 60,
    status: "playing" as GameStatus,
    lastEvent: undefined as GameEvent | undefined,
    targets: [] as GameSnapshot["targets"],
  };
  const intents: PetIntent[] = [];
  let ctx: GameContext | null = null;
  let disposed = false;

  const controller: GameController = {
    id: "test-game",
    title: "测试玩法",
    world: { width: 20, height: 12 },
    init(c: GameContext) {
      ctx = c;
    },
    update() {},
    applyInput(intent: PetIntent) {
      intents.push(intent);
    },
    snapshot(): GameSnapshot {
      return {
        score: state.score,
        lives: state.lives,
        level: state.level,
        timeLeft: state.timeLeft,
        targets: state.targets,
        lastEvent: state.lastEvent,
      };
    },
    get status() {
      return state.status;
    },
    dispose() {
      disposed = true;
    },
    ...overrides,
  };

  return {
    controller,
    state,
    intents,
    get ctx() {
      return ctx;
    },
    get disposed() {
      return disposed;
    },
  };
}

/** 构造宿主，收集表现请求 */
function makeHost() {
  const performances: PetPerformance[] = [];
  const logs: string[] = [];
  const scene = {} as never;
  const camera = {} as never;
  const host = new GameHost({
    scene,
    camera,
    perform: (p) => performances.push(p),
    log: (m) => logs.push(m),
  });
  return { host, performances, logs };
}

describe("GameHost", () => {
  it("start 后进入游戏状态并同步初始快照", () => {
    const { host } = makeHost();
    const c = makeController();
    host.start(() => c.controller);

    expect(host.active).toBe(true);
    expect(host.current.gameId).toBe("test-game");
    expect(host.current.status).toBe("playing");
    expect(host.current.lives).toBe(3);
    expect(host.current.timeLeft).toBe(60);
  });

  it("stop 后释放玩法并清空状态", () => {
    const { host } = makeHost();
    const c = makeController();
    host.start(() => c.controller);
    host.stop();

    expect(c.disposed).toBe(true);
    expect(host.active).toBe(false);
    expect(host.current.gameId).toBeNull();
  });

  it("重复 start 会先释放上一个玩法", () => {
    const { host } = makeHost();
    const first = makeController();
    const second = makeController();
    host.start(() => first.controller);
    host.start(() => second.controller);

    expect(first.disposed).toBe(true);
    expect(host.current.gameId).toBe("test-game");
  });

  it("update 同步玩法的分数与状态", () => {
    const { host } = makeHost();
    const c = makeController();
    c.state.score = 42;
    c.state.lives = 1;
    host.start(() => c.controller);
    host.update(0.016);

    expect(host.current.score).toBe(42);
    expect(host.current.lives).toBe(1);
  });

  it("拾取事件触发宠物 spin + excited 表现", () => {
    const { host, performances } = makeHost();
    const c = makeController();
    host.start(() => c.controller);

    c.ctx?.reportEvent("pickup");
    host.update(0.016);

    expect(performances).toHaveLength(1);
    expect(performances[0].action).toBe("spin");
    expect(performances[0].expression).toBe("excited");
  });

  it("受伤事件触发 alert + angry 表现", () => {
    const { host, performances } = makeHost();
    const c = makeController();
    host.start(() => c.controller);

    c.ctx?.reportEvent("hit");
    host.update(0.016);

    expect(performances[0].action).toBe("alert");
    expect(performances[0].expression).toBe("angry");
  });

  it("冷却期内同类型事件不重复表现", () => {
    const { host, performances } = makeHost();
    const c = makeController();
    host.start(() => c.controller);

    c.ctx?.reportEvent("pickup");
    host.update(0.016);
    c.ctx?.reportEvent("pickup");
    host.update(0.016);

    // 拾取冷却 400ms，第二次应被吃掉
    expect(performances).toHaveLength(1);
  });

  it("冷却期过后同类型事件可以再次表现", () => {
    const { host, performances } = makeHost();
    const c = makeController();
    host.start(() => c.controller);

    c.ctx?.reportEvent("pickup");
    host.update(0.016);
    // 推进 0.5s（> 400ms 冷却）
    host.update(0.5);
    c.ctx?.reportEvent("pickup");
    host.update(0.016);

    expect(performances).toHaveLength(2);
  });

  it("结束状态的事件不受冷却限制", () => {
    const { host, performances } = makeHost();
    const c = makeController();
    host.start(() => c.controller);

    c.ctx?.reportEvent("pickup");
    host.update(0.016);
    c.state.status = "won";
    c.ctx?.reportEvent("victory");
    host.update(0.016);

    // 胜利必须播出来，哪怕冷却没过
    expect(performances).toHaveLength(2);
    expect(performances[1].action).toBe("dance");
    expect(performances[1].expression).toBe("excited");
  });

  it("玩法 update 抛异常时中止本局并记录日志", () => {
    const { host, logs } = makeHost();
    const c = makeController({
      update() {
        throw new Error("boom");
      },
    });
    host.start(() => c.controller);
    host.update(0.016);

    expect(host.active).toBe(false);
    expect(c.disposed).toBe(true);
    expect(logs.some((l) => l.includes("boom"))).toBe(true);
  });

  it("玩法 init 抛异常时降级为不在游戏中", () => {
    const { host, logs } = makeHost();
    const c = makeController({
      init() {
        throw new Error("init failed");
      },
    });
    host.start(() => c.controller);

    expect(host.active).toBe(false);
    expect(logs.some((l) => l.includes("init failed"))).toBe(true);
  });

  it("玩法 snapshot 抛异常不拖垮宿主", () => {
    const { host, logs } = makeHost();
    const c = makeController({
      snapshot() {
        throw new Error("snapshot failed");
      },
    });
    host.start(() => c.controller);
    expect(() => host.update(0.016)).not.toThrow();
    expect(logs.some((l) => l.includes("snapshot failed"))).toBe(true);
  });

  it("玩家与 AI 的意图走同一条通路", () => {
    const { host } = makeHost();
    const c = makeController();
    host.start(() => c.controller);

    host.applyIntent({ type: "move", dx: 1, dy: 0 });
    host.applyIntent({ type: "interact", targetId: "coin-1" });

    // 玩法收到的顺序与施加顺序一致，且不区分来源
    expect(c.intents).toEqual([
      { type: "move", dx: 1, dy: 0 },
      { type: "interact", targetId: "coin-1" },
    ]);
  });

  it("不在游戏中施加意图是安全的空操作", () => {
    const { host } = makeHost();
    expect(() => host.applyIntent({ type: "idle" })).not.toThrow();
  });

  it("targetsWithDistance 计算到目标的距离", () => {
    const { host } = makeHost();
    const c = makeController();
    c.state.targets = [
      { id: "a", kind: "coin", x: 3, y: 4 },
      { id: "b", kind: "coin", x: 0, y: 0 },
    ];
    host.start(() => c.controller);

    const targets = host.targetsWithDistance(0, 0);
    expect(targets[0].distance).toBeCloseTo(5);
    expect(targets[1].distance).toBeCloseTo(0);
  });

  it("不在游戏中 targetsWithDistance 返回空数组", () => {
    const { host } = makeHost();
    expect(host.targetsWithDistance(0, 0)).toEqual([]);
  });

  it("玩法主动结束会被同步到宿主状态", () => {
    const { host } = makeHost();
    const c = makeController({
      finish(result: "won" | "lost") {
        c.state.status = result;
      },
    });
    host.start(() => c.controller);
    c.ctx?.finish("won");
    host.update(0.016);

    expect(host.current.status).toBe("won");
  });

  it("无时间限制的 Infinity 被换成 -1（保证可 JSON 序列化）", () => {
    const { host } = makeHost();
    const c = makeController();
    c.state.timeLeft = Infinity;
    host.start(() => c.controller);
    host.update(0.016);

    // Infinity 经 JSON.stringify 会变成 null，跨端同步会丢失「无限制」语义
    expect(host.current.timeLeft).toBe(-1);
    expect(JSON.stringify(host.current)).toContain('"timeLeft":-1');
  });

  it("有限的时间限制保持原值", () => {
    const { host } = makeHost();
    const c = makeController();
    c.state.timeLeft = 42;
    host.start(() => c.controller);
    host.update(0.016);

    expect(host.current.timeLeft).toBe(42);
  });
});

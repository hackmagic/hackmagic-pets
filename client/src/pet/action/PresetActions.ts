import { JointId } from "../PetModel";
import { ActionScript } from "./ActionTypes";

/**
 * 预设动作脚本库：通过关键帧描述宠物表演。
 */
export const presetActions: ActionScript[] = [
  {
    id: "greet",
    name: "打招呼",
    trigger: "command",
    duration: 1600,
    loops: 1,
    speed: 1,
    frames: [
      { poses: [{ joint: JointId.Head, rotation: [0, -0.3, 0] }] },
      {
        poses: [
          { joint: JointId.ArmL, rotation: [0, 0, -0.8], position: [0, 0.05, 0] },
          { joint: JointId.Head, rotation: [0, -0.2, 0.15] },
        ],
      },
      {
        poses: [
          { joint: JointId.ArmL, rotation: [0, 0, 0.6], position: [0, 0.1, 0] },
          { joint: JointId.Head, rotation: [0, 0.1, -0.15] },
        ],
      },
      {
        poses: [
          { joint: JointId.ArmL, rotation: [0, 0, -0.8], position: [0, 0.05, 0] },
          { joint: JointId.Head, rotation: [0, 0, 0] },
        ],
      },
      { poses: [{ joint: JointId.ArmL, rotation: [0, 0, 0], position: [0, 0, 0] }] },
    ],
  },
  {
    id: "dance",
    name: "跳舞",
    trigger: "command",
    duration: 2400,
    loops: 2,
    speed: 1,
    frames: [
      { poses: [{ joint: JointId.Head, rotation: [0, 0.4, 0.2] }] },
      {
        poses: [
          { joint: JointId.ArmL, rotation: [0, 0, -1.2] },
          { joint: JointId.ArmR, rotation: [0, 0, 1.2] },
          { joint: JointId.Tail, rotation: [0, 0.6, 0] },
        ],
      },
      {
        poses: [
          { joint: JointId.Head, rotation: [0, -0.4, -0.2] },
          { joint: JointId.ArmL, rotation: [0, 0, 1.2] },
          { joint: JointId.ArmR, rotation: [0, 0, -1.2] },
          { joint: JointId.Tail, rotation: [0, -0.6, 0] },
        ],
      },
      {
        poses: [
          { joint: JointId.Head, rotation: [0, 0.4, 0.2] },
          { joint: JointId.ArmL, rotation: [0, 0, -1.2] },
          { joint: JointId.ArmR, rotation: [0, 0, 1.2] },
          { joint: JointId.Tail, rotation: [0, 0.6, 0] },
        ],
      },
    ],
  },
  {
    id: "idle",
    name: "待机",
    trigger: "pet",
    duration: 1000,
    loops: -1,
    speed: 1,
    frames: [
      { poses: [{ joint: JointId.Head, rotation: [0, 0, 0] }] },
      { poses: [{ joint: JointId.Head, rotation: [0.05, 0.1, 0] }] },
      { poses: [{ joint: JointId.Head, rotation: [0, 0, 0] }] },
    ],
  },
  {
    id: "spin",
    name: "旋转",
    trigger: "command",
    duration: 1500,
    loops: 1,
    speed: 1.2,
    frames: [
      { poses: [] },
      { poses: [] },
    ],
  },
  {
    id: "jump",
    name: "跳跃",
    trigger: "command",
    duration: 800,
    loops: 1,
    speed: 1,
    frames: [
      { poses: [{ joint: JointId.Body, rotation: [0, 0, 0], position: [0, 0.2, 0] }] },
      { poses: [{ joint: JointId.Body, rotation: [0, 0, 0], position: [0, 0.5, 0] }] },
      { poses: [{ joint: JointId.Body, rotation: [0, 0, 0], position: [0, 0.1, 0] }] },
      { poses: [{ joint: JointId.Body, rotation: [0, 0, 0], position: [0, 0, 0] }] },
    ],
  },
  {
    // thinking：歪头、耳朵下垂，模拟「在想事情」。
    // 对应 AgentGate 的 animation_hint = "thinking"。
    // loops: -1 让姿态保持住 —— 审批等待期间用户可能过很久才看，
    // 单次播放会很快回到待机，看起来像没收到信号。
    id: "thinking",
    name: "思考",
    trigger: "custom",
    duration: 2000,
    loops: -1,
    speed: 1,
    frames: [
      {
        poses: [
          { joint: JointId.Head, rotation: [0.15, 0.2, 0.25] },
          { joint: JointId.EarL, rotation: [0, 0, -0.3] },
          { joint: JointId.EarR, rotation: [0, 0, -0.3] },
        ],
      },
      {
        poses: [
          { joint: JointId.Head, rotation: [0.18, -0.1, 0.3] },
          { joint: JointId.EarL, rotation: [0, 0, -0.35] },
          { joint: JointId.EarR, rotation: [0, 0, -0.25] },
        ],
      },
    ],
  },
  {
    // alert：耳朵竖起、身体前倾、快速左右张望。
    // 对应 animation_hint = "alert"，用于 require_approval 这类需要立刻注意的信号。
    id: "alert",
    name: "警觉",
    trigger: "custom",
    duration: 1200,
    loops: 2,
    speed: 1.4,
    frames: [
      {
        poses: [
          { joint: JointId.Head, rotation: [-0.1, 0, 0] },
          { joint: JointId.EarL, rotation: [0, 0, 0.45] },
          { joint: JointId.EarR, rotation: [0, 0, 0.45] },
          { joint: JointId.Body, rotation: [0, 0, 0], position: [0, 0.06, 0] },
        ],
      },
      {
        poses: [
          { joint: JointId.Head, rotation: [-0.05, 0.35, 0] },
          { joint: JointId.EarL, rotation: [0, 0, 0.5] },
          { joint: JointId.EarR, rotation: [0, 0, 0.4] },
        ],
      },
      {
        poses: [
          { joint: JointId.Head, rotation: [-0.05, -0.35, 0] },
          { joint: JointId.EarL, rotation: [0, 0, 0.4] },
          { joint: JointId.EarR, rotation: [0, 0, 0.5] },
        ],
      },
    ],
  },
];

/** 按 id 查找预设动作 */
export function getPresetAction(id: string): ActionScript | undefined {
  return presetActions.find((a) => a.id === id);
}

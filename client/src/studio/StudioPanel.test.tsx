import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { act } from "react";
import { StudioPanel } from "./StudioPanel";
import { useStudioStore } from "../store/studioStore";

/** 重置 studio store 到关闭状态 */
function resetStore() {
  useStudioStore.setState({
    open: false,
    generating: false,
    description: "",
    result: { skins: [], actions: [], audio: [], interact: { triggers: [], commands: [] } },
  });
}

describe("StudioPanel Hooks 顺序（P0 回归）", () => {
  it("关闭时不渲染任何内容", () => {
    resetStore();
    const { container } = render(<StudioPanel onPlayAction={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("从关闭切到打开不抛 Hooks 顺序错误（原 :26 早退在 useState 之前的 bug）", () => {
    resetStore();
    const { container } = render(<StudioPanel onPlayAction={() => {}} />);
    expect(container).toBeEmptyDOMElement();

    // 打开面板：若 Hook 在条件 return 之后调用，React 会抛
    // "Rendered more hooks than during the previous render"
    act(() => {
      useStudioStore.getState().setOpen(true);
    });
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });

  it("反复打开/关闭不会崩溃（Hook 调用顺序稳定）", () => {
    resetStore();
    const { container } = render(<StudioPanel onPlayAction={() => {}} />);
    for (let i = 0; i < 3; i++) {
      act(() => {
        useStudioStore.getState().setOpen(true);
      });
      expect(container).not.toBeEmptyDOMElement();
      act(() => {
        useStudioStore.getState().setOpen(false);
      });
      expect(container).toBeEmptyDOMElement();
    }
  });

  it("打开后渲染输入框与生成按钮", () => {
    resetStore();
    render(<StudioPanel onPlayAction={() => {}} />);
    act(() => {
      useStudioStore.getState().setOpen(true);
    });
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    expect(screen.getAllByRole("button").length).toBeGreaterThan(1);
  });
});

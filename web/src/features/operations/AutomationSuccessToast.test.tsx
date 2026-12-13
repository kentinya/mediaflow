import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutomationSuccessToast } from "./AutomationSuccessToast";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AutomationSuccessToast", () => {
  function renderToast() {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <>
        <button type="button">页面其他操作</button>
        <AutomationSuccessToast
          toast={{
            sequence: 1,
            message: "已保存",
          }}
          onClose={onClose}
        />
      </>,
    );
    return {
      toast: screen
        .getByRole("status")
        .closest(".mf-automation-success-toast")!,
      action: screen.getByRole("button", { name: "关闭提示" }),
      outside: screen.getByRole("button", { name: "页面其他操作" }),
      close: screen.getByRole("button", { name: "关闭提示" }),
      onClose,
    };
  }

  it("auto-closes an ordinary result after four seconds", () => {
    const { onClose } = renderToast();

    act(() => vi.advanceTimersByTime(3_999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps a closable error result for six seconds", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <AutomationSuccessToast
        toast={{ sequence: 1, message: "未受理", tone: "error" }}
        onClose={onClose}
      />,
    );
    const toast = screen
      .getByRole("status")
      .closest(".mf-automation-success-toast")!;
    expect(toast).not.toHaveClass("is-lifecycle");
    expect(
      toast.querySelector(".mf-automation-success-icon")?.textContent,
    ).toBe("!");
    expect(screen.getByRole("button", { name: "关闭提示" })).toBeVisible();
    act(() => vi.advanceTimersByTime(5_999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays paused when focus remains after the pointer leaves", () => {
    const { toast, action, outside, onClose } = renderToast();
    act(() => vi.advanceTimersByTime(1_000));
    fireEvent.mouseEnter(toast);
    act(() => action.focus());
    fireEvent.mouseLeave(toast);
    expect(action).toHaveFocus();

    act(() => vi.advanceTimersByTime(6_500));
    expect(onClose).not.toHaveBeenCalled();

    act(() => outside.focus());
    act(() => vi.advanceTimersByTime(2_999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays paused when hover remains after focus leaves", () => {
    const { toast, action, outside, onClose } = renderToast();
    act(() => vi.advanceTimersByTime(1_000));
    fireEvent.mouseEnter(toast);
    act(() => action.focus());
    act(() => outside.focus());
    expect(outside).toHaveFocus();

    act(() => vi.advanceTimersByTime(6_500));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.mouseLeave(toast);
    act(() => vi.advanceTimersByTime(2_999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("uses the compact lifecycle result without a close control", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <AutomationSuccessToast
        toast={{ sequence: 1, message: "已移除", variant: "lifecycle" }}
        onClose={onClose}
      />,
    );
    const toast = screen
      .getByRole("status")
      .closest(".mf-automation-success-toast")!;
    expect(toast).toHaveClass("is-lifecycle");
    expect(toast.closest(".mf-automation-success-feedback")).toHaveClass(
      "is-lifecycle",
    );
    expect(screen.queryByRole("button", { name: "关闭提示" })).toBeNull();
    act(() => vi.advanceTimersByTime(4_000));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("uses the compact lifecycle result without a close control", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <AutomationSuccessToast
        toast={{
          sequence: 1,
          message: "未运行：配置已更新。请从任务列表重新确认。",
          tone: "error",
          variant: "lifecycle",
        }}
        onClose={onClose}
      />,
    );
    const toast = screen
      .getByRole("status")
      .closest(".mf-automation-success-toast")!;
    expect(toast).toHaveClass("is-lifecycle", "is-error");
    expect(toast.closest(".mf-automation-success-feedback")).toHaveClass(
      "is-lifecycle",
    );
    expect(
      toast.querySelector(".mf-automation-success-icon")?.textContent,
    ).toBe("×");
    expect(screen.queryByRole("button", { name: "关闭提示" })).toBeNull();
    act(() => vi.advanceTimersByTime(3_999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("marks the results that wait for a closing card", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <AutomationSuccessToast
        toast={{
          sequence: 1,
          message: "当前整理任务已满，本次提交未受理。",
          tone: "error",
          afterCardExit: true,
        }}
        onClose={onClose}
      />,
    );
    const toast = screen
      .getByRole("status")
      .closest(".mf-automation-success-toast")!;
    expect(toast).toHaveClass("is-error", "is-card-exit-entry");
    expect(toast).not.toHaveClass("is-lifecycle", "is-save");
    // The marker only delays entry; the result keeps its own window.
    act(() => vi.advanceTimersByTime(5_999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("starts a result that waits for its entry only when it is shown", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <AutomationSuccessToast
        toast={{
          sequence: 1,
          message: "未保存：要编辑的任务已被移除。",
          tone: "error",
          variant: "lifecycle",
          startAtEntry: true,
        }}
        onClose={onClose}
      />,
    );
    const toast = screen
      .getByRole("status")
      .closest(".mf-automation-success-toast")!;
    // The card exit above it delays the entry: the window has not begun.
    act(() => vi.advanceTimersByTime(5_000));
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      toast.dispatchEvent(new Event("animationstart"));
    });
    act(() => vi.advanceTimersByTime(3_999));
    expect(onClose).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("can be closed manually", () => {
    const { close, onClose } = renderToast();

    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

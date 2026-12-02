import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutomationSuccessToast } from "./AutomationSuccessToast";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AutomationSuccessToast", () => {
  it("auto-closes after six seconds and keeps focus with the operator while paused", async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(
      <AutomationSuccessToast
        toast={{
          sequence: 1,
          message: "已保存",
          sourceDefinitionId: "nightly",
        }}
        onClose={onClose}
        onOpenTask={() => undefined}
        onEditCopy={() => undefined}
      />,
    );

    const close = screen.getByRole("button", { name: "关闭成功提示" });
    act(() => close.focus());
    expect(close).toHaveFocus();
    act(() => vi.advanceTimersByTime(6_500));
    expect(onClose).not.toHaveBeenCalled();

    act(() => close.blur());
    act(() => vi.advanceTimersByTime(6_000));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

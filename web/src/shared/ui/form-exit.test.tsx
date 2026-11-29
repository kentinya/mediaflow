import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FormDiscardConfirmation, useFormExitHandoff } from "./form-exit";

function HandoffHarness({
  dirty,
  onClose,
}: {
  readonly dirty: boolean;
  readonly onClose: () => void;
}) {
  const formRef = useRef<HTMLDivElement | null>(null);
  const [value, setValue] = useState("seed");
  const [discarded, setDiscarded] = useState(0);
  const handoff = useFormExitHandoff({
    isDirty: () => dirty,
    formRef,
    onDiscard: () => {
      setValue("seed");
      setDiscarded((current) => current + 1);
    },
    exit: (intent, kind) => {
      if (kind === "clean" || kind === "discarded") {
        intent();
      }
    },
  });
  return (
    <>
      <div
        ref={formRef}
        data-testid="draft-form"
        hidden={handoff.formHidden}
        inert={handoff.formInert ? true : undefined}
      >
        <label htmlFor="draft-value">名称</label>
        <input
          id="draft-value"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <button type="button" onClick={() => handoff.requestExit(onClose)}>
          取消
        </button>
        <output data-testid="discarded">{discarded}</output>
      </div>
      {handoff.confirmVisible && (
        <FormDiscardConfirmation
          active={handoff.confirmActive}
          exiting={handoff.confirmExiting}
          detail="将丢弃本次填写的名称；没有创建任何文件。"
          onContinue={handoff.continueEditing}
          onDiscard={handoff.discardAndExit}
        />
      )}
    </>
  );
}

describe("useFormExitHandoff", () => {
  beforeEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("hands a changed form to an independent confirmation after the card exits", async () => {
    const onClose = vi.fn();
    render(<HandoffHarness dirty onClose={onClose} />);
    const input = screen.getByLabelText("名称") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "changed" } });
    input.focus();
    input.setSelectionRange(1, 3);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(confirmation).toBeVisible();
    expect(screen.getByTestId("draft-form")).not.toBeVisible();
    expect(screen.getByTestId("draft-form")).toHaveAttribute("inert");
    // The original form and the confirmation never accept input together.
    expect(screen.getByRole("button", { name: "继续编辑" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.getByTestId("draft-form")).toBeVisible());
    await waitFor(() =>
      expect(screen.getByDisplayValue("changed")).toHaveFocus(),
    );
    expect(screen.getByDisplayValue("changed")).toHaveFocus();
    const restored = screen.getByDisplayValue("changed") as HTMLInputElement;
    expect(restored.selectionStart).toBe(1);
    expect(restored.selectionEnd).toBe(3);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("discards exactly once and runs the retained exit intent once", async () => {
    const onClose = vi.fn();
    render(<HandoffHarness dirty onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "changed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await screen.findByRole("alertdialog");
    const discard = screen.getByRole("button", { name: "放弃并关闭" });
    fireEvent.click(discard);
    fireEvent.click(discard);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("discarded")).toHaveTextContent("1");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("closes a form that is back at its baseline without a confirmation", () => {
    const onClose = vi.fn();
    render(<HandoffHarness dirty={false} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("switches immediately under reduced motion", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockReturnValue({ matches: true } as MediaQueryList),
    );
    const onClose = vi.fn();
    render(<HandoffHarness dirty onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByTestId("draft-form")).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });
});

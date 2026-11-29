import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect, useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FormDiscardConfirmation, useFormExitHandoff } from "./form-exit";
import { ModalCardShell, useModalLayer } from "./modal-card";

function HandoffHarness({
  dirty,
  onClose,
  navigation = false,
}: {
  readonly dirty: boolean;
  readonly onClose: () => void;
  readonly navigation?: boolean;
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
        {navigation && (
          <button
            type="button"
            onClick={() => handoff.requestExit(onClose, "navigate")}
          >
            请求后退
          </button>
        )}
        <output data-testid="discarded">{discarded}</output>
      </div>
      {handoff.confirmVisible && (
        <FormDiscardConfirmation
          active={handoff.confirmActive}
          exiting={handoff.confirmExiting}
          detail="将丢弃本次填写的名称；没有创建任何文件。"
          continueLabel={handoff.continueLabel}
          discardLabel={handoff.discardLabel}
          onContinue={handoff.continueEditing}
          onDiscard={handoff.discardAndExit}
        />
      )}
    </>
  );
}

/**
 * Mirrors the real host: the layer owns the background isolation and the
 * form's focus while `formActive`, and the confirmation owns them afterwards.
 */
function LayerHandoffHarness({
  dirty,
  onClose,
}: {
  readonly dirty: boolean;
  readonly onClose: () => void;
}) {
  const formRef = useRef<HTMLDivElement | null>(null);
  const [value, setValue] = useState("");
  const handoff = useFormExitHandoff({
    isDirty: () => dirty,
    formRef,
    onDiscard: () => setValue(""),
    exit: (intent) => intent(),
  });
  const layer = useModalLayer({
    onEscape: () => handoff.requestExit(onClose),
    escapeDisabled: () => !handoff.formActive,
    active: handoff.formActive,
    fallbackFocusId: "layer-background-entry",
  });
  useEffect(() => {
    formRef.current = layer.layerRef.current;
  });
  return (
    <div>
      <button type="button" id="layer-background-entry">
        跳到主要内容
      </button>
      <ModalCardShell
        layerRef={layer.layerRef}
        closing={handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={false}
        title="编辑名称"
        titleId="layer-form-title"
        description="草稿由本表单保留"
        closeLabel="关闭表单"
        closeDisabled={false}
        onRequestClose={() => handoff.requestExit(onClose)}
        footer={
          <button type="button" onClick={() => handoff.requestExit(onClose)}>
            取消
          </button>
        }
      >
        <label htmlFor="layer-name">名称</label>
        <input
          id="layer-name"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </ModalCardShell>
      {handoff.confirmVisible && (
        <FormDiscardConfirmation
          active={handoff.confirmActive}
          exiting={handoff.confirmExiting}
          detail="将丢弃本次填写的名称。"
          continueLabel={handoff.continueLabel}
          discardLabel={handoff.discardLabel}
          onContinue={handoff.continueEditing}
          onDiscard={handoff.discardAndExit}
        />
      )}
    </div>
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

  it("keeps focus inside and the background isolated across both card handoffs", async () => {
    const onClose = vi.fn();
    render(<LayerHandoffHarness dirty onClose={onClose} />);
    const background = screen.getByRole("button", {
      name: "跳到主要内容",
    });
    const input = screen.getByLabelText("名称") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "草稿" } });
    input.focus();

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    // The original card still owns the layer while its own exit plays.
    expect(background.closest("[inert]")).not.toBeNull();
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).not.toBe(background);

    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    const keepEditing = screen.getByRole("button", { name: "继续编辑" });
    expect(keepEditing).toHaveFocus();
    expect(background.closest("[inert]")).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(keepEditing);
    // The confirmation keeps the same ownership until it has fully left.
    expect(screen.getByRole("alertdialog")).toBeVisible();
    expect(background.closest("[inert]")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).not.toBe(background);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    expect(background.closest("[inert]")).not.toBeNull();
    await waitFor(() => expect(screen.getByDisplayValue("草稿")).toHaveFocus());
    expect(confirmation).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("names a held navigation as the leave it would release", async () => {
    const onClose = vi.fn();
    render(<HandoffHarness dirty onClose={onClose} navigation />);
    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "changed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "请求后退" }));
    await screen.findByRole("alertdialog");
    expect(screen.getByRole("button", { name: "放弃并离开" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await screen.findByRole("alertdialog");
    expect(screen.getByRole("button", { name: "放弃并关闭" })).toBeVisible();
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

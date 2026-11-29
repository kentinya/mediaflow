import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NamePromptDialog, TextEditorDialog } from "./FileCommandDialogs";

afterEach(cleanup);

describe("File command dialogs discard handoff", () => {
  it("keeps an edited rename draft through continue and discards it once", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSubmit = vi.fn();
    render(
      <NamePromptDialog
        kind="rename"
        initialValue="old.txt"
        busy={false}
        error={null}
        onSubmit={onSubmit}
        onClose={onClose}
      />,
    );
    const input = screen.getByLabelText("新名称");
    await user.clear(input);
    await user.type(input, "new.txt");
    await user.click(screen.getByRole("button", { name: "取消" }));

    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(screen.queryByRole("dialog", { name: "重命名" })).toBeNull();
    expect(confirmation.querySelector("p, .mf-modal-body")).toBeNull();

    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "重命名" })).toBeVisible(),
    );
    expect(screen.getByLabelText("新名称")).toHaveValue("new.txt");

    await user.click(screen.getByRole("button", { name: "取消" }));
    await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await user.click(screen.getByRole("button", { name: "放弃并关闭" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps unsaved text through continue and discards it once", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSave = vi.fn();
    render(
      <TextEditorDialog
        fileName="notes.txt"
        state={{
          loading: false,
          loadError: null,
          document: {
            libraryKind: "resource",
            libraryId: "library-1",
            path: "notes.txt",
            content: "original",
            evidence: {
              digest: "digest",
              modifiedAt: "2026-01-01T00:00:00+00:00",
              size: 8,
            },
          },
          saveError: null,
          stale: false,
          saved: false,
        }}
        saving={false}
        onClose={onClose}
        onSave={onSave}
        onReload={vi.fn()}
      />,
    );
    const editor = screen.getByLabelText("编辑 notes.txt");
    await user.clear(editor);
    await user.type(editor, "changed");
    await user.click(screen.getByRole("button", { name: "关闭" }));

    await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(
      screen.queryByRole("dialog", { name: "编辑文本 — notes.txt" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() =>
      expect(
        screen.getByRole("dialog", { name: "编辑文本 — notes.txt" }),
      ).toBeVisible(),
    );
    expect(screen.getByLabelText("编辑 notes.txt")).toHaveValue("changed");

    await user.click(screen.getByRole("button", { name: "关闭" }));
    await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await user.click(screen.getByRole("button", { name: "放弃并关闭" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

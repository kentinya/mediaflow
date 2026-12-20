import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ReactElement, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderApp, renderWithProviders } from "../../../tests/utils";
import type { SystemStorage } from "../../entities/library/system-status";
import { authStore } from "../../shared/api/auth-store";
import type { SaveResourceLibraryOptions } from "../../shared/api/api-client";
import type { LibrarySaveRecoveryView } from "./library-save-recovery";
import {
  AddResourceLibraryDrawer,
  resourceLibraryCandidateMatches,
  resourceLibrarySaveFailure,
  StorageFilesPage,
} from "./StorageFilesPage";

function openEntryMenu(name: string): HTMLElement {
  const row = screen.getByRole("row", {
    name: new RegExp(`文件条目 ${name}`),
  });
  fireEvent.contextMenu(row, { clientX: 40, clientY: 40 });
  return row;
}

const storages: readonly SystemStorage[] = [
  {
    id: "local-1",
    name: "Local media",
    type: "local",
    readOnly: true,
    enabled: true,
  },
];

/**
 * Files-owned route state (`?resourceLibraryId=`) is written to the real jsdom
 * URL by the page, so it survives between tests in this file. Every test must
 * therefore start from the same clean, URL-free entry state instead of
 * inheriting whichever library the previous test happened to select.
 */
beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  authStore.clearToken();
  vi.unstubAllGlobals();
});

/**
 * The AddResourceLibraryDrawer is a presentational form: it resolves no route,
 * query or router context of its own. Rendering it under the shared query
 * provider alone keeps its journey deterministic and independent of the route
 * tree, so the drawer assertions cannot be perturbed by unrelated shell/router
 * state.
 */
function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
    },
  });
}

function renderDrawer(element: ReactElement): void {
  render(
    <QueryClientProvider client={newQueryClient()}>
      {element}
    </QueryClientProvider>,
  );
}

/**
 * Seed the Files deep-link entry state the page reads at mount. The selected
 * ResourceLibrary is genuinely part of the product's route state, so a test
 * whose expectations depend on which card is promoted states that entry state
 * itself instead of inheriting it from an earlier test in this file.
 */
function setFilesRouteState(libraryId: string): void {
  window.history.replaceState(null, "", `/?resourceLibraryId=${libraryId}`);
}

describe("AddResourceLibraryDrawer", () => {
  it("prefills edit fields, keeps ID immutable and submits save-and-activate", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(candidate: SaveResourceLibraryOptions) => void>();
    renderDrawer(
      <AddResourceLibraryDrawer
        open
        editing
        initial={{
          resourceLibraryId: "source",
          name: "Source",
          enabled: true,
          storageId: "local-1",
          storagePath: "incoming",
        }}
        storages={storages}
        onClose={vi.fn()}
        onSave={onSave}
        saving={false}
        saveError={null}
      />,
    );
    expect(screen.getByRole("heading", { name: "编辑资源库" })).toBeVisible();
    expect(screen.getByLabelText("资源库 ID *")).toBeDisabled();
    expect(screen.getByLabelText("资源库 ID *")).toHaveValue("source");
    expect(screen.getByLabelText("名称 *")).toHaveValue("Source");
    await user.clear(screen.getByLabelText("名称 *"));
    await user.type(screen.getByLabelText("名称 *"), "Edited Source");
    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(screen.getByLabelText("资源库根路径 *")).toHaveValue("incoming");
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "保存并激活" }));
    expect(onSave).toHaveBeenCalledWith({
      resourceLibraryId: "source",
      name: "Edited Source",
      enabled: true,
      storageId: "local-1",
      storagePath: "incoming",
    });
  });

  it("hands an edited Add card to the independent confirmation", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderDrawer(
      <AddResourceLibraryDrawer
        open
        storages={storages}
        onClose={onClose}
        onSave={vi.fn()}
        saving={false}
        saveError={null}
      />,
    );
    const name = await screen.findByLabelText("名称 *");
    await user.type(name, "保留的库名");
    await user.click(screen.getByRole("button", { name: "取消" }));

    const confirmation = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    expect(screen.queryByRole("dialog", { name: "添加资源库" })).toBeNull();
    expect(confirmation.querySelector("p, .mf-modal-body")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(
      within(confirmation).getByRole("button", { name: "继续编辑" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "添加资源库" })).toBeVisible(),
    );
    expect(screen.getByLabelText("名称 *")).toHaveValue("保留的库名");

    // Changing the value back to the baseline makes the next close clean.
    await user.clear(screen.getByLabelText("名称 *"));
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps step validation ordered and submits the bounded candidate once", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(candidate: SaveResourceLibraryOptions) => void>();
    renderDrawer(
      <AddResourceLibraryDrawer
        open
        storages={storages}
        onClose={vi.fn()}
        onSave={onSave}
        saving={false}
        saveError={null}
      />,
    );

    await user.click(await screen.findByRole("button", { name: "下一步" }));
    expect(screen.getByRole("alert")).toHaveTextContent("请输入资源库名称");
    expect(screen.getByRole("heading", { name: "基本信息" })).toBeVisible();

    await user.type(await screen.findByLabelText("名称 *"), "New Library");
    await user.type(await screen.findByLabelText("资源库 ID *"), "new-library");
    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(screen.getByRole("heading", { name: "存储位置" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(screen.getByRole("heading", { name: "确认" })).toBeVisible();
    expect(screen.getByText("New Library")).toBeVisible();
    expect(screen.getByText("new-library")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      resourceLibraryId: "new-library",
      name: "New Library",
      enabled: true,
      storageId: "local-1",
      storagePath: "media/incoming",
    });
  });

  it("does not claim an old Active exists when the Active snapshot is unavailable", () => {
    const failure = resourceLibrarySaveFailure("configuration_unavailable", {
      reason: "digest_corrupt",
      durableState: "managed_active_unavailable",
      candidateState: "not_saved",
    });

    expect(failure.message).toContain("Active 配置不可用");
    expect(failure.message).toContain("候选资源库未保存");
    expect(failure.message).not.toContain("旧 Active 仍在使用");
    expect(failure.refreshAuthoritativeState).toBe(true);
  });

  it("describes the competing Active winner and refreshes authoritative state", () => {
    const failure = resourceLibrarySaveFailure("configuration_conflict", {
      durableState: "active_winner_preserved",
      candidateState: "not_published",
    });

    expect(failure.message).toContain("当前获胜的 Active 仍为权威");
    expect(failure.message).toContain("本次候选未保存");
    expect(failure.message).not.toContain("旧 Active 仍在使用");
    expect(failure.refreshAuthoritativeState).toBe(true);
    expect(failure.outcome).toBe("conflict");
  });

  it("does not describe an unreadable success body as a proven non-publication", () => {
    for (const code of ["transport_unavailable", "malformed_response"]) {
      const failure = resourceLibrarySaveFailure(code, undefined, 0);
      expect(failure.outcome).toBe("unknown");
      expect(failure.message).toContain("可能已经发布");
      expect(failure.message).not.toContain("未被本次操作替换");
      expect(failure.refreshAuthoritativeState).toBe(true);
    }
    expect(
      resourceLibrarySaveFailure("service_unavailable", undefined, 503).outcome,
    ).toBe("unknown");
  });

  it("compares only the policy a Save actually publishes", () => {
    const base: SaveResourceLibraryOptions = {
      resourceLibraryId: "lib-a",
      name: "Library A",
      enabled: true,
      storageId: "local-1",
      storagePath: "lib-a",
    };
    // An untouched hidden policy never turns a matching name-only edit into a
    // mismatch.
    expect(
      resourceLibraryCandidateMatches(base, {
        ...base,
        includeRules: ["*.mkv"],
        stability: { minimumAgeSeconds: 30 },
      }),
    ).toBe(true);
    // A submitted policy is compared by meaning, including stored objects.
    expect(
      resourceLibraryCandidateMatches(
        { ...base, includeRules: ["*.mkv"] },
        { ...base, includeRules: [{ kind: "glob", pattern: "*.mkv" }] },
      ),
    ).toBe(true);
    expect(
      resourceLibraryCandidateMatches(
        { ...base, includeRules: ["*.mkv"] },
        { ...base, includeRules: ["*.mp4"] },
      ),
    ).toBe(false);
    expect(
      resourceLibraryCandidateMatches(
        { ...base, stability: { minimumAgeSeconds: 30 } },
        { ...base, stability: { minimumAgeSeconds: 60 } },
      ),
    ).toBe(false);
    expect(
      resourceLibraryCandidateMatches(base, { ...base, name: "Library B" }),
    ).toBe(false);
  });

  it("refreshes unavailable Active state without losing the failed Save form", async () => {
    const user = userEvent.setup();
    let statusReads = 0;
    const jsonResponse = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    const activeStatus = {
      system: {
        configuration_valid: true,
        configuration_authority: "MANAGED",
        configuration_snapshot_id: "active-1",
      },
      storages: {
        total: 1,
        truncated: false,
        items: [
          {
            id: "local-1",
            name: "Local media",
            type: "local",
            read_only: true,
            enabled: true,
          },
        ],
      },
      resource_libraries: {
        total: 1,
        truncated: false,
        items: [
          {
            id: "source",
            name: "Source",
            storage_id: "local-1",
            root_path: "incoming",
            enabled: true,
          },
        ],
      },
    };
    const files = {
      configuration: {
        authority: "MANAGED",
        revisionId: "active-1",
      },
      resourceLibrary: {
        id: "source",
        name: "Source",
        enabled: true,
        rootPath: "incoming",
        storage: {
          id: "local-1",
          name: "Local media",
          type: "local",
          readOnly: true,
        },
      },
      path: "",
      breadcrumbs: [{ name: "Source", path: "", isRoot: true }],
      entries: [],
      limit: 50,
      nextCursor: null,
      hasNext: false,
      exhausted: true,
      sideEffects: "none",
      retrySafe: true,
    };
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/system/status") {
          statusReads += 1;
          return statusReads === 1
            ? jsonResponse(activeStatus)
            : jsonResponse(
                {
                  error: {
                    code: "configuration_unavailable",
                    message: "private Active diagnostic",
                  },
                },
                503,
              );
        }
        if (url.startsWith("/api/resource-libraries/source/files")) {
          return jsonResponse(files);
        }
        if (url === "/api/resource-libraries") {
          expect(init?.method).toBe("POST");
          return jsonResponse(
            {
              error: {
                code: "configuration_unavailable",
                message: "private Active diagnostic",
                details: {
                  reason: "active_missing",
                  durableState: "no_active_configuration",
                  candidateState: "not_saved",
                  sideEffects: "none",
                  retrySafe: true,
                  nextAction:
                    "activate a valid managed configuration, then retry Save",
                },
              },
            },
            503,
          );
        }
        throw new Error(`unexpected test request: ${url}`);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    // The drawer is an operator-invoked action state: it must not be open
    // until the explicit `+ 添加资源库` activation.
    await user.click(
      await screen.findByRole("button", { name: "+ 添加资源库" }),
    );
    await user.type(await screen.findByLabelText("名称 *"), "Retry Library");
    await user.type(
      await screen.findByLabelText("资源库 ID *"),
      "retry-library",
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(statusReads).toBeGreaterThanOrEqual(2));
    expect(screen.getByRole("heading", { name: "确认" })).toBeVisible();
    const saveAlert = screen.getByText(/当前没有可用的 Active 配置/);
    expect(saveAlert).toHaveTextContent("候选资源库未保存");
    expect(saveAlert).not.toHaveTextContent("旧 Active 仍在使用");
    expect(screen.getByText("Retry Library")).toBeVisible();
    expect(screen.getByText("retry-library")).toBeVisible();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("keeps entered values and the current step visible on a recoverable failure", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(candidate: SaveResourceLibraryOptions) => void>();
    renderDrawer(
      <AddResourceLibraryDrawer
        open
        storages={storages}
        onClose={vi.fn()}
        onSave={onSave}
        saving={false}
        saveError="保存失败：旧 Active 仍在使用，请修正问题后重试。"
      />,
    );

    await user.type(await screen.findByLabelText("名称 *"), "Retry Library");
    await user.type(
      await screen.findByLabelText("资源库 ID *"),
      "retry-library",
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "下一步" }));

    expect(screen.getByRole("alert")).toHaveTextContent("旧 Active 仍在使用");
    expect(screen.getByText("Retry Library")).toBeVisible();
    expect(screen.getByText("retry-library")).toBeVisible();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("disables the Save action while the page-local mutation is pending", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(candidate: SaveResourceLibraryOptions) => void>();
    function Harness() {
      const [saving, setSaving] = useState(false);
      return (
        <AddResourceLibraryDrawer
          open
          storages={storages}
          onClose={vi.fn()}
          onSave={(candidate) => {
            onSave(candidate);
            setSaving(true);
          }}
          saving={saving}
          saveError={null}
        />
      );
    }
    renderDrawer(<Harness />);

    await user.type(await screen.findByLabelText("名称 *"), "Pending Library");
    await user.type(
      await screen.findByLabelText("资源库 ID *"),
      "pending-library",
    );
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "保存中…" })).toBeDisabled();
  });

  it("keeps the pending Save read-only and restores editing only after the read differs", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(candidate: SaveResourceLibraryOptions) => void>();
    const pending: LibrarySaveRecoveryView = {
      mode: "unknown",
      message:
        "响应没有送达或无法解读，候选资源库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
    };
    function Harness() {
      const [recovery, setRecovery] = useState<LibrarySaveRecoveryView | null>(
        pending,
      );
      const [verifiedNotice, setVerifiedNotice] = useState<string | null>(null);
      return (
        <AddResourceLibraryDrawer
          open
          storages={storages}
          initial={{
            resourceLibraryId: "lib-b",
            name: "Submitted library",
            enabled: true,
            storageId: "local-1",
            storagePath: "media/incoming",
          }}
          onClose={vi.fn()}
          onSave={onSave}
          saving={false}
          saveError={null}
          recovery={recovery}
          verifying={false}
          verifyError={null}
          onVerify={() => {
            setRecovery(null);
            setVerifiedNotice(
              "已核对当前 Active：名称“Peer”。它与本次提交不同；你的输入已保留。如要继续，请明确保存：它会以刚核对到的 Active 版本为基准。",
            );
          }}
          verified={null}
          verifiedNotice={verifiedNotice}
        />
      );
    }
    renderDrawer(<Harness />);

    const name = screen.getByLabelText("名称 *");
    expect(name).toHaveValue("Submitted library");
    expect(name).toBeDisabled();
    expect(screen.getByLabelText("资源库 ID *")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /状态/ })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "下一步" }));
    expect(screen.getByLabelText("Storage *")).toBeDisabled();
    expect(screen.getByLabelText("资源库根路径 *")).toBeDisabled();
    expect(screen.getByLabelText("包含规则")).toBeDisabled();
    expect(screen.getByLabelText("排除规则")).toBeDisabled();
    expect(screen.getByLabelText("最小文件年龄（秒）")).toBeDisabled();
    expect(screen.getByLabelText("最后修改阈值（秒）")).toBeDisabled();
    expect(screen.getByLabelText("稳定大小持续时间（秒）")).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "核对当前配置" }));

    // The read proves a different Active, so the retained input becomes
    // editable again and has a real Save path.
    expect(screen.getByText(/它与本次提交不同/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "1 基本信息" }));
    const editableName = screen.getByLabelText("名称 *");
    expect(editableName).toBeEnabled();
    await user.clear(editableName);
    await user.type(editableName, "Corrected library");
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "下一步" }));
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith({
      resourceLibraryId: "lib-b",
      name: "Corrected library",
      enabled: true,
      storageId: "local-1",
      storagePath: "media/incoming",
    });
  });

  it("keeps the submitted fields read-only while verification is in progress", () => {
    renderDrawer(
      <AddResourceLibraryDrawer
        open
        storages={storages}
        initial={{
          resourceLibraryId: "lib-b",
          name: "Submitted library",
          enabled: true,
          storageId: "local-1",
          storagePath: "media/incoming",
        }}
        onClose={vi.fn()}
        onSave={vi.fn()}
        saving={false}
        saveError={null}
        recovery={{ mode: "unknown", message: "保存结果待核对。" }}
        verifying
        verifyError={null}
        onVerify={vi.fn()}
        verified={null}
        verifiedNotice={null}
      />,
    );
    expect(screen.getByLabelText("名称 *")).toBeDisabled();
    expect(screen.getByRole("button", { name: "核对中…" })).toBeDisabled();
  });

  it("keeps a verified Save read-only with only its close exit", () => {
    renderDrawer(
      <AddResourceLibraryDrawer
        open
        editing
        storages={storages}
        initial={{
          resourceLibraryId: "lib-a",
          name: "Submitted library",
          enabled: true,
          storageId: "local-1",
          storagePath: "media/incoming",
        }}
        onClose={vi.fn()}
        onSave={vi.fn()}
        saving={false}
        saveError={null}
        recovery={null}
        verifying={false}
        verifyError={null}
        onVerify={vi.fn()}
        verified="published"
        verifiedNotice="已核对：当前 Active 中的资源库已是本次提交的配置。当前配置无需再次保存；关闭卡片即可继续。"
      />,
    );
    expect(screen.getByLabelText("名称 *")).toBeDisabled();
    expect(screen.getByLabelText("资源库 ID *")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "保存并激活" })).toBeNull();
    expect(screen.queryByRole("button", { name: "取消" })).toBeNull();
    expect(screen.getByRole("button", { name: "关闭" })).toBeEnabled();
  });
});

describe("Files entry state and ResourceLibrary strip", () => {
  type StatusFixture = Record<string, unknown>;

  const jsonResponse = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  /** Enter a directory through its visible table row. */
  const enterDirectory = async (
    user: ReturnType<typeof userEvent.setup>,
    name: string,
  ) => {
    const row = await screen.findByRole("row", { name: `文件条目 ${name}` });
    await user.click(within(row).getByRole("button", { name }));
  };

  const storageItem = (id: string) => ({
    id,
    name: `Storage ${id}`,
    type: "local",
    read_only: false,
    enabled: true,
  });

  const libraryItem = (id: string, storageId: string) => ({
    id,
    name: `资源库${id.slice(-1).toUpperCase()}`,
    storage_id: storageId,
    root_path: `/${id}`,
    enabled: true,
  });

  const activeStatus = (
    libraries: readonly ReturnType<typeof libraryItem>[],
  ): StatusFixture => ({
    system: {
      configuration_valid: true,
      configuration_authority: "MANAGED",
      configuration_snapshot_id: "active-1",
    },
    storages: {
      total: 1,
      truncated: false,
      items: [storageItem("local-1")],
    },
    resource_libraries: {
      total: libraries.length,
      truncated: false,
      items: [...libraries],
    },
  });

  const filesPayload = (
    libraryId: string,
    directoryName: string | null = "Season",
  ) => ({
    configuration: { authority: "MANAGED", revisionId: "active-1" },
    resourceLibrary: {
      id: libraryId,
      name: `资源库${libraryId.slice(-1).toUpperCase()}`,
      enabled: true,
      rootPath: `/${libraryId}`,
      storage: {
        id: "local-1",
        name: "Storage local-1",
        type: "local",
        readOnly: false,
      },
    },
    path: "",
    breadcrumbs: [{ name: "root", path: "", isRoot: true }],
    entries: [
      ...(directoryName === null
        ? []
        : [
            {
              name: directoryName,
              path: directoryName,
              type: "directory",
              size: 0,
              modifiedAt: "2026-08-23T11:15:00Z",
              isDirectory: true,
              isSymlink: false,
              traversable: true,
              selectable: true,
              recognitionResult: null,
              businessStatus: null,
            },
          ]),
      {
        name: "notes.txt",
        path: "notes.txt",
        type: "file",
        size: 32,
        modifiedAt: "2026-08-23T11:15:00Z",
        isDirectory: false,
        isSymlink: false,
        traversable: false,
        selectable: true,
        recognitionResult: null,
        businessStatus: null,
      },
    ],
    limit: 50,
    nextCursor: null,
    hasNext: false,
    exhausted: true,
    sideEffects: "none",
    retrySafe: true,
  });

  /** Project one full discovery fixture onto the compact Files work row. */
  function workRow(item: Record<string, unknown>): Record<string, unknown> {
    const selection = (item["selection"] ?? {}) as Record<string, unknown>;
    const scopes = (selection["scopes"] ?? []) as Record<string, unknown>[];
    const progress = (item["progress"] ?? {}) as Record<string, unknown>;
    return {
      discoveryId: item["discoveryId"],
      resourceLibraryId: item["resourceLibraryId"],
      organizeTaskId: item["organizeTaskId"] ?? null,
      intentId: item["intentId"] ?? null,
      previewId: item["previewId"] ?? null,
      status: item["status"],
      phase: progress["phase"] ?? "queued",
      autoPrepare: item["autoPrepare"] === true,
      prepared: item["prepared"] === true,
      scopeCount:
        typeof selection["scopeCount"] === "number"
          ? selection["scopeCount"]
          : scopes.length,
      scopes,
      selection: {
        ...selection,
        scopes,
        existing: selection["existing"] ?? [],
        refused: selection["refused"] ?? [],
      },
      admissionRequestId: item["admissionRequestId"] ?? null,
      createdAt: item["createdAt"] ?? "",
      updatedAt: item["updatedAt"] ?? "",
      nextAction: item["nextAction"] ?? "",
      failure: item["failure"] ?? null,
      version: item["version"] ?? 1,
    };
  }

  function stripFetchMock(options: {
    status: StatusFixture;
    onRemovalPreview?: () => Response;
    onRemoval?: () => Response;
    onFiles?: () => Response;
    /** The folder/mixed discovery admission POST. */
    onDiscovery?: (body: Record<string, unknown>) => Response;
    /** The bounded Files organize-work readback used for reconciliation. */
    onDiscoveries?: (query: URLSearchParams) => Response | Promise<Response>;
    /** The discovery detail read for the recovered navigation target. */
    onDiscoveryDetail?: (discoveryId: string) => Response;
    /** The ResourceLibrary Save/edit POST or PUT. */
    onSave?:
      | ((body: Record<string, unknown>) => Response)
      | ((body: Record<string, unknown>) => Promise<Response>);
    /** The exact ResourceLibrary edit projection read. */
    onEdit?:
      | ((libraryId: string) => Response)
      | ((libraryId: string) => Promise<Response>);
  }) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/system/status") return jsonResponse(options.status);
      if (
        /\/resource-libraries\/[^/]+\/edit$/.test(url) &&
        init?.method === undefined
      ) {
        const libraryId = decodeURIComponent(url.split("/")[4] ?? "");
        if (options.onEdit) return await options.onEdit(libraryId);
        throw new Error(`unexpected edit read: ${url}`);
      }
      if (
        (url === "/api/resource-libraries" && init?.method === "POST") ||
        (/\/resource-libraries\/[^/]+$/.test(url) && init?.method === "PUT")
      ) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        if (options.onSave) return await options.onSave(body);
        throw new Error(`unexpected Save: ${url}`);
      }
      if (/\/files\/organize-work(\?|$)/.test(url)) {
        const query = new URLSearchParams(url.split("?")[1] ?? "");
        // The Files page's own readback (RO-2): the removed Task Center discovery
        // section no longer serves this read.  A fixture that still describes a
        // full discovery document is projected onto the compact work row so the
        // cases keep asserting recovery behaviour.
        if (!options.onDiscoveries) {
          return jsonResponse({
            journey: "files-organize-work",
            items: [],
            total: 0,
            nextBefore: null,
          });
        }
        const payload = await (await options.onDiscoveries(query)).json();
        return jsonResponse({
          ...payload,
          journey: "files-organize-work",
          items: ((payload["items"] ?? []) as Record<string, unknown>[]).map(
            (item) => workRow(item),
          ),
        });
      }
      if (url === "/api/operations/organize/discoveries") {
        // The removed center list: a bounded empty answer keeps an accidental
        // consumer from failing while proving nothing depends on it.
        return jsonResponse({
          journey: "discovery",
          items: [],
          total: 0,
          limit: 50,
        });
      }
      if (
        /\/operations\/organize\/discoveries\/[^/?]+$/.test(url) &&
        init?.method === undefined
      ) {
        const discoveryId = decodeURIComponent(url.split("/").pop() ?? "");
        if (options.onDiscoveryDetail) {
          return options.onDiscoveryDetail(discoveryId);
        }
      }
      if (/\/files\/discoveries$/.test(url) && init?.method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        if (options.onDiscovery) return options.onDiscovery(body);
        return jsonResponse(
          {
            discoveryId: "discovery-1",
            journey: "discovery",
            selection: {
              scopeCount: (body.paths as string[]).length,
              scopes: [],
            },
            status: "queued",
          },
          202,
        );
      }
      if (/\/resource-libraries\/[^/]+\/files(\?|$)/.test(url)) {
        if (options.onFiles) return options.onFiles();
        const libraryId = new URL(url, "http://x").pathname.split("/")[4];
        return jsonResponse(filesPayload(libraryId));
      }
      if (url.includes("/removal-preview")) {
        return options.onRemovalPreview
          ? options.onRemovalPreview()
          : jsonResponse({
              resourceLibrary: {
                id: "lib-a",
                name: "资源库A",
                storageId: "local-1",
                storagePath: "/lib-a",
                enabled: true,
              },
              storage: {
                id: "local-1",
                name: "Storage local-1",
                type: "local",
                enabled: true,
              },
              references: { total: 0, items: [], truncated: false },
              active: {
                revisionId: "active-1",
                version: 1,
                digest: "digest-1",
              },
              sideEffects: "none",
            });
      }
      if (
        /\/resource-libraries\/[^/]+$/.test(url) &&
        init?.method === "DELETE"
      ) {
        return options.onRemoval
          ? options.onRemoval()
          : jsonResponse({
              removed: { id: "lib-a" },
              active: {
                status: "active",
                revisionId: "active-2",
                revisionVersion: 2,
                digest: "digest-2",
              },
              sideEffects: "configuration_only",
            });
      }
      throw new Error(`unexpected test request: ${url}`);
    });
  }

  it("presents the five physical columns without recognition or organize-status feedback", async () => {
    // The Files page presents physical file facts and explicit actions only:
    // 识别结果 and 整理状态 are not page concepts, while the 整理 action and its
    // server-authoritative continuation remain available.
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () => {
        const payload = filesPayload("lib-a", null);
        return jsonResponse({
          ...payload,
          entries: [
            {
              name: "movie.mkv",
              path: "movie.mkv",
              type: "file",
              size: 1024,
              modifiedAt: "2026-08-23T11:15:00Z",
              isDirectory: false,
              isSymlink: false,
              traversable: false,
              selectable: true,
              organizeEligible: true,
              recognitionResult: "Movie (2026)",
              businessStatus: "pending",
            },
          ],
        });
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("movie.mkv")).toBeVisible();
    // The retired informational banner is absent rather than leaving an empty
    // band above the live table.
    expect(screen.queryByText(/当前显示的是资源库中的文件/)).toBeNull();
    // The first column is the select-all control; the remaining five are the
    // physical/action columns.
    expect(
      screen.getByRole("columnheader", { name: "选择全部" }),
    ).toBeVisible();
    for (const column of ["名称", "类型", "大小", "修改时间"]) {
      expect(
        screen.getByRole("columnheader", { name: new RegExp(column) }),
      ).toBeVisible();
    }
    expect(screen.getAllByRole("columnheader")).toHaveLength(5);
    // The removed business concepts appear neither as headers nor as row
    // cells, even though the projection still carries those bounded fields.
    expect(screen.queryByText("识别结果")).toBeNull();
    expect(screen.queryByText("整理状态")).toBeNull();
    expect(screen.queryByText("待整理")).toBeNull();
    expect(screen.queryByText("Movie (2026)")).toBeNull();
    openEntryMenu("movie.mkv");
    expect(screen.getByRole("menuitem", { name: "整理" })).toBeEnabled();
    // Browsing is the directory read only: there is no separate organize
    // history section and no side read for one.
    expect(screen.queryByRole("heading", { name: "整理记录" })).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).includes("/files/organize-work"),
      ),
    ).toHaveLength(0);
  });

  it("orders the current page, shares grid selection and keeps path-bound actions after presentation changes", async () => {
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () => {
        const payload = filesPayload("lib-a", null);
        return jsonResponse({
          ...payload,
          entries: [
            {
              name: "zeta.txt",
              path: "zeta.txt",
              type: "file",
              size: 100,
              modifiedAt: "2026-08-23T11:15:00Z",
              isDirectory: false,
              isSymlink: false,
              traversable: false,
              selectable: true,
            },
            {
              name: "alpha.mkv",
              path: "alpha.mkv",
              type: "file",
              size: 300,
              modifiedAt: "2026-08-23T11:15:00Z",
              isDirectory: false,
              isSymlink: false,
              traversable: false,
              selectable: true,
            },
            {
              name: "Bravo",
              path: "Bravo",
              type: "directory",
              size: 0,
              modifiedAt: "2026-08-23T11:15:00Z",
              isDirectory: true,
              isSymlink: false,
              traversable: true,
              selectable: true,
            },
          ],
        });
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findByText("alpha.mkv");
    const nameHeader = screen.getByRole("columnheader", { name: /名称/ });
    const nameSort = within(nameHeader).getByRole("button", { name: "名称" });

    await user.click(nameSort);
    expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByText(/排序：名称升序/)).toBeVisible();
    expect(screen.getAllByRole("row").slice(1)[0]).toHaveAccessibleName(
      "文件条目 alpha.mkv",
    );

    await user.click(nameSort);
    expect(nameHeader).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByText(/排序：名称降序/)).toBeVisible();
    expect(screen.getAllByRole("row").slice(1)[0]).toHaveAccessibleName(
      "文件条目 zeta.txt",
    );

    // Size keeps the directory after valid byte sizes, even descending.
    await user.click(
      within(screen.getByRole("columnheader", { name: /大小/ })).getByRole(
        "button",
        { name: "大小" },
      ),
    );
    expect(screen.getByRole("columnheader", { name: /大小/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    const sizeRows = screen.getAllByRole("row").slice(1);
    expect(sizeRows[0]).toHaveAccessibleName("文件条目 zeta.txt");
    expect(sizeRows[1]).toHaveAccessibleName("文件条目 alpha.mkv");
    expect(sizeRows[2]).toHaveAccessibleName("文件条目 Bravo");

    openEntryMenu("Bravo");
    const folderMenu = await screen.findByRole("menu", {
      name: "条目操作 Bravo",
    });
    expect(
      within(folderMenu).getByRole("menuitem", { name: "打开" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");

    // Keyboard resizing uses the same session state and does not sort or select.
    const resizeHandle = screen.getByRole("separator", {
      name: "调整名称列宽",
    });
    const widthBefore = Number(resizeHandle.getAttribute("aria-valuenow"));
    resizeHandle.focus();
    await user.keyboard("{ArrowRight}");
    expect(Number(resizeHandle.getAttribute("aria-valuenow"))).toBe(
      widthBefore + 16,
    );
    expect(screen.getByRole("columnheader", { name: /大小/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    expect(
      screen.getByRole("columnheader", { name: /名称/ }),
    ).not.toHaveAttribute("aria-sort");

    await user.click(screen.getByRole("checkbox", { name: "选择 alpha.mkv" }));
    expect(screen.getByRole("button", { name: "批量整理" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "网格视图" }));
    expect(screen.queryByRole("table")).toBeNull();
    const displayTrigger = screen.getByRole("button", { name: "显示设置" });
    await user.click(displayTrigger);
    expect(screen.queryByRole("menuitem", { name: "恢复默认列宽" })).toBeNull();
    expect(
      screen.getByRole("menuitem", { name: "恢复默认顺序" }),
    ).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(displayTrigger).toHaveFocus();
    const gridSelection = screen.getByRole("checkbox", {
      name: "选择 alpha.mkv",
    });
    expect(gridSelection).toBeChecked();
    expect(gridSelection.closest(".mf-grid-cell")).toHaveClass("is-selected");
    // The grid's select-all/clear entries operate on the same exact path set.
    const selectAll = screen.getByRole("checkbox", { name: "选择全部" });
    await user.click(selectAll);
    expect(selectAll).toBeChecked();
    await user.click(selectAll);
    expect(gridSelection).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "批量整理" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "列表视图" }));
    expect(screen.getByText("排序：大小升序")).toBeVisible();
    await user.click(displayTrigger);
    await user.click(screen.getByRole("menuitem", { name: "恢复默认列宽" }));
    expect(
      screen.getByRole("separator", { name: "调整名称列宽" }),
    ).toHaveAttribute("aria-valuenow", String(widthBefore));
    expect(screen.getByRole("columnheader", { name: /大小/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    expect(displayTrigger).toHaveFocus();
    await user.click(displayTrigger);
    await user.click(screen.getByRole("menuitem", { name: "恢复默认顺序" }));
    expect(
      screen.getByRole("columnheader", { name: /大小/ }),
    ).not.toHaveAttribute("aria-sort");
    expect(screen.getByText("排序：默认顺序")).toBeVisible();
    expect(
      screen.getByRole("separator", { name: "调整名称列宽" }),
    ).toHaveAttribute("aria-valuenow", String(widthBefore));
  });

  it("keeps current-page order and exact widths through a first directory read, retry and paging", async () => {
    const user = userEvent.setup();
    // The browse body unmounts while a new directory is first read; its order
    // and user widths must survive because they belong to the page session.
    let failBravo = false;
    const directory = (name: string) => ({
      name,
      path: name,
      type: "directory",
      size: 0,
      modifiedAt: "2026-08-23T11:15:00Z",
      isDirectory: true,
      isSymlink: false,
      traversable: true,
      selectable: true,
    });
    const file = (name: string, path: string, size: number) => ({
      name,
      path,
      type: "file",
      size,
      modifiedAt: "2026-08-23T11:15:00Z",
      isDirectory: false,
      isSymlink: false,
      traversable: false,
      selectable: true,
    });
    const page1 = {
      ...filesPayload("lib-a", null),
      entries: [
        file("alpha.mkv", "alpha.mkv", 100),
        directory("Bravo"),
        file("zeta.txt", "zeta.txt", 300),
      ],
      nextCursor: "page-2",
      hasNext: true,
      exhausted: false,
    };
    const page2 = {
      ...page1,
      entries: [file("page2.mkv", "page2.mkv", 50)],
      nextCursor: null,
      hasNext: false,
      exhausted: true,
    };
    const bravo = {
      ...page1,
      path: "Bravo",
      breadcrumbs: [
        { name: "root", path: "", isRoot: true },
        { name: "Bravo", path: "Bravo", isRoot: false },
      ],
      entries: [
        file("inner-a.mkv", "Bravo/inner-a.mkv", 10),
        file("inner-b.mkv", "Bravo/inner-b.mkv", 20),
      ],
      nextCursor: null,
      hasNext: false,
      exhausted: true,
    };
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
    });
    const original = (
      fetchMock as unknown as ReturnType<typeof vi.fn>
    ).getMockImplementation() as (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => Promise<Response>;
    (fetchMock as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (/\/resource-libraries\/[^/]+\/files(\?|$)/.test(url)) {
          const parsed = new URL(url, "http://x");
          const requestedPath = parsed.searchParams.get("path") ?? "";
          if (requestedPath === "Bravo") {
            if (failBravo) {
              failBravo = false;
              return jsonResponse(
                {
                  error: {
                    code: "storage_browser_not_found",
                    message: "Storage directory was not found",
                    details: {
                      category: "not_found",
                      durableState: "active_runtime_preserved",
                      sideEffects: "none",
                      retrySafe: true,
                      nextAction: "make the configured directory available",
                    },
                  },
                },
                404,
              );
            }
            return jsonResponse(bravo);
          }
          if (parsed.searchParams.get("cursor") === "page-2") {
            return jsonResponse(page2);
          }
          return jsonResponse(page1);
        }
        return original(input, init);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findByRole("row", { name: "文件条目 alpha.mkv" });
    const nameHeader = screen.getByRole("columnheader", { name: /名称/ });
    await user.click(within(nameHeader).getByRole("button", { name: "名称" }));
    expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    expect(
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual(["文件条目 alpha.mkv", "文件条目 Bravo", "文件条目 zeta.txt"]);

    const resize = screen.getByRole("separator", { name: "调整名称列宽" });
    const widthBefore = Number(resize.getAttribute("aria-valuenow"));
    resize.focus();
    await user.keyboard("{ArrowRight}");
    const sessionWidth = widthBefore + 16;
    expect(resize).toHaveAttribute("aria-valuenow", String(sessionWidth));
    // Explicit widths are realized by a table as wide as its five columns.
    expect(screen.getByRole("table")).toHaveStyle({
      width: String(34 + sessionWidth + 76 + 92 + 128) + "px",
    });

    await enterDirectory(user, "Bravo");
    await screen.findByRole("row", { name: "文件条目 inner-a.mkv" });
    await waitFor(() =>
      expect(
        screen.getByRole("columnheader", { name: /名称/ }),
      ).toHaveAttribute("aria-sort", "ascending"),
    );
    expect(
      screen.getByRole("separator", { name: "调整名称列宽" }),
    ).toHaveAttribute("aria-valuenow", String(sessionWidth));
    expect(screen.getAllByRole("row").slice(1)[0]).toHaveAccessibleName(
      "文件条目 inner-a.mkv",
    );

    // A failed read unmounts the body; its retry returns with the same order
    // and widths instead of silently restoring defaults.
    failBravo = true;
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(
      await screen.findByRole("heading", { name: "Directory not found" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("row", { name: "文件条目 inner-a.mkv" });
    await waitFor(() =>
      expect(
        screen.getByRole("columnheader", { name: /名称/ }),
      ).toHaveAttribute("aria-sort", "ascending"),
    );
    expect(
      screen.getByRole("separator", { name: "调整名称列宽" }),
    ).toHaveAttribute("aria-valuenow", String(sessionWidth));

    await user.click(screen.getByRole("button", { name: "返回资源库根目录" }));
    await screen.findByRole("row", { name: "文件条目 alpha.mkv" });
    await waitFor(() =>
      expect(
        screen.getByRole("columnheader", { name: /名称/ }),
      ).toHaveAttribute("aria-sort", "ascending"),
    );
    expect(
      screen.getByRole("separator", { name: "调整名称列宽" }),
    ).toHaveAttribute("aria-valuenow", String(sessionWidth));

    await user.click(screen.getByRole("button", { name: "加载更多" }));
    await screen.findByRole("row", { name: "文件条目 page2.mkv" });
    expect(screen.getByRole("columnheader", { name: /名称/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    expect(
      screen.getByRole("separator", { name: "调整名称列宽" }),
    ).toHaveAttribute("aria-valuenow", String(sessionWidth));
  });

  it("hands a slow directory read straight to the page without a temporary organize history", async () => {
    // The first directory read stays pending long enough for the existing
    // coordinated wait state.  Nothing describes or reads an organizing
    // history before or after that handoff: the page context and directory
    // area are the whole page.
    const inner = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () => jsonResponse(filesPayload("lib-a", "Season")),
    });
    const gate: { release: (() => void) | null } = { release: null };
    const pending = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    let held = false;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (
          !held &&
          /\/resource-libraries\/[^/]+\/files(\?|$)/.test(String(input))
        ) {
          held = true;
          await pending;
        }
        return inner(input, init);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await waitFor(() => expect(held).toBe(true));
    expect(screen.getByRole("heading", { name: "文件" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "整理记录" })).toBeNull();
    expect(screen.queryByText(/正在读取整理记录/)).toBeNull();

    gate.release?.();
    expect(await screen.findByText("notes.txt")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "整理记录" })).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).includes("/files/organize-work"),
      ),
    ).toHaveLength(0);
  });

  it("lets a focused folder button handle Enter without opening the row menu", async () => {
    const reads: string[] = [];
    const baseFetch = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (/\/resource-libraries\/[^/]+\/files(\?|$)/.test(url)) {
          reads.push(url);
        }
        return baseFetch(input, init);
      }),
    );
    const user = userEvent.setup();
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    const row = await screen.findByRole("row", { name: "文件条目 Season" });
    const folder = within(row).getByRole("button", { name: "Season" });
    folder.focus();
    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(
        reads.some(
          (url) =>
            new URL(url, "http://x").searchParams.get("path") === "Season",
        ),
      ).toBe(true),
    );
    expect(screen.queryByRole("menu", { name: "条目操作 Season" })).toBeNull();
  });

  it("keeps the Add ResourceLibrary drawer closed on normal entry and opens only on explicit activation", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "添加资源库" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "+ 添加资源库" }));
    expect(await screen.findByLabelText("名称 *")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByLabelText("名称 *")).toBeNull());
  });

  it("renders the full-width empty state with both add entries and no fabricated rows", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/system/status") {
        return jsonResponse(activeStatus([]));
      }
      throw new Error(`unexpected test request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(
      await screen.findByText(
        "尚未添加资源库。添加后即可在这里浏览和整理文件。",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "尚未添加资源库" }),
    ).toBeVisible();
    expect(screen.getAllByRole("button", { name: "+ 添加资源库" }).length).toBe(
      2,
    );
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByLabelText("目录")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/files?path="),
      expect.anything(),
    );

    await user.click(
      screen.getAllByRole("button", { name: "+ 添加资源库" })[1],
    );
    expect(await screen.findByLabelText("名称 *")).toBeVisible();
  });

  it("shows every enabled library as cards, promotes overflow selection and keeps one coherent selection", async () => {
    const user = userEvent.setup();
    const libraries = [
      libraryItem("lib-a", "local-1"),
      libraryItem("lib-b", "local-1"),
      libraryItem("lib-c", "local-1"),
      libraryItem("lib-d", "local-1"),
      libraryItem("lib-e", "local-1"),
    ];
    vi.stubGlobal("fetch", stripFetchMock({ status: activeStatus(libraries) }));
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    // The strip card and the tree root both carry the library name.
    expect(screen.getAllByText("资源库A").length).toBeGreaterThan(0);
    expect(screen.queryByRole("combobox", { name: "选择资源库" })).toBeNull();
    const more = screen.getByRole("button", { name: "更多资源库" });
    await user.click(more);
    const popover = await screen.findByRole("dialog", { name: "更多资源库" });
    expect(popover).toBeVisible();
    await user.click(within(popover).getByRole("button", { name: /资源库D/ }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "更多资源库" })).toBeNull(),
    );
    // The selected overflow library is promoted into the visible card row and
    // its rows resolve from the same selected library.  The tree root carries
    // the same name, so scope to the strip card select button.
    const promotedCard = screen
      .getAllByRole("button", { name: "资源库D" })
      .filter((button) => button.closest(".mf-library-card-select") !== null);
    expect(promotedCard).toHaveLength(1);
    expect(await screen.findAllByText("notes.txt")).not.toHaveLength(0);
  });

  it("keeps every overflow library reachable in the 更多 list", async () => {
    const user = userEvent.setup();
    // Thirteen enabled libraries: two visible cards plus eleven overflow
    // entries — every one of them must remain reachable without pagination.
    // The promoted card is the selected library, so this journey enters Files
    // with an overflow library selected, exactly as a Files deep link does.
    setFilesRouteState("lib-d");
    const libraries = [
      "a",
      "b",
      "c",
      "d",
      "e",
      "f",
      "g",
      "h",
      "i",
      "j",
      "k",
      "l",
      "m",
    ].map((suffix) => libraryItem(`lib-${suffix}`, "local-1"));
    vi.stubGlobal("fetch", stripFetchMock({ status: activeStatus(libraries) }));
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    const more = screen.getByRole("button", { name: "更多资源库" });
    await user.click(more);
    const popover = await screen.findByRole("dialog", { name: "更多资源库" });
    expect(within(popover).queryByRole("searchbox")).toBeNull();
    expect(within(popover).queryByRole("heading")).toBeNull();
    for (const name of ["资源库C", "资源库H", "资源库M"]) {
      expect(
        within(popover).getByRole("button", { name: new RegExp(name) }),
      ).toBeVisible();
    }
    // The thirteenth library (beyond the old hard-coded 12-item cap) is
    // reachable and selectable.
    await user.click(within(popover).getByRole("button", { name: /资源库M/ }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "更多资源库" })).toBeNull(),
    );
    const promotedCard = screen
      .getAllByRole("button", { name: "资源库M" })
      .filter((button) => button.closest(".mf-library-card-select") !== null);
    expect(promotedCard).toHaveLength(1);
  });

  it("removes an unreferenced ResourceLibrary through the explicit confirmation and selects a fallback", async () => {
    const user = userEvent.setup();
    const libraries = [
      libraryItem("lib-a", "local-1"),
      libraryItem("lib-b", "local-1"),
    ];
    const fetchMock = stripFetchMock({
      status: activeStatus(libraries),
      onRemoval: () =>
        jsonResponse({
          removed: { id: "lib-a" },
          active: { status: "active", revisionId: "active-2" },
          sideEffects: "configuration_only",
        }),
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "资源库操作 资源库A" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "删除资源库" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "删除资源库" }),
    ).toBeVisible();
    expect(screen.getByText(/未发现自动化任务或整理规则引用/)).toBeVisible();
    expect(
      screen.getByText(
        "只会删除 MediaFlow 中的资源库配置。不会删除 Storage 中的任何文件或文件夹。",
      ),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: "删除资源库" })).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "资源库操作 资源库A" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "删除资源库" }),
    );
    await user.click(await screen.findByRole("button", { name: "删除资源库" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "删除资源库" })).toBeNull(),
    );
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith("/api/resource-libraries/lib-a"),
      ),
    ).toBe(true);
  });

  it.each([
    {
      label: "only recognition rule references",
      items: [
        {
          section: "recognitionConfigurations",
          id: "movie-rule",
          field: "resourceLibraryId",
        },
        {
          section: "recognitionConfigurations",
          id: "tv-rule",
          field: "resourceLibraryId",
        },
      ],
      rulesAction: true,
      automationAction: false,
    },
    {
      label: "only automation definition references",
      items: [
        {
          section: "automationTaskDefinitions",
          id: "nightly-definition",
          field: "resourceLibraryId",
        },
      ],
      rulesAction: false,
      automationAction: true,
    },
    {
      label: "mixed recognition rule and automation definition references",
      items: [
        {
          section: "recognitionConfigurations",
          id: "movie-rule",
          field: "resourceLibraryId",
        },
        {
          section: "automationTaskDefinitions",
          id: "nightly-definition",
          field: "resourceLibraryId",
        },
      ],
      rulesAction: true,
      automationAction: true,
    },
  ])(
    "refuses removal and offers the matching current management entries for $label",
    async ({ items, rulesAction, automationAction }) => {
      const user = userEvent.setup();
      const libraries = [libraryItem("lib-a", "local-1")];
      vi.stubGlobal(
        "fetch",
        stripFetchMock({
          status: activeStatus(libraries),
          onRemovalPreview: () =>
            jsonResponse({
              resourceLibrary: {
                id: "lib-a",
                name: "资源库A",
                storageId: "local-1",
                storagePath: "/lib-a",
                enabled: true,
              },
              storage: {
                id: "local-1",
                name: "Storage local-1",
                type: "local",
                enabled: true,
              },
              references: {
                total: items.length,
                items,
                truncated: false,
              },
              active: {
                revisionId: "active-1",
                version: 1,
                digest: "digest-1",
              },
              sideEffects: "none",
            }),
        }),
      );
      authStore.setToken("test-token");
      renderWithProviders(<StorageFilesPage />);

      expect(await screen.findByText("notes.txt")).toBeVisible();
      await user.click(
        screen.getByRole("button", { name: "资源库操作 资源库A" }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "删除资源库" }),
      );
      const dialog = await screen.findByRole("dialog", { name: "删除资源库" });
      expect(
        within(dialog).getByText(new RegExp(`仍被 ${items.length}`)),
      ).toBeVisible();
      for (const item of items) {
        expect(within(dialog).getByText(new RegExp(item.id))).toBeVisible();
      }
      const rulesEntry = within(dialog).queryByRole("button", {
        name: "前往识别配置查看引用",
      });
      const automationEntry = within(dialog).queryByRole("button", {
        name: "前往自动化管理处理自动化定义引用",
      });
      if (rulesAction) expect(rulesEntry).toBeVisible();
      else expect(rulesEntry).toBeNull();
      if (automationAction) expect(automationEntry).toBeVisible();
      else expect(automationEntry).toBeNull();
      expect(
        within(dialog).getByRole("button", { name: "删除资源库" }),
      ).toBeDisabled();
    },
  );

  it("offers both management entries when reference evidence is truncated", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onRemovalPreview: () =>
          jsonResponse({
            resourceLibrary: {
              id: "lib-a",
              name: "资源库A",
              storageId: "local-1",
              storagePath: "/lib-a",
              enabled: true,
            },
            storage: {
              id: "local-1",
              name: "Storage local-1",
              type: "local",
              enabled: true,
            },
            references: {
              total: 65,
              items: [
                {
                  section: "recognitionConfigurations",
                  id: "movie-rule",
                  field: "resourceLibraryId",
                },
              ],
              truncated: true,
            },
            active: {
              revisionId: "active-1",
              version: 1,
              digest: "digest-1",
            },
            sideEffects: "none",
          }),
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "资源库操作 资源库A" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "删除资源库" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "删除资源库" });
    expect(within(dialog).getByText(/更多引用已省略/)).toBeVisible();
    expect(within(dialog).getByText(/仅显示前 1\s*项引用/)).toBeVisible();
    expect(
      within(dialog).getByRole("button", {
        name: "前往识别配置查看引用",
      }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("button", {
        name: "前往自动化管理处理自动化定义引用",
      }),
    ).toBeVisible();
  });

  it("drops an externally removed directory from the refreshed listing", async () => {
    const user = userEvent.setup();
    // The directory is discovered by a live read, then removed outside
    // MediaFlow. After 刷新 the refreshed live listing is the sole authority:
    // the removed path must not survive as a directory-tree target, and the
    // refresh stays a bounded GET-only read.
    let removed = false;
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () =>
        jsonResponse(filesPayload("lib-a", removed ? null : "Season")),
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    expect(screen.getByRole("row", { name: "文件条目 Season" })).toBeVisible();

    // External deletion: the next live read no longer contains the directory.
    removed = true;
    await user.click(screen.getByRole("button", { name: "刷新" }));

    await waitFor(() =>
      expect(screen.queryByRole("row", { name: "文件条目 Season" })).toBeNull(),
    );
    expect(screen.queryByRole("checkbox", { name: "选择 Season" })).toBeNull();
    // The still-live entries from the refreshed read are still presented.
    expect(screen.getByText("notes.txt")).toBeVisible();
    const refreshCalls = fetchMock.mock.calls.filter(([url]) =>
      /\/resource-libraries\/[^/]+\/files(\?|$)/.test(String(url)),
    );
    expect(refreshCalls.length).toBeGreaterThan(1);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("/file-index");
      const method = (init as RequestInit | undefined)?.method;
      expect(method === undefined || method === "GET").toBe(true);
    }
  });

  it("clears a stale selection that the refreshed listing no longer contains", async () => {
    const user = userEvent.setup();
    // A visited, selected directory disappears externally.  The refresh must
    // not leave a selection or tree node referring to an entry the refreshed
    // listing no longer contains.
    let removed = false;
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () =>
        jsonResponse(filesPayload("lib-a", removed ? null : "Season")),
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: "选择 Season" }));
    expect(screen.getByRole("checkbox", { name: "选择 Season" })).toBeChecked();

    removed = true;
    await user.click(screen.getByRole("button", { name: "刷新" }));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "批量整理" })).toBeNull(),
    );
    expect(screen.queryByRole("row", { name: "文件条目 Season" })).toBeNull();
  });

  it("keeps a trailing-space Storage directory distinguishable and opens its exact path", async () => {
    const user = userEvent.setup();
    // The live ResourceLibrary really contains a directory named `电影/SSH `
    // (one trailing ASCII space).  The model boundary, the presentation and
    // the navigation must all keep that exact identity: opening the entry has
    // to request `电影/SSH `, never a trimmed `电影/SSH` that Storage would
    // answer with a false not-found.
    const reads: string[] = [];
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () => {
        const payload = filesPayload("lib-a", null);
        return jsonResponse({
          ...payload,
          path: "",
          breadcrumbs: [{ name: "root", path: "", isRoot: true }],
          entries: [
            {
              name: "SSH ",
              path: "电影/SSH ",
              type: "directory",
              size: 0,
              modifiedAt: "2026-08-23T11:15:00Z",
              isDirectory: true,
              isSymlink: false,
              traversable: true,
              selectable: true,
              recognitionResult: null,
              businessStatus: null,
            },
            {
              name: "SSH",
              path: "电影/SSH",
              type: "directory",
              size: 0,
              modifiedAt: "2026-08-23T11:15:00Z",
              isDirectory: true,
              isSymlink: false,
              traversable: true,
              selectable: true,
              recognitionResult: null,
              businessStatus: null,
            },
            ...payload.entries.filter((entry) => entry.name === "notes.txt"),
          ],
        });
      },
    });
    const mock = fetchMock as unknown as ReturnType<typeof vi.fn>;
    const original = mock.getMockImplementation() as (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => Promise<Response>;
    mock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (/\/resource-libraries\/[^/]+\/files(\?|$)/.test(String(input))) {
          reads.push(String(input));
        }
        return original(input, init);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    // Both directories are listed from the live read: the exact trailing-space
    // entry survives the model boundary and is presented with an explicit
    // whitespace marker, while the ordinary sibling keeps its plain label.
    const exactRow = await screen.findByRole("row", {
      name: /SSH\s+（名称结尾包含空格）/,
    });
    expect(exactRow.querySelector(".mf-ws-value")?.textContent).toBe("SSH ");
    expect(
      within(exactRow).getByRole("checkbox", {
        name: /选择 SSH\s?（名称结尾包含空格）/,
      }),
    ).toBeInTheDocument();

    // Opening it requests the exact encoded path and never the trimmed sibling
    // path, so Storage cannot answer with a false not-found.
    const exactPath = "电影/SSH ";
    await user.click(
      within(exactRow).getByRole("button", {
        name: "SSH（名称结尾包含空格）",
      }),
    );
    const readPaths = () =>
      reads.map((url) => new URL(url, "http://x").searchParams.get("path"));
    await waitFor(() => expect(readPaths()).toContain(exactPath));
    expect(readPaths().at(-1)).toBe(exactPath);
    // The wire form is the standard form encoding of the exact value, with the
    // trailing space preserved (`+`), and the trimmed sibling was never read.
    expect(reads.at(-1)).toContain(
      "path=" + new URLSearchParams({ path: exactPath }).toString().slice(5),
    );
    expect(readPaths()).not.toContain("电影/SSH");

    // The navigation stayed read-only: no mutation, FileIndex or organize call.
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("/file-index");
      const method = (init as RequestInit | undefined)?.method;
      expect(method === undefined || method === "GET").toBe(true);
    }
  });

  it("keeps a genuinely missing path on the existing bounded not-found state", async () => {
    const user = userEvent.setup();
    // The counterpart guarantee: an actually missing directory must still keep
    // the bounded error and recovery affordances, with no fabricated row and
    // no automatic retry against an alternate path.
    const reads: string[] = [];
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () => {
        // The root listing is truthful; only the directory the operator opens
        // is genuinely gone.
        return jsonResponse(filesPayload("lib-a", "Season"));
      },
    });
    const mock = fetchMock as unknown as ReturnType<typeof vi.fn>;
    const original = mock.getMockImplementation() as (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => Promise<Response>;
    mock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (/\/resource-libraries\/[^/]+\/files(\?|$)/.test(url)) {
          reads.push(url);
          if (url.includes("path=" + encodeURIComponent("Season"))) {
            return new Response(
              JSON.stringify({
                error: {
                  code: "storage_browser_not_found",
                  message: "Storage directory was not found",
                  details: {
                    category: "not_found",
                    durableState: "active_runtime_preserved",
                    sideEffects: "none",
                    retrySafe: true,
                    nextAction:
                      "make the configured directory available, reload, and retry",
                  },
                },
              }),
              { status: 404, headers: { "Content-Type": "application/json" } },
            );
          }
        }
        return original(input, init);
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);
    await screen.findByText("notes.txt");

    await enterDirectory(user, "Season");

    expect(
      await screen.findByRole("heading", { name: "Directory not found" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "返回资源库根目录" }),
    ).toBeVisible();
    // Exactly one request for the chosen path: no trimmed or alternate-path
    // retry was attempted.
    const seasonReads = reads.filter((url) =>
      url.includes("path=" + encodeURIComponent("Season")),
    );
    expect(seasonReads).toHaveLength(1);
  });

  it("keeps the ResourceLibrary and directory context for a still-valid refresh", async () => {
    const user = userEvent.setup();
    // A refresh of a directory that still exists must not silently switch
    // libraries, fabricate a navigation, or route through FileIndex.
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    await enterDirectory(user, "Season");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).includes("path=Season"),
        ),
      ).toBe(true),
    );

    await user.click(screen.getByRole("button", { name: "刷新" }));

    // The current directory context is preserved: the same library/path read
    // is repeated and the resolved library identity never changes.
    await waitFor(() => {
      const seasonReads = fetchMock.mock.calls.filter(([url]) =>
        String(url).includes("path=Season"),
      );
      expect(seasonReads.length).toBeGreaterThan(1);
    });
    expect(
      screen.getAllByRole("button", { name: "资源库A" }).length,
    ).toBeGreaterThan(0);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("/file-index");
      const method = (init as RequestInit | undefined)?.method;
      expect(method === undefined || method === "GET").toBe(true);
    }
  });

  it("keeps the bounded failure state truthful when the refreshed read fails", async () => {
    const user = userEvent.setup();
    // The current directory disappears between reads.  The refresh presents
    // the existing bounded read failure with its recovery affordances, and
    // fabricates no directory-tree row for the removed path.
    let removed = false;
    const fetchMock = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
      onFiles: () =>
        removed
          ? jsonResponse(
              {
                error: {
                  code: "storage_browser_not_found",
                  message: "Storage directory was not found",
                  details: {
                    category: "not_found",
                    durableState: "active_runtime_preserved",
                    sideEffects: "none",
                    retrySafe: true,
                    nextAction: "make the configured directory available",
                  },
                },
              },
              404,
            )
          : jsonResponse(filesPayload("lib-a", "Season")),
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    // Enter the directory so the refresh has a real current-directory context.
    await enterDirectory(user, "Season");
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) =>
          String(url).includes("path=Season"),
        ),
      ).toBe(true),
    );

    removed = true;
    await user.click(screen.getByRole("button", { name: "刷新" }));

    expect(
      await screen.findByRole("heading", { name: "Directory not found" }),
    ).toBeVisible();
    // Both bounded recovery affordances remain for a non-root context: retry
    // repeats only the read, and the root action restores a valid directory.
    expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "返回资源库根目录" }),
    ).toBeVisible();
    // The failed read fabricates no table row and no organizing history.
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("heading", { name: "整理记录" })).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) =>
        String(url).includes("/files/organize-work"),
      ),
    ).toHaveLength(0);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).not.toContain("/file-index");
      const method = (init as RequestInit | undefined)?.method;
      expect(method === undefined || method === "GET").toBe(true);
    }
  });

  it("selects a library from every non-menu point of the card and never from its action menu", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([
          libraryItem("lib-a", "local-1"),
          libraryItem("lib-b", "local-1"),
        ]),
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findByText("notes.txt");
    await screen.findByText("notes.txt");
    const strip = document.querySelector(
      ".mf-library-strip",
    ) as HTMLElement | null;
    expect(strip).not.toBeNull();

    // Structural hit-target contract: the card wrapper is not itself a click
    // target — the selection button is its only interactive child and owns the
    // card geometry, so the browser suite can prove the on-screen hit testing
    // at real coordinates.  The `…` action is a separate sibling control with
    // its own boundary and is never inside the selection control.
    for (const id of ["lib-a", "lib-b"]) {
      const cards = within(strip as HTMLElement).getAllByRole("button", {
        name: new RegExp(`资源库${id.slice(-1).toUpperCase()}`),
      });
      expect(cards.length).toBeGreaterThan(0);
      const selection = cards.find((button) =>
        button.className.includes("mf-library-card-select"),
      );
      expect(selection).toBeDefined();
      const wrapper = selection!.closest(".mf-library-card") as HTMLElement;
      expect(wrapper).not.toBeNull();
      // The selection control is the card's direct child covering the card.
      expect(wrapper.contains(selection as Node)).toBe(true);
      // No interactive control is nested inside the selection control.
      expect(
        (selection as HTMLElement).querySelectorAll("button, input, a").length,
      ).toBe(0);
    }
    const otherCard = within(strip as HTMLElement)
      .getAllByRole("button", { name: /资源库A/ })
      .find((button) => button.getAttribute("aria-pressed") !== "true");
    expect(otherCard).toBeDefined();
    await user.click(otherCard!);
    const selectedA = within(strip as HTMLElement)
      .getAllByRole("button", { name: /资源库A/ })
      .find((button) => button.getAttribute("aria-pressed") !== null);
    expect(selectedA!.getAttribute("aria-pressed")).toBe("true");

    // The selected card's `…` action opens its menu without switching.
    const menuTrigger = within(strip as HTMLElement).getByRole("button", {
      name: /资源库操作 资源库A/,
    });
    await user.click(menuTrigger);
    expect(
      await screen.findByRole("menu", { name: /资源库操作 资源库A/ }),
    ).toBeVisible();
    // Selection is unchanged by opening the action menu.
    expect(selectedA!.getAttribute("aria-pressed")).toBe("true");
    await user.keyboard("{Escape}");
  });

  it("scrolls a ten-row viewport to the final row and keeps the portal menu interactive", async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 12 }, (_, index) => ({
      name: `episode-${index + 1}.mkv`,
      path: `episode-${index + 1}.mkv`,
      type: "file",
      size: 32 + index,
      modifiedAt: "2026-08-23T11:15:00Z",
      isDirectory: false,
      isSymlink: false,
      traversable: false,
      selectable: true,
      recognitionResult: null,
      businessStatus: null,
    }));
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => {
          const payload = filesPayload("lib-a", null);
          return jsonResponse({ ...payload, entries: rows });
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(
      await screen.findAllByRole("row", { name: /^文件条目 / }),
    ).toHaveLength(12);
    const viewport = document.querySelector(
      ".mf-files-table-scroll",
    ) as HTMLElement;
    expect(viewport).not.toBeNull();
    // jsdom applies no stylesheet, so the real `overflow-y: auto` /
    // `min-height: 0` viewport geometry is proven by the browser suite; the
    // structural contract — one scrollable viewport owning every row, the
    // final row reachable inside it, and an unclipped portal menu — is
    // asserted here against the live DOM.
    const lastRowTrigger = screen.getByRole("row", {
      name: "文件条目 episode-12.mkv",
    });
    // The final row is inside the same scrollable viewport, so scrolling to it
    // is the operator's real path to the bottom-row actions.
    expect(viewport.contains(lastRowTrigger)).toBe(true);
    fireEvent.contextMenu(lastRowTrigger, { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole("menu", {
      name: "条目操作 episode-12.mkv",
    });
    // The menu renders through the page-level portal layer, not inside the
    // clipping table cell: its parent is the document body.
    expect(menu.parentElement).toBe(document.body);
    expect(viewport.querySelector(".mf-row-menu-portal")).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "整理" })).toBeVisible();
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(1);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("menu", { name: "条目操作 episode-12.mkv" }),
      ).not.toBeInTheDocument(),
    );
    // Focus returns to the exact invoking row control.
    await waitFor(() => expect(document.activeElement).toBe(lastRowTrigger));
  });

  it("does not recover a lost discovery admission onto another Storage/pin binding", async () => {
    // B's P1: two valid managed activations retained the same library id and
    // relative folder while changing its Storage root.  Both admissions are
    // legal, so a readback that matches only the library id and the path set
    // silently presents the *other* source context as the recovered request.
    // Recovery requires proof of the original admission -- the request identity
    // the backend echoed -- so a record admitted under another pin never
    // answers for this request and no guessed navigation happens.
    const user = userEvent.setup();
    const discoveryPosts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => {
          const payload = filesPayload("lib-a", "Recover");
          return jsonResponse(payload);
        },
        onDiscovery: (body) => {
          discoveryPosts.push(body);
          // The admission committed durably but its response was lost.
          throw new TypeError("simulated lost discovery admission response");
        },
        onDiscoveries: () =>
          jsonResponse({
            items: [
              {
                actions: {
                  cancel: { available: true, method: "POST", path: "/x" },
                  finalize: { available: false, method: "POST", path: "/x" },
                  pause: { available: true, method: "POST", path: "/x" },
                  resume: { available: false, method: "POST", path: "/x" },
                },
                budgets: {},
                cancelRequested: false,
                createdAt: "2026-01-01T00:00:00+00:00",
                discoveryId: "other-binding",
                execution: "not_available_from_discovery",
                failure: null,
                frozen: false,
                frozenAt: null,
                intentId: null,
                journey: "discovery",
                nextAction: "continue",
                nextObservationAt: null,
                pauseRequested: false,
                primarySourceCount: 1,
                progress: {
                  activeSeconds: 0,
                  errorEntries: 0,
                  excludedEntries: 0,
                  findings: [],
                  incomplete: false,
                  incompleteReason: null,
                  materialRefusal: null,
                  message:
                    "bounded discovery completed the whole admitted scope",
                  pageFetches: 0,
                  phase: "completed",
                  primarySources: 1,
                  reasons: [],
                  refusalReasons: [],
                  unstableEntries: 0,
                  visitedDirectories: 1,
                  visitedEntries: 1,
                },
                // The same relative folder name under a *different* Storage
                // binding and a *different* immutable pin.
                resourceLibraryId: "lib-a",
                storageId: "local-2",
                configurationSnapshotId: "active-2",
                // Another request created this record: it is not this
                // request's admission, so it is not proof of recovery.
                admissionRequestId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
                selection: {
                  scopeCount: 1,
                  scopes: [{ kind: "directory", path: "Recover" }],
                },
                sideEffects: "none",
                sources: [],
                status: "completed",
                updatedAt: "2026-01-01T00:00:00+00:00",
                version: 1,
                worker: {
                  condition: "ready",
                  durableState: "ready",
                  nextAction: "continue",
                  ready: true,
                },
                zeroMutation: true,
              },
            ],
            journey: "discovery",
            limit: 50,
            total: 1,
          }),
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findAllByText("Recover");
    await user.click(
      within(screen.getByRole("row", { name: /文件条目 Recover/ })).getByRole(
        "checkbox",
      ),
    );
    await user.click(screen.getByRole("button", { name: "批量整理" }));

    // The admission is never replayed, and the page never navigates to the
    // other binding's discovery. Instead it explains the unresolved state.
    await waitFor(() => expect(discoveryPosts).toHaveLength(1));
    expect(await screen.findByText("正在核对原整理请求")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "核对原请求" }));
    expect(screen.getByText("正在核对原整理请求")).toBeVisible();
    expect(discoveryPosts).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "整理发现" })).toBeNull();
  });

  it("does not recover onto an equivalent open admission under the rendered pin", async () => {
    // B's P1, exactly: the page renders an old valid Active root/pin and an
    // equivalent open admission from an earlier click exists under *that*
    // rendered pin.  A successor activation changes the root before the POST
    // reaches the API, so the API legally admits this POST under the new pin.
    // Matching the rendered Storage/pin/scope would navigate to the earlier
    // request's discovery; only the echoed request identity proves this one.
    const user = userEvent.setup();
    const discoveryPosts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => jsonResponse(filesPayload("lib-a", "Recover")),
        onDiscovery: (body) => {
          discoveryPosts.push(body);
          throw new TypeError("simulated lost discovery admission response");
        },
        onDiscoveries: () =>
          jsonResponse({
            items: [
              {
                actions: {
                  cancel: { available: true, method: "POST", path: "/x" },
                  finalize: { available: false, method: "POST", path: "/x" },
                  pause: { available: true, method: "POST", path: "/x" },
                  resume: { available: false, method: "POST", path: "/x" },
                },
                budgets: {},
                cancelRequested: false,
                createdAt: "2026-01-01T00:00:00+00:00",
                discoveryId: "earlier-request",
                execution: "not_available_from_discovery",
                failure: null,
                frozen: false,
                frozenAt: null,
                intentId: null,
                journey: "discovery",
                nextAction: "continue",
                nextObservationAt: null,
                pauseRequested: false,
                primarySourceCount: 1,
                progress: {
                  activeSeconds: 0,
                  errorEntries: 0,
                  excludedEntries: 0,
                  findings: [],
                  incomplete: false,
                  incompleteReason: null,
                  materialRefusal: null,
                  message:
                    "bounded discovery completed the whole admitted scope",
                  pageFetches: 0,
                  phase: "completed",
                  primarySources: 1,
                  reasons: [],
                  refusalReasons: [],
                  unstableEntries: 0,
                  visitedDirectories: 1,
                  visitedEntries: 1,
                },
                // Identical library, Storage binding, pin *and* scope to what
                // the page rendered -- but a different request created it.
                resourceLibraryId: "lib-a",
                storageId: "local-1",
                configurationSnapshotId: "active-1",
                admissionRequestId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
                selection: {
                  scopeCount: 1,
                  scopes: [{ kind: "directory", path: "Recover" }],
                },
                sideEffects: "none",
                sources: [],
                status: "completed",
                updatedAt: "2026-01-01T00:00:00+00:00",
                version: 1,
                worker: {
                  condition: "ready",
                  durableState: "ready",
                  nextAction: "continue",
                  ready: true,
                },
                zeroMutation: true,
              },
            ],
            journey: "discovery",
            limit: 50,
            total: 1,
          }),
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findAllByText("Recover");
    await user.click(
      within(screen.getByRole("row", { name: /文件条目 Recover/ })).getByRole(
        "checkbox",
      ),
    );
    await user.click(screen.getByRole("button", { name: "批量整理" }));

    await waitFor(() => expect(discoveryPosts).toHaveLength(1));
    expect(await screen.findByText("正在核对原整理请求")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "核对原请求" }));
    expect(screen.getByText("正在核对原整理请求")).toBeVisible();
    expect(discoveryPosts).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "整理发现" })).toBeNull();
  });

  it("points an unreadable admission readback at the Task Center without resubmitting", async () => {
    // The admission response was lost and the reconciling read itself failed.
    // Nothing proves an admission, so the page states that the intake is
    // unconfirmed and names the existing durable surface that can still show
    // admitted work.  It never resubmits and never points at a removed area.
    const user = userEvent.setup();
    const discoveryPosts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => jsonResponse(filesPayload("lib-a", "Recover")),
        onDiscovery: (body) => {
          discoveryPosts.push(body);
          throw new TypeError("simulated lost discovery admission response");
        },
        onDiscoveries: () => {
          throw new TypeError("simulated unreadable organize-work readback");
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findAllByText("Recover");
    await user.click(
      within(screen.getByRole("row", { name: /文件条目 Recover/ })).getByRole(
        "checkbox",
      ),
    );
    await user.click(screen.getByRole("button", { name: "批量整理" }));

    await waitFor(() => expect(discoveryPosts).toHaveLength(1));
    expect(await screen.findByText("正在核对原整理请求")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "核对原请求" }));
    expect(screen.getByText("正在核对原整理请求")).toBeVisible();
    expect(discoveryPosts).toHaveLength(1);
  });

  it("recovers a lost discovery admission only for its own proved request", async () => {
    // The readback record that echoes *this* request's identity is the proved
    // admission: it is recovered and navigated to.  The identity is created by
    // the page before the POST, so it proves the actual admission however the
    // Active pin changed while the response was in flight.
    const user = userEvent.setup();
    const discoveryPosts: Record<string, unknown>[] = [];
    const discoveryReads: string[] = [];
    const provedDiscovery = {
      actions: {
        cancel: { available: true, method: "POST", path: "/x" },
        finalize: { available: false, method: "POST", path: "/x" },
        prepare: { available: false, method: "POST", path: "/x" },
        pause: { available: true, method: "POST", path: "/x" },
        resume: { available: false, method: "POST", path: "/x" },
      },
      budgets: {},
      cancelRequested: false,
      createdAt: "2026-01-01T00:00:00+00:00",
      discoveryId: "proved-original",
      execution: "not_available_from_discovery",
      failure: null,
      frozen: false,
      frozenAt: null,
      intentId: null,
      journey: "discovery",
      nextAction: "continue",
      nextObservationAt: null,
      // The real nested flow document the backend publishes for this linked
      // run, so the recovered preparation workspace parses the actual shape.
      organizeFlow: {
        taskId: "proved-original-task",
        status: "running",
        continuable: true,
      },
      pauseRequested: false,
      primarySourceCount: 1,
      progress: {
        activeSeconds: 0,
        errorEntries: 0,
        excludedEntries: 0,
        findings: [],
        incomplete: false,
        incompleteReason: null,
        materialRefusal: null,
        message: "bounded discovery completed the whole admitted scope",
        pageFetches: 0,
        phase: "completed",
        primarySources: 1,
        reasons: [],
        refusalReasons: [],
        unstableEntries: 0,
        visitedDirectories: 1,
        visitedEntries: 1,
      },
      resourceLibraryId: "lib-a",
      storageId: "local-1",
      configurationSnapshotId: "active-1",
      // The exact identity the page generated and submitted.  It is read back
      // from the observed POST so the assertion proves the *echoed* identity
      // is what drives recovery.
      admissionRequestId: "",
      selection: {
        scopeCount: 1,
        scopes: [{ kind: "directory", path: "Recover" }],
      },
      sideEffects: "none",
      sources: [],
      status: "completed",
      updatedAt: "2026-01-01T00:00:00+00:00",
      version: 1,
      worker: {
        condition: "ready",
        durableState: "ready",
        nextAction: "continue",
        ready: true,
      },
      zeroMutation: true,
    };
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => jsonResponse(filesPayload("lib-a", "Recover")),
        onDiscovery: (body) => {
          discoveryPosts.push(body);
          throw new TypeError("simulated lost discovery admission response");
        },
        // The recovered admission opens the one in-context preparation
        // workspace, which reads the discovery detail.  The echoed identity
        // is what drives recovery, so the detail carries it.
        onDiscoveryDetail: (discoveryId) => {
          discoveryReads.push(discoveryId);
          return jsonResponse({
            ...provedDiscovery,
            admissionRequestId: String(discoveryPosts[0]?.requestId ?? ""),
          });
        },
        onDiscoveries: () =>
          jsonResponse({
            items: [
              {
                ...provedDiscovery,
                admissionRequestId: String(discoveryPosts[0]?.requestId ?? ""),
              },
            ],
            journey: "discovery",
            limit: 50,
            total: 1,
          }),
      }),
    );
    authStore.setToken("test-token");
    const { router } = renderApp("/resourcelib/files");

    await screen.findAllByText("Recover");
    await user.click(
      within(screen.getByRole("row", { name: /文件条目 Recover/ })).getByRole(
        "checkbox",
      ),
    );
    await user.click(screen.getByRole("button", { name: "批量整理" }));

    await waitFor(() =>
      expect(
        screen.getByRole("dialog", { name: "整理所选文件" }),
      ).toBeVisible(),
    );
    // Slice53: the recovered admission opens the preparation card on this
    // same Files page for exactly this durable discovery, not a duplicate
    // admission and not the legacy full page.
    expect(await screen.findByText("准备已完成，等待生成方案")).toBeVisible();
    expect(router.state.location.pathname).toBe("/resourcelib/files");
    expect(new Set(discoveryReads)).toEqual(new Set(["proved-original"]));
    expect(screen.queryByRole("heading", { name: "新建整理任务" })).toBeNull();
    // The page really did submit its own generated identity.
    expect(discoveryPosts).toHaveLength(1);
    expect(String(discoveryPosts[0]?.requestId)).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/,
    );
  });

  it("explains an explicit extension exclusion instead of a generic failure", async () => {
    // Task46.3 RO-2: a deliberate file selection is admitted unless it is
    // *explicitly* excluded (temporary suffix or a configured extension
    // exclusion).  When the backend refuses it, the page states exactly that
    // disclosure and what to do, instead of the generic "无法开始整理发现".
    const user = userEvent.setup();
    const discoveryPosts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => jsonResponse(filesPayload("lib-a", "Recover")),
        onDiscovery: (body) => {
          discoveryPosts.push(body);
          return jsonResponse(
            {
              error: {
                code: "source_excluded",
                message:
                  "the selected file is explicitly excluded by the pinned ResourceLibrary policy",
                details: {
                  relativePath: "notes.txt",
                  reason: "excluded_extension_rule",
                  sideEffects: "none",
                },
                nextAction: "select another file",
              },
            },
            409,
          );
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findAllByText("notes.txt");
    await user.click(
      within(screen.getByRole("row", { name: /文件条目 notes.txt/ })).getByRole(
        "checkbox",
      ),
    );
    await user.click(screen.getByRole("button", { name: "批量整理" }));

    await waitFor(() => expect(discoveryPosts).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        /配置的扩展名排除规则/,
      ),
    );
    // The refusal created no work and is never silently resubmitted.
    expect(discoveryPosts).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "新建整理任务" })).toBeNull();
  });

  it("names the depth refusal instead of calling it a temporary-file exclusion", async () => {
    // B46.3-03: the page must map the backend's real bounded reason.  A
    // configured-depth refusal is a reachability fact, never a temporary
    // download or an extension exclusion.
    const user = userEvent.setup();
    const discoveryPosts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => jsonResponse(filesPayload("lib-a", "Deep")),
        onDiscovery: (body) => {
          discoveryPosts.push(body);
          return jsonResponse(
            {
              error: {
                code: "source_excluded",
                message:
                  "the selected folder is deeper than the configured ResourceLibrary depth",
                details: {
                  relativePath: "Deep/Movies",
                  reason: "configured_depth_exceeded",
                  prunedAncestor: "Deep",
                  sideEffects: "none",
                },
                nextAction: "select a shallower folder",
              },
            },
            409,
          );
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findAllByText("Deep");
    await user.click(
      within(screen.getByRole("row", { name: /文件条目 Deep/ })).getByRole(
        "checkbox",
      ),
    );
    await user.click(screen.getByRole("button", { name: "批量整理" }));

    await waitFor(() => expect(discoveryPosts).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/深度上限/),
    );
    expect(screen.getByRole("status")).not.toHaveTextContent(/临时/);
    expect(discoveryPosts).toHaveLength(1);
  });

  it("explains another operator's unfinished work without exposing its identity", async () => {
    // B46.3-04: a source another operator's unfinished organizing work already
    // holds is a real refusal for *this* operator, and the holder's Task or
    // discovery identity is that operator's private context.  The page must
    // state the fact and the honest next action, never a generic failure and
    // never another operator's work reference.
    const user = userEvent.setup();
    const discoveryPosts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onFiles: () => jsonResponse(filesPayload("lib-a", "Recover")),
        onDiscovery: (body) => {
          discoveryPosts.push(body);
          return jsonResponse(
            {
              error: {
                code: "source_owned_by_another_operator",
                message:
                  "the selected file already belongs the first operator's organizing work",
                details: {
                  relativePath: "notes.txt",
                  reason: "source_owned_by_another_operator",
                  sideEffects: "none",
                },
                nextAction:
                  "select other files, or wait for the other operator's work",
              },
            },
            409,
          );
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findAllByText("notes.txt");
    await user.click(
      within(screen.getByRole("row", { name: /文件条目 notes.txt/ })).getByRole(
        "checkbox",
      ),
    );
    await user.click(screen.getByRole("button", { name: "批量整理" }));

    await waitFor(() => expect(discoveryPosts).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(/其他操作员/),
    );
    expect(screen.getByRole("status")).toHaveTextContent(/未创建重复任务/);
    // No work was created and nothing was silently resubmitted or opened.
    expect(discoveryPosts).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "新建整理任务" })).toBeNull();
  });

  it("shows a real library-information wait state instead of a false empty ResourceLibrary page", async () => {
    let resolveStatus!: (response: Response) => void;
    const statusResponse = new Promise<Response>((resolve) => {
      resolveStatus = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/system/status") return statusResponse;
        throw new Error(`unexpected test request: ${String(input)}`);
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    const loading = await screen.findByRole("status", {
      name: "正在读取资源库信息",
    });
    expect(loading).toBeVisible();
    expect(within(loading).getByText(/正在读取 Active 配置/)).toBeVisible();
    // A not-yet-returned status is never presented as "no ResourceLibrary".
    expect(screen.queryByText("尚未添加资源库")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();

    await act(async () => {
      resolveStatus(jsonResponse(activeStatus([])));
    });
    expect(
      await screen.findByText(
        "尚未添加资源库。添加后即可在这里浏览和整理文件。",
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole("status", { name: "正在读取资源库信息" }),
    ).toBeNull();
  });

  it("opens the exact edit projection only after its real reading state", async () => {
    const user = userEvent.setup();
    let resolveEdit!: (response: Response) => void;
    const editResponse = new Promise<Response>((resolve) => {
      resolveEdit = resolve;
    });
    const base = stripFetchMock({
      status: activeStatus([libraryItem("lib-a", "local-1")]),
    });
    const baseImplementation = base.getMockImplementation() as (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => Promise<Response>;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/resource-libraries/lib-a/edit") {
          return editResponse;
        }
        return baseImplementation(input, init);
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    expect(await screen.findByText("notes.txt")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "资源库操作 资源库A" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑资源库" }),
    );

    const card = await screen.findByRole("dialog", { name: "编辑资源库" });
    expect(
      within(card).getByText(/正在读取该资源库的精确保存状态/),
    ).toBeVisible();
    expect(within(card).queryByLabelText("名称 *")).toBeNull();
    expect(
      within(card).queryByRole("button", { name: "保存并激活" }),
    ).toBeNull();

    await act(async () => {
      resolveEdit(
        jsonResponse({
          resourceLibrary: {
            id: "lib-a",
            name: "资源库A",
            enabled: true,
            storageId: "local-1",
            storagePath: "/lib-a",
          },
          storages: [
            {
              id: "local-1",
              name: "Storage local-1",
              type: "local",
              readOnly: false,
              enabled: true,
            },
          ],
          active: {
            revisionId: "active-1",
            revisionSequence: 1,
            digest: "digest-1",
          },
        }),
      );
    });

    expect(await within(card).findByLabelText("名称 *")).toHaveValue("资源库A");
    expect(within(card).getByLabelText("资源库 ID *")).toBeDisabled();
    expect(within(card).getByLabelText("资源库 ID *")).toHaveValue("lib-a");

    await user.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编辑资源库" })).toBeNull(),
    );
  });

  /** The exact edit projection both the Edit card and verification read. */
  const editProjection = (
    name: string,
    revisionId: string,
    version: number,
  ) => ({
    resourceLibrary: {
      id: "lib-a",
      name,
      enabled: true,
      storageId: "local-1",
      storagePath: "lib-a",
    },
    storages: [
      {
        id: "local-1",
        name: "Storage local-1",
        type: "local",
        readOnly: false,
        enabled: true,
      },
    ],
    active: {
      revisionId,
      revisionSequence: version,
      digest: `digest-${version}`,
    },
    sideEffects: "none",
  });

  it("keeps an unconfirmed Add candidate and verifies it from the exact Active without resending", async () => {
    const user = userEvent.setup();
    const savePosts: Record<string, unknown>[] = [];
    let editReads = 0;
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onSave: (body) => {
          savePosts.push(body);
          // The real API published; only the browser's success body is lost.
          return new Response('{"resourceLibrary":', {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
        onEdit: () => {
          editReads += 1;
          return jsonResponse({
            ...editProjection("New library", "active-2", 2),
            resourceLibrary: {
              id: "lib-b",
              name: "New library",
              enabled: true,
              storageId: "local-1",
              storagePath: "media/incoming",
            },
          });
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findByText("notes.txt");
    await user.click(screen.getByRole("button", { name: "+ 添加资源库" }));
    const card = await screen.findByRole("dialog", { name: "添加资源库" });
    await user.type(within(card).getByLabelText("名称 *"), "New library");
    await user.type(within(card).getByLabelText("资源库 ID *"), "lib-b");
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "保存" }));

    // A lost success body is an unconfirmed publication, never "not saved".
    expect(await within(card).findByText("保存结果待核对")).toBeVisible();
    expect(within(card).getByText(/可能已经发布/)).toBeVisible();
    expect(within(card).queryByText(/当前 Active 未被本次操作替换/)).toBeNull();
    expect(within(card).getByRole("button", { name: "保存" })).toBeDisabled();
    expect(within(card).getByText("New library")).toBeVisible();
    // Pending verification presents only the submitted fields; it cannot
    // accept a new candidate that this state has no path to save.
    await user.click(within(card).getByRole("button", { name: "1 基本信息" }));
    expect(within(card).getByLabelText("名称 *")).toBeDisabled();
    expect(within(card).getByLabelText("资源库 ID *")).toBeDisabled();
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    expect(within(card).getByLabelText("资源库根路径 *")).toBeDisabled();
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    expect(savePosts).toHaveLength(1);
    expect(savePosts[0]).toMatchObject({
      resourceLibraryId: "lib-b",
      name: "New library",
    });

    await user.click(
      within(card).getByRole("button", { name: "核对当前配置" }),
    );
    expect(
      await within(card).findByText(
        /已核对：当前 Active 中的资源库已是本次提交的配置/,
      ),
    ).toBeVisible();
    expect(editReads).toBe(1);
    // Verification is a read only: the Save command was never resent.
    expect(savePosts).toHaveLength(1);
    expect(within(card).queryByRole("button", { name: "保存" })).toBeNull();
    await user.click(within(card).getByRole("button", { name: "1 基本信息" }));
    expect(within(card).getByLabelText("名称 *")).toBeDisabled();
    await user.click(within(card).getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加资源库" })).toBeNull(),
    );
  });

  it("retains an unconfirmed edit across close/reopen, survives a failed verification and saves only on explicit intent", async () => {
    const user = userEvent.setup();
    const puts: Record<string, unknown>[] = [];
    let editReads = 0;
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onSave: (body) => {
          puts.push(body);
          if (puts.length === 1) {
            throw new TypeError("simulated lost Save response");
          }
          return jsonResponse({
            resourceLibrary: {
              id: "lib-a",
              name: "Renamed by me",
              enabled: true,
              storageId: "local-1",
              storagePath: "lib-a",
            },
            active: { status: "active", revisionId: "active-3" },
            sideEffects: "configuration_only",
          });
        },
        onEdit: () => {
          editReads += 1;
          if (editReads === 1) {
            return jsonResponse(editProjection("资源库A", "active-1", 1));
          }
          if (editReads === 2) {
            return jsonResponse(
              { error: { code: "service_unavailable" } },
              503,
            );
          }
          return jsonResponse(editProjection("Renamed by peer", "active-2", 2));
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findByText("notes.txt");
    await user.click(
      screen.getByRole("button", { name: "资源库操作 资源库A" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑资源库" }),
    );
    const card = await screen.findByRole("dialog", { name: "编辑资源库" });
    await user.clear(await within(card).findByLabelText("名称 *"));
    await user.type(within(card).getByLabelText("名称 *"), "Renamed by me");
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "保存并激活" }));
    expect(await within(card).findByText("保存结果待核对")).toBeVisible();
    expect(puts).toHaveLength(1);
    // The pending card presents the submitted values without accepting a new
    // candidate that only a later read could make savable.
    await user.click(within(card).getByRole("button", { name: "1 基本信息" }));
    expect(within(card).getByLabelText("名称 *")).toBeDisabled();

    // Closing does not drop the unconfirmed submission or resend it.
    await user.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编辑资源库" })).toBeNull(),
    );
    expect(puts).toHaveLength(1);
    await user.click(
      screen.getByRole("button", { name: "资源库操作 资源库A" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑资源库" }),
    );
    const reopened = await screen.findByRole("dialog", { name: "编辑资源库" });
    // The retained candidate is shown again, and reopening read no projection.
    expect(await within(reopened).findByLabelText("名称 *")).toHaveValue(
      "Renamed by me",
    );
    expect(within(reopened).getByLabelText("名称 *")).toBeDisabled();
    expect(within(reopened).getByText("保存结果待核对")).toBeVisible();
    expect(editReads).toBe(1);
    expect(puts).toHaveLength(1);

    // A failed verification keeps both the input and the pending state.
    await user.click(
      within(reopened).getByRole("button", { name: "核对当前配置" }),
    );
    expect(await within(reopened).findByText(/无法核对当前配置/)).toBeVisible();
    expect(within(reopened).getByText("保存结果待核对")).toBeVisible();
    expect(within(reopened).getByLabelText("名称 *")).toBeDisabled();
    // The retained input is still the operator's, and Save stays gated.
    await user.click(within(reopened).getByRole("button", { name: "下一步" }));
    await user.click(within(reopened).getByRole("button", { name: "下一步" }));
    expect(
      within(reopened).getByRole("button", { name: "保存并激活" }),
    ).toBeDisabled();

    // A successful verification states the current values and pairs the
    // retained candidate with that freshly read Active identity.
    await user.click(
      within(reopened).getByRole("button", { name: "核对当前配置" }),
    );
    expect(
      await within(reopened).findByText(
        /已核对当前 Active：名称“Renamed by peer”/,
      ),
    ).toBeVisible();
    expect(
      within(reopened).getByRole("button", { name: "保存并激活" }),
    ).toBeEnabled();
    expect(puts).toHaveLength(1);
    // The read proved a different Active, so editing is restored for the
    // explicit Save that uses the freshly read identity.
    await user.click(
      within(reopened).getByRole("button", { name: "1 基本信息" }),
    );
    const name = within(reopened).getByLabelText("名称 *");
    expect(name).toBeEnabled();
    await user.clear(name);
    await user.type(name, "Renamed after verify");
    await user.click(within(reopened).getByRole("button", { name: "下一步" }));
    await user.click(within(reopened).getByRole("button", { name: "下一步" }));
    await user.click(
      within(reopened).getByRole("button", { name: "保存并激活" }),
    );
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({
      resourceLibraryId: "lib-a",
      name: "Renamed after verify",
      expectedRevisionId: "active-2",
      expectedVersion: 2,
      expectedDigest: "digest-2",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编辑资源库" })).toBeNull(),
    );
  });

  it("reads the winning Active after a version conflict and saves only on explicit intent", async () => {
    const user = userEvent.setup();
    const puts: Record<string, unknown>[] = [];
    let editReads = 0;
    vi.stubGlobal(
      "fetch",
      stripFetchMock({
        status: activeStatus([libraryItem("lib-a", "local-1")]),
        onSave: (body) => {
          puts.push(body);
          if (puts.length === 1) {
            return jsonResponse(
              {
                error: {
                  code: "configuration_version_conflict",
                  message: "private version diagnostic",
                  details: {
                    durableState: "active_winner_preserved",
                    candidateState: "not_published",
                  },
                },
              },
              409,
            );
          }
          return jsonResponse({
            resourceLibrary: {
              id: "lib-a",
              name: "My explicit name",
              enabled: true,
              storageId: "local-1",
              storagePath: "lib-a",
            },
            active: { status: "active", revisionId: "active-3" },
            sideEffects: "configuration_only",
          });
        },
        onEdit: () => {
          editReads += 1;
          return jsonResponse(
            editReads === 1
              ? editProjection("资源库A", "active-1", 1)
              : editProjection("Peer name", "active-2", 2),
          );
        },
      }),
    );
    authStore.setToken("test-token");
    renderWithProviders(<StorageFilesPage />);

    await screen.findByText("notes.txt");
    await user.click(
      screen.getByRole("button", { name: "资源库操作 资源库A" }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "编辑资源库" }),
    );
    const card = await screen.findByRole("dialog", { name: "编辑资源库" });
    await user.clear(await within(card).findByLabelText("名称 *"));
    await user.type(within(card).getByLabelText("名称 *"), "My explicit name");
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "保存并激活" }));

    expect(
      await within(card).findByText("Active 已被其他变更替换"),
    ).toBeVisible();
    expect(within(card).getByText(/当前获胜的 Active 仍为权威/)).toBeVisible();
    expect(
      within(card).getByRole("button", { name: "保存并激活" }),
    ).toBeDisabled();
    // The local intent is retained, not replaced by the winning values.
    expect(within(card).getByText("My explicit name")).toBeVisible();
    await user.click(within(card).getByRole("button", { name: "1 基本信息" }));
    expect(within(card).getByLabelText("名称 *")).toBeDisabled();

    await user.click(
      within(card).getByRole("button", { name: "核对当前配置" }),
    );
    expect(
      await within(card).findByText(/已核对当前 Active：名称“Peer name”/),
    ).toBeVisible();
    // The proven competition restores editing and the freshly read Active is
    // the explicit Save's fence.
    expect(within(card).getByLabelText("名称 *")).toBeEnabled();
    expect(puts).toHaveLength(1);
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "下一步" }));
    await user.click(within(card).getByRole("button", { name: "保存并激活" }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toMatchObject({
      resourceLibraryId: "lib-a",
      name: "My explicit name",
      expectedRevisionId: "active-2",
      expectedVersion: 2,
      expectedDigest: "digest-2",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "编辑资源库" })).toBeNull(),
    );
  });
});

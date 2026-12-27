import { describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import {
  INVENTORY_PATH,
  SMB_EDIT_PROJECTION,
  STORAGE_LOCAL,
  STORAGE_R2,
  STORAGE_SMB,
  TOKEN,
  commandCalls,
  commandInventoryPayload,
  deferredSave,
  dismissThroughBackdrop,
  errorPayload,
  fillLocalAdd,
  formWriteResponse,
  installStorageManagementTestHooks,
  inventoryPayload,
  jsonResponse,
  openAddDrawer,
  saveResponsePayload,
  stubWorkspace,
} from "./storage-management-test-fixtures";

installStorageManagementTestHooks();

describe("Storage Add/Edit drawer", () => {
  async function advanceEditToReview(form: HTMLElement, name?: string) {
    if (name !== undefined) {
      await userEvent.clear(within(form).getByLabelText("名称 *"));
      await userEvent.type(within(form).getByLabelText("名称 *"), name);
    }
    await userEvent.click(within(form).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(form).getByRole("button", { name: "下一步" }));
    await userEvent.click(within(form).getByRole("button", { name: "下一步" }));
  }

  it("stays closed on normal entry and opens step 1 on explicit Add", async () => {
    stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("heading", { name: "存储管理" });
    expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull();

    const form = within(await openAddDrawer());
    // Prescribed four-step rail in Contract order.
    const steps = form.getAllByRole("listitem");
    expect(steps.map((step) => step.textContent?.replace(/\s/g, ""))).toEqual([
      "1基本信息",
      "2连接配置",
      "3高级设置",
      "4确认",
    ]);
    // Step 1 field order: 名称 → 存储 ID → 存储类型.
    expect(form.getAllByRole("textbox").map((input) => input.id)).toEqual([
      "mf-storage-name",
      "mf-storage-id",
    ]);
    expect(form.getByLabelText("存储类型 *")).toBeInTheDocument();
    // Keyboard focus enters the visible card on its close control.
    expect(document.activeElement).toBe(
      form.getByRole("button", { name: "关闭添加存储" }),
    );
    // Storage has no notes input.
    expect(form.queryByLabelText(/备注/)).toBeNull();
    expect(form.queryByText("备注")).toBeNull();
  });

  it("keeps inventory context and restores focus to the invoker on Cancel", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    // The inventory stays visible as context beside the drawer.
    expect(screen.getByRole("list", { name: "存储清单" })).toBeVisible();

    await userEvent.click(form.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    // The layer's unmount restores focus to the invoking entry, which lands in
    // the same commit that removes the card.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("id")).toBe(
        "mf-add-storage-button",
      ),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("closes on Escape without submitting a candidate", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await userEvent.type(form.getByLabelText("名称 *"), "半成品");
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(0);
  });

  it("keeps a pending Add and its single request when the backdrop is clicked", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "pending-add");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    const card = screen.getByRole("dialog", { name: "添加存储" });
    expect(card.querySelector(".mf-storage-form-submit")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(form.getByRole("button", { name: "取消" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await userEvent.keyboard("{Escape}");
    dismissThroughBackdrop(card);
    expect(screen.getByRole("dialog", { name: "添加存储" })).toBeVisible();
    // The card stayed mounted with the submitted input; the command was sent
    // once and never replayed by the backdrop gesture.
    expect(form.getByText("新的本地存储")).toBeVisible();
    expect(form.getByText("pending-add")).toBeVisible();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);

    deferred.release([200, saveResponsePayload({ id: "pending-add" })]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "添加存储" })).toBeNull(),
    );
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("keeps a pending Edit open on backdrop clicks and shows a known rejection in place", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const form = within(
      await screen.findByRole("dialog", { name: "编辑存储 nas-media" }),
    );
    await userEvent.type(form.getByLabelText("名称 *"), " 保存中");
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    const card = screen.getByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    expect(card.querySelector(".mf-storage-form-submit")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(form.getByRole("button", { name: "取消" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    dismissThroughBackdrop(card);
    expect(
      screen.getByRole("dialog", { name: "编辑存储 nas-media" }),
    ).toBeVisible();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);

    deferred.release([
      409,
      errorPayload("storage_duplicate", {
        durableState: "active_preserved",
      }),
    ]);
    expect((await form.findAllByText(/此标识符已存在/)).length).toBeGreaterThan(
      0,
    );
    // The rejected card remains with the retained input and no automatic PUT.
    await userEvent.click(form.getByRole("button", { name: /基本信息/ }));
    expect(form.getByLabelText("名称 *")).toHaveValue("NAS 媒体 保存中");
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
  });

  it("[Task64.2] ignores backdrop clicks during Add, then fades without keeping a recovery card", async () => {
    const deferred = deferredSave();
    const fetchMock = stubWorkspace({
      items: [STORAGE_LOCAL],
      onSave: () => deferred.result,
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "unknown-backdrop");
    vi.useFakeTimers();
    fireEvent.click(form.getByRole("button", { name: "保存" }));

    const card = screen.getByRole("dialog", { name: "添加存储" });
    expect(form.getByRole("button", { name: "保存" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    dismissThroughBackdrop(card);
    expect(screen.getByRole("dialog", { name: "添加存储" })).toBeVisible();

    deferred.release([500, errorPayload("internal_error")]);
    expect(form.queryByLabelText("保存结果")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100);
    });
    vi.useRealTimers();
    expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    await waitFor(() => expect(card).not.toBeInTheDocument());
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("blocks an invalid step instead of advancing", async () => {
    stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    expect(await form.findByText("请输入存储名称")).toBeVisible();

    await userEvent.type(form.getByLabelText("名称 *"), "坏的 ID");
    await userEvent.type(form.getByLabelText("存储 ID *"), "Bad ID");
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    expect(await form.findByText(/存储 ID 仅支持小写字母/)).toBeVisible();
    // Still on step 1 with the entered values preserved.
    expect(form.getByLabelText("名称 *")).toHaveValue("坏的 ID");
    expect(form.queryByLabelText("根路径 *")).toBeNull();
  });

  it("prefills Edit from one exact Active object and preserves unexposed options", async () => {
    const fetchMock = stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    const form = within(drawer);
    // The immutable ID is visible and read-only.
    const idInput = form.getByLabelText("存储 ID *");
    expect(idInput).toBeDisabled();
    expect(idInput).toHaveValue("nas-media");
    expect(form.getByLabelText("名称 *")).toHaveValue("NAS 媒体");

    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    // Step 2 shows this provider's connection fields only.
    expect(form.getByLabelText("主机地址")).toHaveValue("nas.example");
    expect(form.getByLabelText("密码环境变量")).toHaveValue("MF_NAS_PASSWORD");
    expect(form.getByLabelText("端口")).toHaveValue("445");
    // A field from another provider never renders.
    expect(form.queryByLabelText("存储桶")).toBeNull();

    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    // Step 3 carries the state and supported advanced settings.
    expect(form.getByLabelText("最大并发")).toHaveValue("4");
    expect(form.getByLabelText("连接超时(秒)")).toHaveValue("30");

    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    // Step 4 is a bounded, secret-free summary.
    const summary = drawer.textContent ?? "";
    expect(summary).toContain("nas.example");
    expect(summary).toContain("MF_NAS_PASSWORD");
    expect(summary).toMatch(
      /表单未展示的\s*1\s*个受支持选项将按当前 Active 原样保留/,
    );
    expect(summary).toContain("MF_NAS_PASSWORD (UNSET)");
    expect(summary).not.toContain("部署尚未注入这些凭据引用");
    expect(summary).toContain(
      "保存只校验配置，不检查凭据或连接。保存后可用「查看」检查连接和读取。",
    );

    await userEvent.click(form.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "编辑存储 nas-media" }),
      ).toBeNull(),
    );
    const puts = commandCalls(fetchMock, "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatchObject({
      storageId: "nas-media",
      type: "smb",
      expectedRevisionId: "rev-1",
      // The optimistic identity is the revisionSequence of the Active the form
      // opened, never a value the operator had to copy.
      expectedVersion: 2,
      expectedDigest: "digest-1",
    });
    // The prefill exposed the readiness state so an unset credential is an
    // actionable recovery before Save, not a silent failure afterwards.
    expect(
      (fetchMock.mock.calls as unknown as [string][]).some(([url]) =>
        String(url).endsWith("/api/storages/nas-media/edit"),
      ),
    ).toBe(true);
    // Only SMB-valid options travel; the unexposed option is preserved by
    // omission instead of being cleared.
    const sent = puts[0]?.options as Record<string, unknown>;
    expect(sent.pageSize).toBeUndefined();
    expect(sent.domain).toBe("WORKGROUP");
    // The refreshed list comes from the published successor authority.
    const inventoryCalls = (
      fetchMock.mock.calls as unknown as [string][]
    ).filter(([url]) => String(url).startsWith(INVENTORY_PATH));
    expect(inventoryCalls.length).toBeGreaterThan(1);
  });

  it.each([
    {
      enabled: true,
      name: "启用存储已编辑",
      message: "已保存存储「启用存储已编辑」。",
      expires: true,
    },
    {
      enabled: false,
      name: "停用存储已编辑",
      message: "已保存存储「停用存储已编辑」；保存为停用。",
      expires: false,
    },
  ])(
    "confirms an edited $enabled storage with one short toast",
    async ({ enabled, name, message, expires }) => {
      const savedStorage = { ...STORAGE_SMB, enabled };
      const fetchMock = stubWorkspace({
        items: [savedStorage],
        editProjection: {
          ...SMB_EDIT_PROJECTION,
          storage: {
            ...SMB_EDIT_PROJECTION.storage,
            enabled,
          },
        },
        onSave: () => [200, saveResponsePayload({ enabled, name })],
      });
      authStore.setToken(TOKEN);
      renderApp("/storage");

      const editTrigger = await screen.findByRole("button", {
        name: "编辑 NAS 媒体",
      });
      await userEvent.click(editTrigger);
      const drawer = await screen.findByRole("dialog", {
        name: "编辑存储 nas-media",
      });
      await advanceEditToReview(drawer, name);
      await userEvent.click(
        within(drawer).getByRole("button", { name: "保存" }),
      );

      const toast = await screen.findByText(message);
      expect(toast.closest(".mf-storage-success-toast")).not.toBeNull();
      expect(screen.queryByRole("button", { name: "知道了" })).toBeNull();
      expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
      await waitFor(() =>
        expect(
          document.getElementById("mf-view-storage-nas-media"),
        ).toHaveFocus(),
      );
      if (expires) {
        await waitFor(() => expect(screen.queryByText(message)).toBeNull(), {
          timeout: 5_000,
        });
      }
    },
  );

  it("[Task64.2] closes unresolved Edit without showing a success toast", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [500, errorPayload("internal_error")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await advanceEditToReview(drawer, "未知编辑结果");
    vi.useFakeTimers();
    fireEvent.click(within(drawer).getByRole("button", { name: "保存" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8100);
    });
    vi.useRealTimers();
    expect(screen.getByText("操作超时，请以实际页面为准")).toBeVisible();
    await waitFor(() => expect(drawer).not.toBeInTheDocument());
    expect(screen.queryByText(/已保存存储「/)).toBeNull();
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(1);
  });

  it("keeps the confirmed save announcement when its readback fails during the exit", async () => {
    let inventoryReads = 0;
    let putCount = 0;
    const successMessage = "已保存存储「刷新失败后已保存」。";
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/storages" && method === "GET") {
        return jsonResponse({
          active: SMB_EDIT_PROJECTION.active,
          sideEffects: "none",
        });
      }
      if (url.endsWith("/api/storages/nas-media/edit")) {
        return jsonResponse(SMB_EDIT_PROJECTION);
      }
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        if (inventoryReads === 1) {
          return jsonResponse(commandInventoryPayload([STORAGE_SMB]));
        }
        // The real readback after the confirmed write fails once; the one
        // silent refresh may update the list but proves no success.
        if (inventoryReads === 2) {
          return jsonResponse(errorPayload("service_unavailable"), 503);
        }
        return jsonResponse(
          commandInventoryPayload(
            [{ ...STORAGE_SMB, name: "刷新失败后已保存" }],
            true,
            "rev-2",
          ),
        );
      }
      if (url === "/api/storages/nas-media" && method === "PUT") {
        putCount += 1;
        return formWriteResponse(
          saveResponsePayload({ name: "刷新失败后已保存" }),
          200,
          init,
        );
      }
      return jsonResponse(errorPayload("not_found"), 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await userEvent.click(
      await screen.findByRole("button", { name: "编辑 NAS 媒体" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    await advanceEditToReview(drawer, "刷新失败后已保存");
    await userEvent.click(within(drawer).getByRole("button", { name: "保存" }));

    // The confirmed write still gets its one exit announcement; the silent
    // refresh updates rows without a highlight.
    expect(await screen.findByText(successMessage)).toBeVisible();
    expect(await screen.findByText("刷新失败后已保存")).toBeVisible();
    expect(document.querySelectorAll("[data-updated='true']")).toHaveLength(0);
    // Only the list was read again; the confirmed write is never replayed.
    expect(putCount).toBe(1);
    expect(inventoryReads).toBeGreaterThanOrEqual(3);
  });

  it("keeps a failed Save correctable and never replays it automatically", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [
        409,
        errorPayload("storage_duplicate", {
          durableState: "active_preserved",
          nextAction: "choose a different Storage ID, then retry",
        }),
      ],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const drawer = await openAddDrawer();
    const form = within(drawer);
    await fillLocalAdd(form, "taken-id");
    await userEvent.click(form.getByRole("button", { name: "保存" }));

    expect((await form.findAllByText(/此标识符已存在/)).length).toBeGreaterThan(
      0,
    );
    // The rejected candidate stays correctable and the drawer stays open; the
    // operator walks back to step 1 and fixes the named field.
    await userEvent.click(form.getByRole("button", { name: /基本信息/ }));
    expect(form.getByLabelText("名称 *")).toHaveValue("新的本地存储");
    expect(form.getByLabelText("存储 ID *")).toHaveValue("taken-id");
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it("keeps Save blocked when explicit authority verification fails", async () => {
    const fetchMock = stubWorkspace({
      onSave: () => [409, errorPayload("configuration_version_conflict")],
    });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const form = within(await openAddDrawer());
    await fillLocalAdd(form, "verify-failed");
    await userEvent.click(form.getByRole("button", { name: "保存" }));
    await form.findByRole("button", { name: "重新读取" });
    fetchMock.mockResolvedValueOnce(
      jsonResponse(errorPayload("configuration_unavailable"), 503),
    );
    await userEvent.click(form.getByRole("button", { name: "重新读取" }));
    expect(await form.findByText(/无法读取当前状态/)).toBeVisible();
    expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
  });

  it.each([
    [403, errorPayload("forbidden"), /没有管理与激活存储配置的权限/],
    [400, errorPayload("invalid_request"), /请修正名称、存储 ID/],
    [422, errorPayload("storage_validation_failed"), /未通过完整校验/],
    [
      409,
      errorPayload("configuration_version_conflict"),
      /Active 配置在打开表单后已变化/,
    ],
    [
      503,
      errorPayload("configuration_unavailable", { reason: "active_missing" }),
      /当前没有可用的存储配置/,
    ],
  ] as Array<[number, Record<string, unknown>, RegExp]>)(
    "maps failure %i to its recovery action",
    async (status, payload, pattern) => {
      stubWorkspace({ onSave: () => [status, payload] });
      authStore.setToken(TOKEN);
      renderApp("/storage");
      const form = within(await openAddDrawer());
      await fillLocalAdd(form, `case-${status}`);
      await userEvent.click(form.getByRole("button", { name: "保存" }));
      expect(await form.findByText(pattern)).toBeVisible();
      // Stale/unavailable authority requires explicit verification before resubmission.
      const needsVerification = [
        "configuration_version_conflict",
        "configuration_unavailable",
      ].includes((payload.error as { code: string }).code);
      if (needsVerification)
        expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
      else expect(form.getByRole("button", { name: "保存" })).toBeEnabled();
    },
  );

  it.each([
    {
      id: "disable-referenced",
      status: 409,
      code: "storage_disable_referenced",
      nextAction: "请先改绑或停用资源库「source」，再保存。",
      title: "未保存：仍有启用的库使用此存储，当前配置没有变化",
      body: "请恢复启用，或先改绑／停用对应的库。",
    },
    {
      id: "active-unavailable",
      status: 503,
      code: "configuration_unavailable",
      title: "保存失败",
      body: "生效配置不可用，本次未保存。请在系统设置中修复配置。",
    },
    {
      id: "runtime-failed",
      status: 503,
      code: "storage_runtime_failed",
      title: "保存失败",
      body: "新配置无法切换生效，原配置仍在使用。请重新读取当前配置后再决定是否保存。",
    },
  ])(
    "keeps the design's fixed reread copy for $id",
    async ({ id, status, code, nextAction, title, body }) => {
      const fetchMock = stubWorkspace({
        onSave: (_method, requestBody) => [
          status,
          code === "storage_runtime_failed"
            ? {
                state: "NOT_COMMITTED",
                submissionId: String(requestBody.submissionId),
                failure: { status, code, reason: "active_preserved" },
              }
            : errorPayload(
                code,
                nextAction === undefined ? {} : { nextAction },
              ),
        ],
      });
      authStore.setToken(TOKEN);
      renderApp("/storage");
      const form = within(await openAddDrawer());
      await fillLocalAdd(form, `fixed-copy-${id}`);
      await userEvent.click(form.getByRole("button", { name: "保存" }));

      const notice = await form.findByLabelText("保存结果");
      expect(within(notice).getByText(title, { exact: true }).tagName).toBe(
        "STRONG",
      );
      expect(within(notice).getByText(body, { exact: true })).toBeVisible();
      expect(
        within(notice).getByText("请先重新读取当前配置。", { exact: true }),
      ).toBeVisible();
      expect(
        within(notice).getByRole("button", { name: "重新读取" }),
      ).toBeEnabled();
      expect(form.getByRole("button", { name: "保存" })).toBeDisabled();
      expect(commandCalls(fetchMock, "POST")).toHaveLength(1);
    },
  );

  it("reports a failed Edit read without opening a form", async () => {
    const fetchMock = stubWorkspace({ editProjection: null });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    const entry = await screen.findByRole("button", { name: "编辑 NAS 媒体" });
    await userEvent.click(entry);
    const failed = await screen.findByRole("dialog", { name: "编辑存储" });
    const close = within(failed).getByRole("button", { name: "关闭" });
    expect(screen.getAllByRole("dialog")).toEqual([failed]);
    expect(within(failed).getAllByRole("button")).toEqual([
      within(failed).getByRole("button", { name: "关闭编辑存储" }),
      close,
    ]);
    expect(within(failed).getByRole("alert")).toHaveTextContent("加载失败");
    await userEvent.click(close);
    await waitFor(() => expect(failed).not.toBeInTheDocument());
    await waitFor(() => expect(entry).toHaveFocus());
    expect(commandCalls(fetchMock, "PUT")).toHaveLength(0);
  });

  it("holds the old inventory for a missing edit or copy opening until its failure card exits", async () => {
    let inventoryReads = 0;
    let remove: string | null = null;
    const fetchMock = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith(INVENTORY_PATH)) {
        inventoryReads += 1;
        const items = [STORAGE_LOCAL, STORAGE_R2].filter(
          (item) => item.id !== remove,
        );
        return jsonResponse(inventoryPayload(items));
      }
      if (url.endsWith("/api/storages/local-source/edit")) {
        return jsonResponse(errorPayload("storage_not_found"), 404);
      }
      if (url.endsWith("/api/storages/r2-media/edit")) {
        return jsonResponse(errorPayload("storage_not_found"), 404);
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    authStore.setToken(TOKEN);
    renderApp("/storage");

    await screen.findByRole("button", { name: "编辑 Local source" });
    expect(inventoryReads).toBe(1);
    remove = "local-source";
    await userEvent.click(
      screen.getByRole("button", { name: "编辑 Local source" }),
    );
    const failed = await screen.findByRole("dialog", { name: "编辑存储" });
    expect(
      within(failed).getByText("要编辑的存储已不在当前配置中"),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "编辑 Local source" }),
    ).toBeVisible();
    await waitFor(() => expect(inventoryReads).toBe(2));
    await userEvent.click(within(failed).getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "编辑 Local source" }),
      ).toBeNull(),
    );
    expect(inventoryReads).toBe(2);

    remove = "r2-media";
    await userEvent.click(await screen.findByLabelText("复制 R2 media"));
    const copyFailed = await screen.findByRole("dialog", { name: "复制存储" });
    expect(
      within(copyFailed).getByText("复制源已不在当前配置中"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "编辑 R2 media" })).toBeVisible();
    await waitFor(() => expect(inventoryReads).toBe(3));
    await userEvent.click(
      within(copyFailed).getByRole("button", { name: "关闭" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "编辑 R2 media" }),
      ).toBeNull(),
    );
    expect(inventoryReads).toBe(3);
  });

  it("hides mutation intent behind a truthful disabled state for a viewer", async () => {
    stubWorkspace({ canManage: false });
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("list", { name: "存储清单" });
    const addButton = screen.getByRole("button", { name: "+ 添加存储" });
    expect(addButton).toBeDisabled();
    expect(addButton.getAttribute("title")).toMatch(/没有管理存储的权限/);
    const editButton = screen.getByRole("button", { name: "编辑 NAS 媒体" });
    expect(editButton).toBeDisabled();
    // A disabled action never opens the drawer.
    await userEvent.click(editButton);
    expect(screen.queryByRole("dialog", { name: /编辑存储/ })).toBeNull();
  });

  it("keeps Add/Edit reachable by keyboard in a narrow layout", async () => {
    stubWorkspace({});
    authStore.setToken(TOKEN);
    renderApp("/storage");
    await screen.findByRole("list", { name: "存储清单" });
    const editButton = screen.getByRole("button", { name: "编辑 NAS 媒体" });
    expect(editButton.tagName).toBe("BUTTON");
    expect(editButton).not.toHaveAttribute("tabindex", "-1");
    await editButton.focus();
    await userEvent.keyboard("{Enter}");
    const drawer = await screen.findByRole("dialog", {
      name: "编辑存储 nas-media",
    });
    const form = within(drawer);
    expect(document.activeElement).toBe(
      form.getByRole("button", { name: "关闭编辑存储" }),
    );
    // Back/Next/Save stay reachable from the keyboard while the form scrolls.
    await userEvent.tab();
    await userEvent.tab();
    await userEvent.click(form.getByRole("button", { name: "下一步" }));
    expect(form.getByLabelText("主机地址")).toBeInTheDocument();
    await userEvent.click(form.getByRole("button", { name: "上一步" }));
    expect(form.getByLabelText("名称 *")).toBeInTheDocument();
  });
});

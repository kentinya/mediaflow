/**
 * Browser-level proof for the editable Automation list Copy card.
 *
 * Every case enters through the real list row and shares the create/edit form
 * fields, validation, preview and card shell. No POST occurs until Save, and a
 * lost response remains bound to the source, observed Active revision and
 * generated copy ID for read-only reconciliation.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { renderApp } from "../../../tests/utils";

const TOKEN = "automation-list-copy-token";
const PRINCIPAL = "list-operator";
const ACTIVE_REVISION = "revision-active-1";
const DIGEST = "a".repeat(64);
const DEFINITION_ID = "auto-task";
const COPY_ID = "auto-task-copy";
const LIST_PREFIX = "mediaflow.operations.automation-copy-intents:";
const AS_ACTIVE_VERSION = 2;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: Record<string, unknown> | null;
}

function recordingFetch(
  respond: (call: Call) => Response | Promise<Response> | undefined,
) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null,
      };
      calls.push(call);
      return (
        (await respond(call)) ??
        jsonResponse({ error: { code: "not_found" } }, 404)
      );
    }),
  );
  return calls;
}

function action(overrides: Record<string, unknown> = {}) {
  return {
    available: true,
    reason: null,
    method: "POST",
    path: null,
    requiresConfirmation: false,
    sideEffects: "none",
    durableOutcome: null,
    nextAction: null,
    ...overrides,
  };
}

function definitionDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const id = typeof overrides.id === "string" ? overrides.id : DEFINITION_ID;
  return {
    id,
    name: "Nightly automation",
    enabled: false,
    resourceLibraryId: "source",
    mode: "automatic-organization",
    intervalSeconds: 3600,
    itemLimit: 12,
    sourceScope: null,
    definitionState: "active",
    occurrenceState: {
      enabled: false,
      nextRunAt: null,
      lastOccurrenceAt: null,
      lastJobId: null,
      lastOutcome: null,
      lastReason: null,
      nextAction: null,
      lastTaskId: null,
      lastFailureCategory: null,
    },
    unattendedExecutionGrant: {
      status: "none",
      active: false,
      grantId: null,
      definitionId: id,
      definitionChangedSinceGrant: false,
      nextAction: "review the exact definition bounds and explicitly grant",
    },
    activeConfiguration: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: AS_ACTIVE_VERSION,
      status: "active",
    },
    actions: {
      detail: action({
        method: "GET",
        path: `/api/operations/automation/task-definitions/${id}`,
      }),
      occurrences: action({
        method: "GET",
        path: `/api/operations/automation/task-definitions/${id}/occurrences`,
      }),
      runOnce: action({
        method: "POST",
        path: `/api/operations/automation/task-definitions/${id}/run-once`,
      }),
      grantState: action({
        method: "GET",
        path: `/api/automation/task-definitions/${id}/grant-state`,
      }),
      grant: action({
        path: `/api/automation/task-definitions/${id}/grant`,
        requiresConfirmation: true,
      }),
      revoke: action({
        path: `/api/automation/task-definitions/${id}/revoke`,
      }),
      copy: action({
        method: "POST",
        path: `/api/automation/task-definitions/${id}/copy`,
      }),
    },
    ...overrides,
  };
}

function metricsDocument(): Record<string, unknown> {
  return {
    available: false,
    scope: "full_authorized_population",
    basis: "each original admitted run counted once",
    timezone: "UTC",
    cronTimezoneNote: "Cron definition timezones stay separate",
    evaluatedAt: "2026-03-15T20:00:00+00:00",
    monthToDateAdmitted: null,
    previousPeriodAdmitted: null,
    comparisonAvailable: false,
    denominatorStatement: "no comparable data",
    successRate: null,
    completedCount: null,
    evaluatedCount: null,
    monthToDateTerminal: null,
    monthToDateActive: null,
    monthToDateUnavailable: null,
    monthToDateNoWork: null,
    monthToDateFailed: null,
    monthToDateCancelled: null,
    monthToDateUncertain: null,
    inventory: {
      published: 1,
      enabled: 0,
      total: 1,
      basis: "exact_current_active",
      scope: "full_authorized_population",
    },
    noWorkStatement: "no work is not organizing success",
    nextAction: "publish an automation task",
    windows: null,
  };
}

function listDocument(
  items: Array<Record<string, unknown>> = [definitionDocument()],
): Record<string, unknown> {
  return {
    activeConfiguration: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: AS_ACTIVE_VERSION,
      status: "active",
    },
    items,
    total: items.length,
    truncated: false,
    metrics: metricsDocument(),
    inventoryCounts: {
      published: items.length,
      enabled: 0,
      total: items.length,
      basis: "exact_current_active",
      scope: "full_authorized_population",
    },
    latestAdmittedRuns: {},
    query: {
      q: null,
      enabled: null,
      library: null,
      sort: "name",
      direction: "asc",
      limit: 20,
      scope: "full_authorized_population",
    },
    itemsTruncatedByCap: false,
    next_cursor: null,
    previous_cursor: null,
    resourceLibraryOptions: [{ id: "source", name: "Source", enabled: true }],
    actions: {
      create: action({
        method: "POST",
        path: "/api/automation/task-definitions",
      }),
    },
  };
}

function formAuthority(overrides: Record<string, unknown> = {}) {
  return {
    active: {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: AS_ACTIVE_VERSION,
      status: "active",
      digest: DIGEST,
    },
    sideEffects: "none",
    fields: [
      "id",
      "name",
      "enabled",
      "resourceLibraryId",
      "mode",
      "itemLimit",
      "intervalSeconds",
      "cron",
      "timezone",
    ],
    defaults: {},
    resourceLibraries: [
      {
        id: "source",
        name: "Source",
        enabled: true,
        storageId: "source-storage",
        storagePath: "Media",
      },
    ],
    enums: {
      modes: ["automatic-organization"],
      scheduleTypes: ["interval", "cron"],
    },
    limits: {
      id: 64,
      name: 120,
      sourceScope: 1024,
      timezone: 64,
      itemLimit: { minimum: 1, maximum: 10000 },
      intervalSeconds: { minimum: 1, maximum: 31536000 },
    },
    actions: {
      create: true,
      edit: true,
      copy: true,
      toggle: true,
      remove: true,
      enable: true,
      createEnabled: true,
    },
    actionReasons: { enable: null, createEnabled: null },
    ...overrides,
  };
}

function copyCandidate(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    definition: {
      ...definitionDocument({
        id: COPY_ID,
        name: "Nightly automation（副本）",
      }),
      ...overrides,
    },
    source: { id: DEFINITION_ID, name: "Nightly automation" },
    sourceState: "active",
    active: formAuthority().active,
    sideEffects: "none",
    nextAction: "review the copy candidate and save once",
  };
}

function copyPublication(
  copy: Record<string, unknown> = definitionDocument({
    id: COPY_ID,
    name: "Nightly automation（副本）",
  }),
) {
  return {
    action: "copy",
    definition: copy,
    removed: null,
    active: {
      revisionId: "revision-active-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "b".repeat(64),
    },
    sideEffects: "configuration_only",
  };
}

function copyIntentDocument(overrides: Record<string, unknown> = {}) {
  return {
    definitionId: DEFINITION_ID,
    sourcePresent: true,
    committed: false,
    committedDefinitionId: null,
    lastObserved: null,
    observedCommands: 0,
    evidenceComplete: true,
    active: formAuthority().active,
    sideEffects: "none",
    nextAction: "no pending copy command was observed for this definition",
    ...overrides,
  };
}

function principalResponse(): Response {
  return jsonResponse({ principal_id: PRINCIPAL });
}

function baseResponder(list: Record<string, unknown> = listDocument()) {
  return (call: Call): Response | undefined => {
    if (call.url === "/api/auth/principal") return principalResponse();
    if (
      call.url === "/api/operations/automation/definitions" &&
      call.method === "GET"
    ) {
      return jsonResponse(formAuthority());
    }
    if (call.url.endsWith(`/definitions/${DEFINITION_ID}/copy-candidate`)) {
      return jsonResponse(copyCandidate());
    }
    if (call.url.endsWith("/schedule-preview")) {
      return jsonResponse({
        scheduleType: "interval",
        timezone: null,
        intervalSeconds: 3600,
        cron: null,
        upcoming: [{ at: "2026-03-15T21:00:00+00:00" }],
        notes: [],
        zeroMutation: true,
        sideEffects: "none",
      });
    }
    if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
      return jsonResponse(list);
    }
    return undefined;
  };
}

async function renderConnected() {
  authStore.setToken(TOKEN);
  const { router } = renderApp("/operations/automation");
  const table = await screen.findByRole("table", { name: "自动化任务" });
  return { table: within(table), router };
}

function sourceRow(table: ReturnType<typeof within>) {
  return within(table.getByRole("row", { name: /Nightly automation/ }));
}

async function openCopyCard(
  user: ReturnType<typeof userEvent.setup>,
  table: ReturnType<typeof within>,
) {
  await user.click(sourceRow(table).getByRole("button", { name: "复制" }));
  const dialog = await screen.findByRole("dialog", { name: "复制自动化任务" });
  await within(dialog).findByDisplayValue("Nightly automation（副本）");
  return dialog;
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Automation list Copy", () => {
  it("opens the shared form and writes nothing when cancelled", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) => baseResponder()(call));
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);

    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toBe(false);
    expect(
      within(dialog).getByRole("switch", { name: "启用定时计划" }),
    ).toBeDisabled();
    expect(
      within(dialog).queryByRole("heading", { name: "基本信息与来源" }),
    ).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "复制自动化任务" }),
      ).toBeNull(),
    );
    expect(
      calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toBe(false);
    expect(
      sourceRow(table).getByRole("button", { name: "复制" }),
    ).toHaveFocus();
  });

  it("publishes one edited and disabled copy only from Save", async () => {
    const user = userEvent.setup();
    const editedCopy = {
      ...definitionDocument({ id: COPY_ID, name: "Edited copy", itemLimit: 7 }),
      ...(copyCandidate().definition as Record<string, unknown>),
      id: COPY_ID,
      name: "Edited copy",
      itemLimit: 7,
      enabled: false,
    };
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        return jsonResponse(copyPublication(editedCopy));
      }
      if (call.url.includes("cursor=page-2")) {
        return jsonResponse({
          ...listDocument([editedCopy]),
          total: 2,
          previous_cursor: "page-1",
        });
      }
      return baseResponder({
        ...listDocument(),
        total: 2,
        truncated: true,
        next_cursor: "page-2",
      })(call);
    });
    const { table, router } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    const name = within(dialog).getByLabelText(/任务名称/);
    await user.clear(name);
    await user.type(name, "Edited copy");
    const limit = within(dialog).getByLabelText(/处理上限/);
    await user.clear(limit);
    await user.type(limit, "7");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        calls.filter(
          (call) =>
            call.method === "POST" &&
            call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
        ),
      ).toHaveLength(1),
    );
    const post = calls.find(
      (call) =>
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
    );
    expect(post?.body).toMatchObject({
      expectedRevisionId: ACTIVE_REVISION,
      expectedVersion: AS_ACTIVE_VERSION,
      expectedDigest: DIGEST,
      object: {
        id: COPY_ID,
        name: "Edited copy",
        enabled: false,
        itemLimit: 7,
      },
    });
    // The copy is on the next page. Its absence from the original page must
    // not persist as a toast claim when the operator turns the page.
    expect(
      await screen.findByText(
        /已保存停用副本「Edited copy」；来源任务和运行授权保持不变。/,
      ),
    ).toBeVisible();
    expect(
      await screen.findByText(/本页未显示该任务，可翻页查看/),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "下一页" }));
    expect(
      await screen.findByText("Edited copy", { exact: true }),
    ).toBeVisible();
    expect(screen.queryByText(/本页未显示该任务/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "编辑副本" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/operations/automation/lifecycle/${COPY_ID}`,
      ),
    );
  });

  it("keeps the submitted copy form while Save is in flight", async () => {
    const user = userEvent.setup();
    let completeCopy: ((response: Response) => void) | undefined;
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        return new Promise<Response>((resolve) => {
          completeCopy = resolve;
        });
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    const name = within(dialog).getByLabelText(/任务名称/);
    const form = dialog.querySelector("form");
    expect(form).not.toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(completeCopy).toBeDefined());
    // Same form, same words: the in-flight request is not yet an unknown
    // result and must not replace the card with a reconciliation block.
    expect(dialog.querySelector("form")).toBe(form);
    expect(within(dialog).getByLabelText(/任务名称/)).toBe(name);
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
    expect(within(dialog).queryByText("复制结果待核对")).toBeNull();
    expect(within(dialog).queryByText("正在保存…")).toBeNull();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);

    completeCopy?.(jsonResponse({ error: { code: "unavailable" } }, 503));
    // Only after the response ends unknown does the read-only reconciliation
    // entry appear. It floats over the pinned footer; the submitted form keeps
    // its exact node and the primary action stays closed for a repeat command.
    expect(await within(dialog).findByText("复制结果待核对")).toBeVisible();
    expect(dialog.querySelector("form")).toBe(form);
    expect(within(dialog).getByLabelText(/任务名称/)).toBe(name);
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "核对复制结果" }),
    ).toBeVisible();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("keeps a lost response pending and reconciles the exact submitted candidate", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`)
      ) {
        return jsonResponse(
          copyIntentDocument({
            committed: true,
            committedDefinitionId: COPY_ID,
            committedName: "Frozen tab copy",
            currentDefinitionState: "current",
            currentDefinition: {
              id: COPY_ID,
              name: "Frozen tab copy",
              enabled: false,
            },
            observedCommands: 1,
            lastObserved: {
              auditId: "audit-copy-1",
              action: "copy",
              occurredAt: "2026-03-15T20:00:00+00:00",
              candidateId: COPY_ID,
              published: true,
            },
          }),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("复制结果待核对")).toBeVisible();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toHaveLength(1);

    const stored = JSON.parse(
      String(
        window.sessionStorage.getItem(
          `${LIST_PREFIX}${principalIdStorageSegment(PRINCIPAL)}:${DEFINITION_ID}`,
        ),
      ),
    ) as { candidateId: string; requestId: string };
    expect(stored.candidateId).toBe(COPY_ID);
    expect(stored.requestId).toMatch(/^copy-[0-9a-f]{32}$/);
    await user.click(
      within(dialog).getByRole("button", { name: "核对复制结果" }),
    );
    expect(
      await screen.findByRole("button", { name: "编辑副本" }),
    ).toBeVisible();
    expect(
      screen.getByText(/当前保存状态与本次发布一致，来源任务保持不变。/),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", {
        name: /本次复制已发布，副本之后已变更|本次复制已发布，副本当前已移除/,
      }),
    ).toBeNull();
    const reconcile = calls.find(
      (call) =>
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`),
    );
    expect(reconcile?.url).toContain(`candidateId=${COPY_ID}`);
    expect(reconcile?.url).toContain(`requestId=${stored.requestId}`);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toHaveLength(1);
    expect(
      window.sessionStorage.getItem(
        `${LIST_PREFIX}${principalIdStorageSegment(PRINCIPAL)}:${DEFINITION_ID}`,
      ),
    ).toBeNull();
  });

  it("reports a later renamed and enabled copy separately from the committed result", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`)
      ) {
        return jsonResponse(
          copyIntentDocument({
            committed: true,
            committedDefinitionId: COPY_ID,
            committedName: "Frozen tab copy",
            currentDefinitionState: "modified",
            currentDefinition: {
              id: COPY_ID,
              name: "Enabled renamed copy",
              enabled: true,
            },
            observedCommands: 1,
            lastObserved: {
              auditId: "audit-copy-modified",
              action: "copy",
              occurredAt: "2026-03-15T20:00:00+00:00",
              candidateId: COPY_ID,
              published: true,
            },
          }),
        );
      }
      return baseResponder()(call);
    });
    const { table, router } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("复制结果待核对")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "关闭" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "复制自动化任务" }),
      ).toBeNull(),
    );

    await user.click(
      sourceRow(table).getByRole("button", { name: "核对复制结果" }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "GET" &&
            call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        window.sessionStorage.getItem(
          `${LIST_PREFIX}${principalIdStorageSegment(PRINCIPAL)}:${DEFINITION_ID}`,
        ),
      ).toBeNull(),
    );
    expect(
      await screen.findByText(
        "已从持久证据确认本次复制发布了停用副本「Frozen tab copy」。",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        "该副本之后已被修改，当前名称为「Enabled renamed copy」，当前已启用。",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        "系统不会重新发布这次复制。请编辑当前副本核对后再决定。",
      ),
    ).toBeVisible();
    expect(document.querySelector(".mf-automation-success-toast")).toBeNull();
    const edit = screen.getByRole("button", { name: "编辑当前副本" });
    expect(edit).toBeVisible();
    await user.click(edit);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/operations/automation/lifecycle/${COPY_ID}`,
      ),
    );
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toHaveLength(1);
  });

  it.each([
    [
      "absent",
      "该副本当前已不在生效配置中（可能已被移除）。",
      "系统不会重新发布这次复制。请刷新任务列表核对当前状态。",
    ],
    [
      "unreadable",
      "当前保存状态暂时无法读取。",
      "系统不会重新发布这次复制。请刷新任务列表核对后再决定下一步。",
    ],
  ] as const)(
    "keeps a committed copy's %s current state visible without an edit entry",
    async (currentDefinitionState, currentStateText, nextStateText) => {
      const user = userEvent.setup();
      const calls = recordingFetch((call) => {
        if (
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
        ) {
          return jsonResponse({ error: { code: "unavailable" } }, 503);
        }
        if (
          call.method === "GET" &&
          call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`)
        ) {
          return jsonResponse(
            copyIntentDocument({
              committed: true,
              committedDefinitionId: COPY_ID,
              committedName: "Frozen tab copy",
              currentDefinitionState,
              currentDefinition: null,
              observedCommands: 1,
              lastObserved: {
                auditId: `audit-copy-${currentDefinitionState}`,
                action: "copy",
                occurredAt: "2026-03-15T20:00:00+00:00",
                candidateId: COPY_ID,
                published: true,
              },
            }),
          );
        }
        return baseResponder()(call);
      });
      const { table } = await renderConnected();
      const dialog = await openCopyCard(user, table);
      await user.click(within(dialog).getByRole("button", { name: "保存" }));
      expect(await within(dialog).findByText("复制结果待核对")).toBeVisible();
      await user.click(within(dialog).getByRole("button", { name: "关闭" }));
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "复制自动化任务" }),
        ).toBeNull(),
      );

      await user.click(
        sourceRow(table).getByRole("button", { name: "核对复制结果" }),
      );
      await waitFor(() =>
        expect(
          calls.some(
            (call) =>
              call.method === "GET" &&
              call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`),
          ),
        ).toBe(true),
      );
      expect(
        await screen.findByText(
          "已从持久证据确认本次复制发布了停用副本「Frozen tab copy」。",
        ),
      ).toBeVisible();
      expect(screen.getByText(currentStateText)).toBeVisible();
      expect(screen.getByText(nextStateText)).toBeVisible();
      expect(document.querySelector(".mf-automation-success-toast")).toBeNull();
      expect(screen.queryByRole("button", { name: "编辑当前副本" })).toBeNull();
      expect(
        calls.filter(
          (call) =>
            call.method === "POST" &&
            call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
        ),
      ).toHaveLength(1);
    },
  );

  it("keeps an empty first reconciliation pending until the original request commits", async () => {
    const user = userEvent.setup();
    let copyIntentReads = 0;
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        return jsonResponse({ error: { code: "unavailable" } }, 503);
      }
      if (
        call.method === "GET" &&
        call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`)
      ) {
        copyIntentReads += 1;
        return copyIntentReads === 1
          ? jsonResponse(copyIntentDocument())
          : jsonResponse(
              copyIntentDocument({
                committed: true,
                committedDefinitionId: COPY_ID,
                committedName: "Frozen tab copy",
                currentDefinitionState: "current",
                currentDefinition: {
                  id: COPY_ID,
                  name: "Frozen tab copy",
                  enabled: false,
                },
                observedCommands: 1,
                lastObserved: {
                  auditId: "audit-copy-late",
                  action: "copy",
                  occurredAt: "2026-03-15T20:00:00+00:00",
                  candidateId: COPY_ID,
                  published: true,
                },
              }),
            );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("复制结果待核对")).toBeVisible();
    await user.click(
      within(dialog).getByRole("button", { name: "核对复制结果" }),
    );
    expect(
      await within(dialog).findByText(/本次核对还没有看到原提交记录/),
    ).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toHaveLength(1);

    await user.click(
      within(dialog).getByRole("button", { name: "核对复制结果" }),
    );
    expect(await screen.findByText(/Frozen tab copy/)).toBeVisible();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toHaveLength(1);
  });

  it("refreshes the same list page after a concurrent refusal", async () => {
    const user = userEvent.setup();
    const savedRevision = {
      revisionId: "revision-active-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "b".repeat(64),
    };
    let concurrentLimit = 5;
    let copyAttempts = 0;
    let listReads = 0;
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        copyAttempts += 1;
        concurrentLimit = 9;
        return jsonResponse(
          { error: { code: "configuration_version_conflict" } },
          409,
        );
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/automation/definitions"
      ) {
        return jsonResponse(
          formAuthority({
            active:
              concurrentLimit === 9 ? savedRevision : formAuthority().active,
          }),
        );
      }
      if (call.url.endsWith(`/definitions/${DEFINITION_ID}/copy-candidate`)) {
        const base = copyCandidate();
        return jsonResponse(
          concurrentLimit === 9
            ? {
                ...base,
                definition: {
                  ...(base.definition as Record<string, unknown>),
                  itemLimit: 9,
                },
                active: savedRevision,
              }
            : base,
        );
      }
      if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
        listReads += 1;
        return jsonResponse(
          listDocument([definitionDocument({ itemLimit: concurrentLimit })]),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("复制未生效")).toBeVisible();
    // The refused card keeps the values the operator submitted.
    expect(within(dialog).getByLabelText(/处理上限/)).toHaveValue("12");
    await waitFor(() => expect(listReads).toBeGreaterThan(1));
    await user.click(
      within(dialog).getByRole("button", {
        name: "关闭复制自动化任务",
      }),
    );
    await waitFor(() =>
      expect(sourceRow(table).getByRole("cell", { name: "9" })).toBeVisible(),
    );
    expect(copyAttempts).toBe(1);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toHaveLength(1);
  });

  it("reads the confirmed copy back once and reports success only in the page toast", async () => {
    const user = userEvent.setup();
    let listReads = 0;
    const copies: string[] = [];
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        copies.push(call.url);
        return jsonResponse(
          copyPublication(
            definitionDocument({ id: COPY_ID, name: "Read back" }),
          ),
        );
      }
      if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
        listReads += 1;
        return jsonResponse(
          listDocument([
            definitionDocument(),
            definitionDocument({
              id: COPY_ID,
              name: "Read back",
              itemLimit: 9,
            }),
          ]),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const readsBeforeSubmit = listReads;
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText(
        "已保存停用副本「Read back」；来源任务和运行授权保持不变。",
      ),
    ).toBeVisible();
    // The confirmed command triggers exactly one list read-back, and the new
    // row is that real result: no temporary badge, colour or row-height mark.
    await waitFor(() =>
      expect(screen.getByText("Read back", { exact: true })).toBeVisible(),
    );
    await waitFor(() => expect(listReads - readsBeforeSubmit).toBe(1));
    const copiedRow = screen
      .getByText("Read back", { exact: true })
      .closest("tr") as HTMLElement;
    expect(within(copiedRow).queryByText("刚刚复制")).toBeNull();
    expect(copiedRow.getAttribute("data-created")).toBeNull();
    expect(copies).toHaveLength(1);
  });

  it("writes the confirmed copy back after the shared card exit, not by unmounting the card", async () => {
    const user = userEvent.setup();
    const copies: string[] = [];
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        copies.push(call.url);
        return jsonResponse(
          copyPublication(
            definitionDocument({ id: COPY_ID, name: "Exit copy" }),
          ),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    // The confirmed Save leaves the way Cancel does: the submitted card plays
    // the shared exit while the primary action stays disabled and the form
    // stays mounted, then the list reads the real population back once.
    await waitFor(() =>
      expect(document.querySelector(".mf-automation-create-layer")).toHaveClass(
        "mf-automation-create-layer-exiting",
      ),
    );
    const exiting = screen.getByRole("dialog", { name: "复制自动化任务" });
    expect(
      within(exiting).getByRole("button", { name: "保存" }),
    ).toBeDisabled();
    expect(within(exiting).getByLabelText(/任务名称/)).toHaveValue(
      "Nightly automation（副本）",
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "复制自动化任务" }),
      ).toBeNull(),
    );
    expect(
      await screen.findByText(
        "已保存停用副本「Exit copy」；来源任务和运行授权保持不变。",
      ),
    ).toBeVisible();
    expect(copies).toHaveLength(1);
  });

  it("shows a proved refusal in the card without creating a persistent success", async () => {
    const user = userEvent.setup();
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        return jsonResponse(
          { error: { code: "configuration_version_conflict" } },
          409,
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("复制未生效")).toBeVisible();
    expect(
      within(dialog).getByText("当前配置已被其他操作更新，本次复制未生效。"),
    ).toBeVisible();
    expect(screen.queryByText(/已保存停用副本/)).toBeNull();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
      ),
    ).toHaveLength(1);
  });

  it("does not offer Copy when the backend denies the action", async () => {
    recordingFetch((call) => {
      if (
        call.url === "/api/operations/automation/definitions" &&
        call.method === "GET"
      ) {
        return jsonResponse(
          formAuthority({
            actions: { ...formAuthority().actions, copy: false },
          }),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    await waitFor(() =>
      expect(
        sourceRow(table).queryByRole("button", { name: "复制" }),
      ).toBeNull(),
    );
    expect(
      screen.getByText("复制暂不可用：当前身份没有配置管理或配置激活权限。"),
    ).toBeVisible();
  });
});

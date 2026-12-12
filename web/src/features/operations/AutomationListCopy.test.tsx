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

function copyWrites(calls: Call[]) {
  return calls.filter(
    (call) =>
      call.method === "POST" &&
      call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`),
  );
}

function copyReads(calls: Call[]) {
  return calls.filter(
    (call) =>
      call.method === "GET" &&
      call.url.includes(`/definitions/${DEFINITION_ID}/copy-intent?`),
  );
}

function retainedCopy() {
  const value = window.sessionStorage.getItem(
    `${LIST_PREFIX}${principalIdStorageSegment(PRINCIPAL)}:${DEFINITION_ID}`,
  );
  return value === null
    ? null
    : (JSON.parse(value) as {
        candidateId: string;
        requestId: string;
      });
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
    let published = false;
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        published = true;
        return jsonResponse(copyPublication(editedCopy));
      }
      return baseResponder(
        listDocument(
          published ? [editedCopy, definitionDocument()] : undefined,
        ),
      )(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    const name = within(dialog).getByLabelText(/任务名称/);
    await user.clear(name);
    await user.type(name, "Edited copy");
    const limit = within(dialog).getByLabelText(/处理上限/);
    await user.clear(limit);
    await user.type(limit, "7");
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" && !call.url.endsWith("/schedule-preview"),
      ),
    ).toHaveLength(0);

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
    expect(
      await screen.findByText("已保存停用副本「Edited copy」。"),
    ).toBeVisible();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const rows = table.getAllByRole("row");
    expect(within(rows[1]!).getByText("Edited copy")).toBeVisible();
    expect(within(rows[2]!).getByText("Nightly automation")).toBeVisible();
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑副本" })).toBeNull();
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
    const save = within(dialog).getByRole("button", { name: "保存" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toBeEnabled();
    expect(within(dialog).queryByText("复制结果待核对")).toBeNull();
    expect(within(dialog).queryByText("正在保存…")).toBeNull();
    await user.click(save);
    await user.type(name, "not accepted");
    expect(name).toHaveValue("Nightly automation（副本）");
    expect(copyWrites(calls)).toHaveLength(1);
    expect(copyReads(calls)).toHaveLength(0);

    completeCopy?.(
      jsonResponse({ error: { code: "configuration_version_conflict" } }, 409),
    );
    expect(await within(dialog).findByText("配置已更新，未保存")).toBeVisible();
    expect(dialog.querySelector("form")).toBe(form);
    expect(within(dialog).getByLabelText(/任务名称/)).toBe(name);
    expect(name).toHaveValue("Nightly automation（副本）");
    expect(copyWrites(calls)).toHaveLength(1);
    expect(copyReads(calls)).toHaveLength(0);
  });

  it("keeps a lost response pending and reconciles the exact submitted candidate", async () => {
    const user = userEvent.setup();
    let stored: ReturnType<typeof retainedCopy> = null;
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
        stored = retainedCopy();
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
      return baseResponder(
        listDocument([
          definitionDocument({
            id: COPY_ID,
            name: "Frozen tab copy",
            enabled: false,
          }),
          definitionDocument(),
        ]),
      )(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.clear(within(dialog).getByLabelText(/任务名称/));
    await user.type(
      within(dialog).getByLabelText(/任务名称/),
      "Frozen tab copy",
    );
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText("已保存停用副本「Frozen tab copy」。"),
    ).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: "核对复制结果" }),
    ).toBeNull();
    expect(screen.queryByText("结果暂未确认，请刷新页面核对。")).toBeNull();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    const [post] = copyWrites(calls);
    expect(copyWrites(calls)).toHaveLength(1);
    expect(copyReads(calls)).toHaveLength(1);
    expect(post?.body?.requestId).toMatch(/^copy-[0-9a-f]{32}$/);
    expect(stored).toMatchObject({
      candidateId: COPY_ID,
      requestId: post?.body?.requestId,
    });
    expect(copyReads(calls)[0]?.url).toContain(`candidateId=${COPY_ID}`);
    expect(copyReads(calls)[0]?.url).toContain(
      `requestId=${String(post?.body?.requestId)}`,
    );
    expect(copyReads(calls)[0]?.url).toContain(
      `expectedRevisionId=${ACTIVE_REVISION}`,
    );
    expect(copyReads(calls)[0]?.url).toContain(`expectedDigest=${DIGEST}`);
    expect(retainedCopy()).toBeNull();
  });

  it.each([
    [
      "modified",
      { id: COPY_ID, name: "Enabled renamed copy", enabled: true },
      "已保存停用副本「Frozen tab copy」；设置随后有变，当前为「Enabled renamed copy」，上限 12，已启用。",
    ],
    ["absent", null, "已保存停用副本「Frozen tab copy」；当前不在任务列表。"],
    [
      "unreadable",
      null,
      "已保存停用副本「Frozen tab copy」；当前清单读取失败，请使用“重新读取清单”核对。",
    ],
  ] as const)(
    "distinguishes the committed copy from the %s current state without an extra action",
    async (currentDefinitionState, currentDefinition, feedback) => {
      const user = userEvent.setup();
      let taskListReads = 0;
      const calls = recordingFetch((call) => {
        if (
          call.method === "POST" &&
          call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
        )
          return jsonResponse({ error: { code: "unavailable" } }, 503);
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
              currentDefinition,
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
        if (
          call.url.startsWith("/api/operations/automation/task-definitions?")
        ) {
          taskListReads += 1;
          if (currentDefinitionState === "unreadable" && taskListReads > 1) {
            return jsonResponse(
              { error: { code: "service_unavailable" } },
              503,
            );
          }
        }
        return baseResponder(
          currentDefinition === null
            ? listDocument()
            : listDocument([
                definitionDocument(currentDefinition),
                definitionDocument(),
              ]),
        )(call);
      });
      const { table } = await renderConnected();
      const dialog = await openCopyCard(user, table);
      await user.clear(within(dialog).getByLabelText(/任务名称/));
      await user.type(
        within(dialog).getByLabelText(/任务名称/),
        "Frozen tab copy",
      );
      await user.click(within(dialog).getByRole("button", { name: "保存" }));
      expect(await screen.findByText(feedback)).toBeVisible();
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(
        screen.queryByRole("button", { name: /编辑当前副本|核对复制结果/ }),
      ).toBeNull();
      expect(
        screen.queryByText("已核对：已复制「Frozen tab copy」。"),
      ).toBeNull();
      expect(copyWrites(calls)).toHaveLength(1);
      expect(copyReads(calls)).toHaveLength(1);
      expect(retainedCopy()).toBeNull();
    },
  );

  it(
    "releases an unconfirmed copy at the eight second deadline without rereading it",
    { timeout: 20_000 },
    async () => {
      const user = userEvent.setup();
      let committed = false;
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
          return !committed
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
      await waitFor(() => expect(copyReads(calls).length).toBeGreaterThan(0));
      const pending = retainedCopy();
      expect(pending?.candidateId).toBe(COPY_ID);
      expect(
        within(dialog).queryByRole("button", { name: "核对复制结果" }),
      ).toBeNull();
      expect(
        screen.queryByText("已核对：已复制「Frozen tab copy」。"),
      ).toBeNull();
      expect(
        await screen.findByText(
          "操作超时，请以实际页面为准",
          {},
          { timeout: 9_000 },
        ),
      ).toBeVisible();
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      // The eight second window released the occupancy: the current list can be
      // used again, and a refresh never reads that old request's evidence.
      expect(retainedCopy()).toBeNull();
      await user.click(sourceRow(table).getByRole("button", { name: "复制" }));
      expect(await screen.findByRole("dialog")).toBeVisible();
      await user.keyboard("{Escape}");
      const readCount = copyReads(calls).length;
      committed = true;
      cleanup(); // New router and query cache; session storage does not revive it.
      await renderConnected();
      expect(
        screen.queryByText("已核对：已复制「Frozen tab copy」。"),
      ).toBeNull();
      expect(copyReads(calls)).toHaveLength(readCount);
      expect(copyWrites(calls)).toHaveLength(1);
      expect(retainedCopy()).toBeNull();
    },
  );

  it("keeps the refused copy input and reads the peer values and fence on reopen", async () => {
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
    let publishedCopy: Record<string, unknown> | null = null;
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        copyAttempts += 1;
        if (copyAttempts === 1) {
          concurrentLimit = 9;
          return jsonResponse(
            { error: { code: "configuration_version_conflict" } },
            409,
          );
        }
        publishedCopy = definitionDocument({
          ...(call.body?.object as Record<string, unknown>),
          definitionState: "active",
        });
        return jsonResponse(
          copyPublication(call.body?.object as Record<string, unknown>),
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
          listDocument([
            ...(publishedCopy === null ? [] : [publishedCopy]),
            definitionDocument({ itemLimit: concurrentLimit }),
          ]),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("配置已更新，未保存")).toBeVisible();
    // The refused card keeps the values the operator submitted.
    expect(within(dialog).getByLabelText(/处理上限/)).toHaveValue("12");
    // The first confirmed refusal starts the required list read immediately,
    // without waiting for the card's visual minimum.
    expect(listReads).toBe(2);
    expect(copyWrites(calls)).toHaveLength(1);
    expect(copyWrites(calls)[0]?.body?.expectedRevisionId).toBe(
      ACTIVE_REVISION,
    );
    await user.click(
      within(dialog).getByRole("button", { name: "关闭复制自动化任务" }),
    );
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    const reopened = await openCopyCard(user, table);
    expect(within(reopened).getByLabelText(/处理上限/)).toHaveValue("9");
    expect(copyWrites(calls)).toHaveLength(1);
    await user.click(within(reopened).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText("已保存停用副本「Nightly automation（副本）」。"),
    ).toBeVisible();
    expect(copyWrites(calls)).toHaveLength(2);
    expect(copyWrites(calls)[1]?.body).toMatchObject({
      expectedRevisionId: savedRevision.revisionId,
      expectedVersion: savedRevision.revisionSequence,
      expectedDigest: savedRevision.digest,
      object: { id: COPY_ID, enabled: false, itemLimit: 9 },
    });
  });

  it("reads the confirmed copy back once and highlights that actual row", async () => {
    const user = userEvent.setup();
    const copy = definitionDocument({
      id: COPY_ID,
      name: "Read back",
      itemLimit: 9,
    });
    let listReads = 0;
    let published = false;
    const calls = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        published = true;
        return jsonResponse(copyPublication(copy));
      }
      if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
        listReads += 1;
        return jsonResponse(
          listDocument(published ? [copy, definitionDocument()] : undefined),
        );
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    const readsBeforeSubmit = listReads;
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(
      await screen.findByText("已保存停用副本「Read back」。"),
    ).toBeVisible();
    // The confirmed result already started the one required readback; the
    // list behind the card shows the actual published copy before the exit.
    expect(await table.findByRole("row", { name: /Read back/ })).toBeVisible();
    // The confirmed result started a readback immediately; the handoff read
    // is the same request's second start and neither waits for the animation.
    expect(listReads - readsBeforeSubmit).toBeGreaterThanOrEqual(1);

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const copiedRow = await table.findByRole("row", { name: /Read back/ });
    await waitFor(() =>
      expect(copiedRow).toHaveAttribute("data-created", "true"),
    );
    expect(sourceRow(table).queryByText("刚刚复制")).toBeNull();
    expect(
      sourceRow(table).getByRole("button", { name: "复制" }).closest("tr"),
    ).not.toHaveAttribute("data-created");
    expect(listReads - readsBeforeSubmit).toBeGreaterThanOrEqual(1);
    expect(copyWrites(calls)).toHaveLength(1);
  });

  it("keeps the confirmed copy when the current list read fails and uses the list recovery", async () => {
    const user = userEvent.setup();
    const copy = definitionDocument({
      id: COPY_ID,
      name: "Readback copy",
      enabled: false,
    });
    let failListReads = false;
    let writes = 0;
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/definitions/${DEFINITION_ID}/copy`)
      ) {
        writes += 1;
        return jsonResponse(copyPublication(copy));
      }
      if (call.url.startsWith("/api/operations/automation/task-definitions?")) {
        if (failListReads) {
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        return jsonResponse(listDocument([copy, definitionDocument()]));
      }
      return baseResponder()(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    failListReads = true;
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await expect(
      await screen.findByText(
        "已保存停用副本「Readback copy」；当前清单读取失败，请使用“重新读取清单”核对。",
      ),
    ).toBeVisible();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByText("清单读回待核对")).toBeVisible();
    expect(screen.getByText(/当前显示上次同条件成功读取/)).toBeVisible();
    failListReads = false;
    await user.click(screen.getByRole("button", { name: "重新读取清单" }));
    expect(
      await table.findByRole("row", { name: /Readback copy/ }),
    ).toBeVisible();
    expect(writes).toBe(1);
  });

  it("writes the confirmed copy back after the shared card exit, not by unmounting the card", async () => {
    const user = userEvent.setup();
    const copies: string[] = [];
    let listReads = 0;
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
      if (call.url.startsWith("/api/operations/automation/task-definitions?"))
        listReads += 1;
      return baseResponder(
        listDocument([
          definitionDocument({ id: COPY_ID, name: "Exit copy" }),
          definitionDocument(),
        ]),
      )(call);
    });
    const { table } = await renderConnected();
    const dialog = await openCopyCard(user, table);
    const readsBeforeSubmit = listReads;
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
    ).toHaveAttribute("aria-disabled", "true");
    expect(listReads - readsBeforeSubmit).toBe(1);
    expect(within(exiting).getByLabelText(/任务名称/)).toHaveValue(
      "Nightly automation（副本）",
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "复制自动化任务" }),
      ).toBeNull(),
    );
    expect(
      await screen.findByText("已保存停用副本「Exit copy」。"),
    ).toBeVisible();
    await waitFor(() => expect(listReads - readsBeforeSubmit).toBe(1));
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
    expect(await within(dialog).findByText("配置已更新，未保存")).toBeVisible();
    expect(
      within(dialog).getByText("输入已保留。请先核对当前配置。"),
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

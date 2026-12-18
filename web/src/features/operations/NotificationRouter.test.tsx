import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import {
  CARD_OPENING_DEADLINE_MS,
  CARD_OPENING_LEAVING_MS,
  CARD_OPENING_MINIMUM_MS,
  CARD_OPENING_REVEAL_MS,
} from "../../shared/ui/card-opening";
import { WORKSPACE_CARD_EXIT_MS } from "../../shared/ui/modal-card";
import { renderApp } from "../../../tests/utils";
import {
  NOTIFICATION_SUBMISSION_MINIMUM_MS,
  NOTIFICATION_SUBMISSION_REVEAL_MS,
} from "./notification-submission";

const TOKEN = "notification-token";
const ACTIVE_REVISION = "revision-active-1";
const WEBHOOK_ID = "ops-webhook";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Call {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
}

function recordingFetch(
  respond: (
    call: Call,
  ) => Response | Promise<Response | undefined> | undefined = () => undefined,
): { calls: Call[] } {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : null,
      };
      calls.push(call);
      const response = await respond(call);
      if (response !== undefined) return response;
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        return jsonResponse(listPayload());
      }
      if (
        call.method === "GET" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}`
      ) {
        return jsonResponse({
          webhook: definitionPayload(),
          activeConfiguration: activeConfiguration(),
          supportedEvents: ["task.completed", "task.failed"],
        });
      }
      if (call.method === "GET" && call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse({ items: [], total: 0, truncated: false });
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    }),
  );
  return { calls };
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  authStore.clearToken();
  authStore.clearIntendedPath();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** One controllable response the test releases exactly when it decides to. */
function heldResponse() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

function webhookDocument(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: WEBHOOK_ID,
    url: "https://example.invalid/hooks/mediaflow",
    secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
    events: ["task.completed", "task.failed"],
    enabled: true,
    timeoutSeconds: 10,
    maxAttempts: 5,
    baseRetrySeconds: 5,
    maxRetrySeconds: 300,
    secretReadiness: [
      { field: "secretEnv", env: "MEDIAFLOW_WEBHOOK_SECRET", state: "SET" },
    ],
    structuralValid: true,
    validationError: null,
    ...overrides,
  };
}

function action(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    available: true,
    reason: null,
    method: "POST",
    path: `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`,
    requiresConfirmation: false,
    sideEffects: "one_signed_test_request",
    durableOutcome: "no durable change",
    nextAction: "test the exact displayed revision",
    ...overrides,
  };
}

function activeConfiguration(): Record<string, unknown> {
  return {
    revisionId: ACTIVE_REVISION,
    version: 3,
    revisionSequence: 2,
    status: "active",
  };
}

function definitionActions(): Record<string, unknown> {
  const operationsRoute = `/api/operations/notifications/webhooks/${WEBHOOK_ID}`;
  const editPath = `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`;
  return {
    detail: {
      available: true,
      reason: null,
      method: "GET",
      path: operationsRoute,
      sideEffects: "none",
      durableOutcome: null,
      nextAction: "inspect the Webhook definition",
    },
    test: action(),
    edit: {
      available: true,
      reason: null,
      method: "PUT",
      path: editPath,
      requiresConfirmation: false,
      sideEffects: "none",
      durableOutcome: "the definition is published directly",
      nextAction: "apply the form",
    },
    copy: {
      available: true,
      reason: null,
      method: "POST",
      path: `${editPath}/copy`,
      requiresConfirmation: false,
      sideEffects: "none",
      durableOutcome: "the copied definition is published directly",
      nextAction: "open the copied definition",
    },
    enable: {
      available: true,
      reason: null,
      method: "POST",
      path: `${editPath}/enable`,
      requiresConfirmation: true,
      sideEffects: "none",
      durableOutcome: "the definition is enabled in the Active configuration",
      nextAction: "refresh the definition",
    },
    disable: {
      available: true,
      reason: null,
      method: "POST",
      path: `${editPath}/disable`,
      requiresConfirmation: true,
      sideEffects: "none",
      durableOutcome: "the definition is disabled in the Active configuration",
      nextAction: "refresh the definition",
    },
    delete: {
      available: true,
      reason: null,
      method: "DELETE",
      path: editPath,
      requiresConfirmation: true,
      sideEffects: "none",
      durableOutcome: "the definition leaves the Active configuration",
      nextAction: "review the current Webhook list",
    },
  };
}

function definitionPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...webhookDocument(),
    activeConfiguration: activeConfiguration(),
    actions: definitionActions(),
    supportedEvents: ["task.completed", "task.failed"],
    ...overrides,
  };
}

function listPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    activeConfiguration: activeConfiguration(),
    items: [
      {
        ...definitionPayload(),
        actions: definitionActions(),
      },
    ],
    total: 1,
    truncated: false,
    supportedEvents: ["task.completed", "task.failed"],
    actions: {
      create: {
        available: true,
        reason: null,
        method: "POST",
        path: `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks`,
        sideEffects: "none",
        durableOutcome: "the definition is published directly",
        nextAction: "apply the definition",
      },
    },
    ...overrides,
  };
}

function listPayloadAtRevision(
  revisionId: string,
  version: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const payload = JSON.parse(
    JSON.stringify(listPayload(overrides)).replaceAll(
      ACTIVE_REVISION,
      revisionId,
    ),
  ) as Record<string, unknown>;
  return {
    ...payload,
    activeConfiguration: {
      revisionId,
      version,
      revisionSequence: 3,
      status: "active",
    },
  };
}

function listPayloadWithWebhook(
  webhookId: string,
  revisionId = "revision-active-3",
  version = 4,
): Record<string, unknown> {
  const payload = JSON.parse(
    JSON.stringify(listPayload())
      .replaceAll(ACTIVE_REVISION, revisionId)
      .replaceAll(WEBHOOK_ID, webhookId),
  ) as Record<string, unknown>;
  return {
    ...payload,
    activeConfiguration: {
      revisionId,
      version,
      revisionSequence: 3,
      status: "active",
    },
  };
}

async function dialog(): Promise<HTMLElement> {
  return screen.findByRole("dialog");
}

async function openDefinitionView() {
  const rendered = renderApp("/operations/notifications");
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "查看定义" }));
  return rendered;
}

async function openDeliveryView() {
  const rendered = renderApp("/operations/notifications/deliveries");
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "查看投递" }));
  return rendered;
}

describe("V2 Notification direct publication", () => {
  it("lists the Active definition and opens a direct create form", async () => {
    recordingFetch();
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    expect(
      await screen.findByRole("heading", { name: WEBHOOK_ID }),
    ).toBeVisible();
    expect(
      screen.queryByText("https://example.invalid/hooks/mediaflow"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /创建后继草稿/ })).toBeNull();
    expect(screen.getByRole("link", { name: /^Webhook$/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await userEvent.click(screen.getByRole("button", { name: "新建 Webhook" }));
    const view = within(await dialog());
    expect(await view.findByLabelText("标识符")).toBeVisible();
  });

  it("explains the permission required when Webhook creation is unavailable", async () => {
    recordingFetch((call) => {
      if (!call.url.endsWith("/operations/notifications/webhooks")) return;
      return jsonResponse(
        listPayload({
          actions: {
            create: {
              available: false,
              reason: "cannot manage webhook definitions",
              method: "POST",
              path: null,
            },
          },
        }),
      );
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    expect(
      await screen.findByText(/没有所需的 Webhook 配置管理权限/),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "新建 Webhook" })).toBeNull();
  });

  it("creates a definition through the Active object route without a draft", async () => {
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks`
      ) {
        return jsonResponse({
          revisionId: "revision-active-2",
          version: 1,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          webhook: webhookDocument({ id: "new-webhook" }),
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications/webhooks/new");
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "new-webhook");
    await userEvent.type(
      view.getByLabelText("HTTPS 接收地址"),
      "https://example.invalid/hooks/new",
    );
    await userEvent.type(
      view.getByLabelText("密钥环境变量"),
      "MEDIAFLOW_WEBHOOK_SECRET",
    );
    const eventOptions = view.getAllByRole("checkbox");
    await userEvent.click(eventOptions[0]);
    await userEvent.click(view.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      const write = calls.find(
        (call) =>
          call.url ===
            `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks` &&
          call.method === "POST",
      );
      expect(write).toBeDefined();
      expect(write?.body).not.toHaveProperty("testEvidenceId");
      expect(write?.body).toMatchObject({
        expectedVersion: 3,
      });
    });
    expect(calls.some((call) => call.url.includes("/successor"))).toBe(false);
    expect(calls.some((call) => call.url.endsWith("/test"))).toBe(false);
  });

  it("drops an idle form's input and leaves directly on browser navigation", async () => {
    const { calls } = recordingFetch();
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/notifications/webhooks/new");
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "draft-webhook");

    await router.navigate({ to: "/operations/notifications" });
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/notifications"),
    );
    expect(
      screen.queryByRole("alertdialog", { name: "放弃未保存的修改？" }),
    ).toBeNull();
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });

  it("reconciles a lost apply response without publishing again", async () => {
    let published = false;
    let submissionId: string | undefined;
    let publishWrites = 0;
    let reconcileReads = 0;
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`
      ) {
        return jsonResponse({
          testId: "test-lost",
          testEvidenceId: "evidence-lost",
          revision: {
            revisionId: ACTIVE_REVISION,
            version: 3,
            status: "active",
          },
          webhook: webhookDocument({ maxAttempts: 7 }),
          outcome: "success",
          category: "http_204",
          responseStatus: 204,
          message: "delivered",
          durableState: "no_delivery_created_no_configuration_change",
          sideEffects: "none",
          retrySafe: true,
          nextAction: "apply the tested form",
        });
      }
      if (
        call.method === "PUT" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`
      ) {
        publishWrites += 1;
        published = true;
        submissionId = (call.body as { submissionId: string }).submissionId;
        throw new TypeError("network lost after commit");
      }
      if (
        call.url.startsWith("/api/system/settings/reconcile") &&
        call.method === "GET"
      ) {
        reconcileReads += 1;
        return jsonResponse({
          state: "COMMITTED",
          committed: true,
          submissionId,
          webhookReceipt: {
            action: "guided_update",
            objectId: WEBHOOK_ID,
            sourceId: null,
            baselineRevisionId: ACTIVE_REVISION,
            baselineVersion: 3,
          },
          committedRevisionId: "revision-active-2",
          committedRevisionVersion: 4,
          current: null,
          nextAction: "this exact submission published",
        });
      }
      if (
        call.method === "GET" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}` &&
        published
      ) {
        return jsonResponse({
          webhook: definitionPayload({
            maxAttempts: 7,
            activeConfiguration: {
              revisionId: "revision-active-2",
              version: 4,
              revisionSequence: 4,
              status: "active",
            },
          }),
          activeConfiguration: {
            revisionId: "revision-active-2",
            version: 4,
            revisionSequence: 4,
            status: "active",
          },
          supportedEvents: ["task.completed", "task.failed"],
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    await userEvent.click(view.getByRole("button", { name: "保存" }));

    // The reply was lost. Only this request's own durable evidence settles it,
    // and the card then closes onto the real inventory with one short notice.
    // Nothing was published twice and no old receipt is presented in the card.
    expect(
      await screen.findByText(`已保存 Webhook「${WEBHOOK_ID}」。`, {
        exact: true,
      }),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(publishWrites).toBe(1);
    expect(reconcileReads).toBeGreaterThanOrEqual(1);
    expect(
      calls.filter(
        (call) =>
          call.method === "PUT" &&
          call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`),
      ),
    ).toHaveLength(1);
  });

  it("reconciles creation within the request window and only reads after reload", async () => {
    let publishWrites = 0;
    let submissionId: string | undefined;
    let reconcileReads = 0;
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/new-webhook/test`
      ) {
        return jsonResponse({
          testId: "test-new-lost",
          testEvidenceId: "evidence-new-lost",
          webhook: webhookDocument({ id: "new-webhook" }),
          revision: {
            revisionId: ACTIVE_REVISION,
            version: 3,
            status: "active",
          },
          outcome: "success",
          category: "http_204",
          responseStatus: 204,
          message: "delivered",
          durableState: "no_delivery_created_no_configuration_change",
          sideEffects: "none",
          retrySafe: true,
          nextAction: "apply the tested form",
        });
      }
      if (
        call.method === "POST" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks`
      ) {
        publishWrites += 1;
        submissionId = (call.body as { submissionId: string }).submissionId;
        throw new TypeError("network lost after commit");
      }
      if (
        call.url.startsWith("/api/system/settings/reconcile") &&
        call.method === "GET"
      ) {
        reconcileReads += 1;
        if (reconcileReads === 1) {
          return jsonResponse({
            state: "UNRESOLVED",
            committed: false,
            submissionId: "submission-new-lost",
            current: null,
            nextAction: "no terminal durable outcome can be proven yet",
          });
        }
        return jsonResponse({
          state: "COMMITTED",
          committed: true,
          submissionId,
          webhookReceipt: {
            action: "guided_create",
            objectId: "new-webhook",
            sourceId: null,
            baselineRevisionId: ACTIVE_REVISION,
            baselineVersion: 3,
          },
          committedRevisionId: "revision-active-2",
          committedRevisionVersion: 4,
          current: null,
          nextAction: "this exact submission published",
        });
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks/new-webhook"
      ) {
        return jsonResponse({
          webhook: webhookDocument({ id: "new-webhook" }),
          activeConfiguration: {
            revisionId: "revision-active-2",
            version: 4,
            revisionSequence: 3,
            status: "active",
          },
          supportedEvents: ["task.completed", "task.failed"],
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const first = renderApp("/operations/notifications/webhooks/new");
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "new-webhook");
    await userEvent.type(
      view.getByLabelText("HTTPS 接收地址"),
      "https://example.invalid/hooks/new",
    );
    await userEvent.type(
      view.getByLabelText("密钥环境变量"),
      "MEDIAFLOW_WEBHOOK_SECRET",
    );
    await userEvent.click(view.getAllByRole("checkbox")[0]);
    const save = view.getByRole("button", { name: "保存" });
    await userEvent.click(save);

    // While the request's own evidence is still unresolved the card keeps its
    // input locked; nothing is published twice.
    expect(publishWrites).toBe(1);
    expect(reconcileReads).toBeGreaterThanOrEqual(1);
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveFocus();
    expect(view.getByLabelText("HTTPS 接收地址")).toBeDisabled();

    // The reply was lost and then proven in the same request window: the card
    // closes onto the real inventory with the operator's own words. A reload
    // after that reads current state only and replays nothing.
    await waitFor(
      () =>
        expect(
          screen.getByText(`已新建 Webhook「new-webhook」。`, { exact: true }),
        ).toBeVisible(),
      { timeout: 5_000 },
    );
    cleanup();
    const reloaded = renderApp("/operations/notifications");
    await waitFor(() =>
      expect(reloaded.router.state.location.pathname).toBe(
        "/operations/notifications",
      ),
    );
    expect(
      screen.queryByText(`已新建 Webhook「new-webhook」。`, { exact: true }),
    ).toBeNull();
    expect(reconcileReads).toBeGreaterThanOrEqual(2);
    expect(publishWrites).toBe(1);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url ===
            `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks`,
      ),
    ).toHaveLength(1);
    expect(first.router.state.location.pathname).toBe(
      "/operations/notifications",
    );
  });

  it("does not render a fillable form when no Active configuration exists", async () => {
    recordingFetch((call) => {
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        return jsonResponse(
          listPayload({
            activeConfiguration: null,
            items: [],
            total: 0,
            actions: {
              create: {
                available: false,
                reason: "no Active configuration exists",
                method: "POST",
                path: null,
                sideEffects: "none",
                durableOutcome: "none",
                nextAction: "initialize configuration in Settings",
              },
            },
          }),
        );
      }
      if (
        call.method === "GET" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}`
      ) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    expect(await screen.findByText("还没有 Webhook 定义。")).toBeVisible();
    expect(screen.queryByRole("button", { name: "新建 Webhook" })).toBeNull();
    expect(screen.queryByRole("button", { name: /草稿/ })).toBeNull();
  });
});

describe("[Task65.2] Webhook form publication", () => {
  function copyMutationBody(calls: readonly Call[]) {
    return calls.find(
      (call) =>
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`),
    );
  }

  it("opens an editable copy prefilled from the source and writes only on save", async () => {
    let publishes = 0;
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`)
      ) {
        publishes += 1;
        return jsonResponse({
          revisionId: "revision-active-2",
          version: 4,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          object: {
            ...webhookDocument({ id: "copied-webhook", enabled: false }),
          },
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    // The copy starts from the source settings, a fresh editable identity and
    // the fixed disabled state; opening it wrote nothing.
    expect(await view.findByLabelText("标识符")).toHaveValue(
      `${WEBHOOK_ID}-copy`,
    );
    expect(view.getByLabelText("HTTPS 接收地址")).toHaveValue(
      "https://example.invalid/hooks/mediaflow",
    );
    expect(
      view.getByRole("switch", { name: "启用 Webhook" }),
    ).not.toBeChecked();
    expect(view.getByRole("switch", { name: "启用 Webhook" })).toBeDisabled();
    expect(publishes).toBe(0);
    expect(view.queryByRole("button", { name: "发送签名测试" })).toBeNull();

    await userEvent.clear(view.getByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "copied-webhook");
    await userEvent.type(view.getByLabelText("HTTPS 接收地址"), "-copied");
    const published = view.getByRole("button", { name: "保存" });
    await waitFor(() => expect(published).toBeEnabled());
    await userEvent.click(published);
    await waitFor(() => expect(publishes).toBe(1));
    const write = copyMutationBody(calls);
    expect(write?.body).toMatchObject({
      expectedVersion: 3,
      newId: "copied-webhook",
      object: {
        id: "copied-webhook",
        enabled: false,
        url: "https://example.invalid/hooks/mediaflow-copied",
      },
    });
    expect(write?.body).not.toHaveProperty("testEvidenceId");
  });

  it("cancels an edited copy without writing", async () => {
    const { calls } = recordingFetch();
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "unwritten-copy");
    await userEvent.click(view.getByRole("button", { name: "取消" }));
    const discard = await screen.findByRole("alertdialog", {
      name: "放弃未保存的修改？",
    });
    await userEvent.click(
      within(discard).getByRole("button", { name: "放弃并关闭" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it("keeps the input and names the existing identifier on a duplicate refusal", async () => {
    let publishes = 0;
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`)
      ) {
        publishes += 1;
        return jsonResponse(
          {
            error: {
              code: "webhook_id_already_exists",
              details: {
                field: "id",
                durableState: "active_preserved",
                nextAction: "请更换标识符，再保存。",
              },
            },
          },
          409,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "taken-copy");
    const save = view.getByRole("button", { name: "保存" });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() =>
      expect(
        view.getByText("标识符已存在，请更换标识符后重新保存。输入已保留。"),
      ).toBeInTheDocument(),
    );
    expect(view.getAllByText("本次未保存").length).toBeGreaterThan(0);
    expect(view.getByLabelText("标识符")).toHaveValue("taken-copy");
    expect(publishes).toBe(1);
  });

  it.each([
    ["new", "success"],
    ["new", "failure"],
    ["copy", "success"],
    ["copy", "failure"],
  ] as const)(
    "[PATCH-20261214-2] %s save keeps its card feedback while the list readback is %s",
    async (mode, readback) => {
      let releaseSave!: () => void;
      const saveGate = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      let saved = false;
      let readbackReads = 0;
      let writes = 0;
      const targetId =
        mode === "new" ? "created-readback-webhook" : `${WEBHOOK_ID}-copy`;
      const createUrl = `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks`;
      const copyUrl = `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}/copy`;
      recordingFetch(async (call) => {
        if (
          mode === "new" &&
          call.method === "POST" &&
          call.url === createUrl
        ) {
          writes += 1;
          await saveGate;
          saved = true;
          return jsonResponse({
            revisionId: "revision-active-3",
            version: 4,
            publishedFromRevisionId: ACTIVE_REVISION,
            publishedFromVersion: 3,
            webhook: webhookDocument({ id: targetId, enabled: true }),
          });
        }
        if (mode === "copy" && call.method === "POST" && call.url === copyUrl) {
          writes += 1;
          await saveGate;
          saved = true;
          return jsonResponse({
            revisionId: "revision-active-3",
            version: 4,
            publishedFromRevisionId: ACTIVE_REVISION,
            publishedFromVersion: 3,
            object: webhookDocument({ id: targetId, enabled: false }),
          });
        }
        if (
          call.method === "GET" &&
          call.url === "/api/operations/notifications/webhooks" &&
          saved
        ) {
          readbackReads += 1;
          if (readback === "failure") {
            return jsonResponse(
              { error: { code: "service_unavailable" } },
              503,
            );
          }
          return jsonResponse(listPayloadWithWebhook(targetId));
        }
        return undefined;
      });
      authStore.setToken(TOKEN);
      if (mode === "new") {
        renderApp("/operations/notifications/webhooks/new");
      } else {
        renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
      }
      const view = within(await dialog());
      if (mode === "new") {
        await userEvent.clear(await view.findByLabelText("标识符"));
        await userEvent.type(view.getByLabelText("标识符"), targetId);
        await userEvent.type(
          view.getByLabelText("HTTPS 接收地址"),
          "https://example.invalid/hooks/created-readback",
        );
        await userEvent.type(
          view.getByLabelText("密钥环境变量"),
          "MEDIAFLOW_WEBHOOK_SECRET",
        );
        await userEvent.click(view.getAllByRole("checkbox")[0]);
      } else {
        await waitFor(() =>
          expect(view.getByLabelText("标识符")).toHaveValue(targetId),
        );
      }
      const save = view.getByRole("button", { name: "保存" });
      await waitFor(() => expect(save).toBeEnabled());
      await userEvent.click(save);
      await screen.findByRole(
        "button",
        { name: "正在保存" },
        { timeout: 2_000 },
      );
      releaseSave();
      await waitFor(() => expect(readbackReads).toBe(1));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });

      // The readback landed while the confirmed save card still holds the
      // submitted form; it must not rewrite that form's feedback.
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(
        view.queryByText("标识符已被占用。请更换标识符，再保存。"),
      ).toBeNull();
      expect(view.queryByText("此标识符已存在，请换一个。")).toBeNull();
      expect(view.queryByText("最新读取失败")).toBeNull();

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
        timeout: 3_000,
      });
      const notice =
        mode === "new"
          ? `已新建 Webhook「${targetId}」。`
          : `已保存停用副本「${targetId}」。`;
      expect(await screen.findByText(notice, { exact: true })).toBeVisible();
      expect(screen.getAllByText(notice, { exact: true })).toHaveLength(1);
      if (readback === "failure") {
        expect(await screen.findByText("清单读取失败")).toBeVisible();
      } else {
        await waitFor(() =>
          expect(
            document.getElementById(`notification-definition-${targetId}`),
          ).not.toBeNull(),
        );
      }
      expect(writes).toBe(1);
    },
  );

  it("holds the copy until the operator checks a changed Active", async () => {
    let publishes = 0;
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`)
      ) {
        publishes += 1;
        return jsonResponse(
          {
            error: {
              code: "configuration_version_conflict",
              details: { currentVersion: 4, durableState: "active_preserved" },
            },
          },
          409,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "conflicted-copy");
    const save = view.getByRole("button", { name: "保存" });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    expect(
      await view.findByText(/输入已保留。请先核对当前配置/),
    ).toBeInTheDocument();
    // The input survives and the same write is not repeated automatically.
    expect(view.getByLabelText("标识符")).toHaveValue("conflicted-copy");
    await waitFor(() =>
      expect(view.getByRole("button", { name: "保存" })).toBeDisabled(),
    );
    expect(view.getAllByRole("button", { name: "重新读取" })[0]).toBeEnabled();
    expect(publishes).toBe(1);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("closes with the timeout statement when the copy never settles", async () => {
    let publishes = 0;
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`)
      ) {
        publishes += 1;
        return new Promise<Response>(() => {});
      }
      if (
        call.method === "GET" &&
        call.url.startsWith("/api/system/settings/reconcile")
      ) {
        return jsonResponse({ state: "UNRESOLVED", committed: false });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "slow-copy");
    const save = view.getByRole("button", { name: "保存" });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 10_000,
    });
    expect(publishes).toBe(1);
    expect(
      screen.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toBeVisible();
  }, 15_000);

  it("closes with 本次未保存 when the copy source was removed", async () => {
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`)
      ) {
        return jsonResponse(
          {
            error: {
              code: "webhook_definition_not_found",
              details: { durableState: "active_preserved" },
            },
          },
          409,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "orphan-copy");
    const save = view.getByRole("button", { name: "保存" });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByText("复制源已被移除，本次未保存。", {
        exact: true,
      }),
    ).toBeVisible();
  });

  it("reads only the request's own evidence when the copy reply is lost", async () => {
    let publishes = 0;
    let reconcileReads = 0;
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`)
      ) {
        publishes += 1;
        throw new TypeError("response lost after commit");
      }
      if (
        call.method === "GET" &&
        call.url.startsWith("/api/system/settings/reconcile")
      ) {
        reconcileReads += 1;
        return jsonResponse({
          state: "COMMITTED",
          committed: true,
          submissionId: "copy-lost",
          committedRevisionId: "revision-active-2",
          committedRevisionVersion: 4,
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "verified-copy");
    const save = view.getByRole("button", { name: "保存" });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(reconcileReads).toBeGreaterThanOrEqual(1));
    expect(publishes).toBe(1);
  });
});

describe("[Task65.2] Webhook form recovery and real-inventory handoff", () => {
  it("saves the editor only against the explicitly checked Active", async () => {
    let publishes = 0;
    let activeVersion = 3;
    let reads = 0;
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`
      ) {
        publishes += 1;
        const body = call.body as { readonly expectedVersion: number };
        if (body.expectedVersion !== activeVersion) {
          return jsonResponse(
            {
              error: {
                code: "configuration_version_conflict",
                details: { currentVersion: activeVersion },
              },
            },
            409,
          );
        }
        return jsonResponse({
          revisionId: "revision-active-3",
          version: activeVersion + 1,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: activeVersion,
          webhook: webhookDocument({ maxAttempts: 7 }),
        });
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks" &&
        publishes > 0
      ) {
        return jsonResponse(
          listPayload({
            activeConfiguration: {
              revisionId: ACTIVE_REVISION,
              version: activeVersion + 1,
              revisionSequence: activeVersion + 1,
              status: "active",
            },
            items: [
              {
                ...definitionPayload({ maxAttempts: 7 }),
                actions: definitionActions(),
              },
            ],
          }),
        );
      }
      if (
        call.method === "GET" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}`
      ) {
        // A sibling publication moved the Active; this definition and its
        // stored values are untouched, which the check must be able to prove.
        // The Active version moves while this definition and its stored values
        // stay exactly as the card read them.
        const first = reads === 0;
        reads += 1;
        const version = first ? 3 : 4;
        return jsonResponse({
          webhook: {
            ...definitionPayload(),
            activeConfiguration: {
              revisionId: ACTIVE_REVISION,
              version,
              revisionSequence: version,
              status: "active",
            },
          },
          activeConfiguration: {
            revisionId: ACTIVE_REVISION,
            version,
            revisionSequence: version,
            status: "active",
          },
          supportedEvents: ["task.completed", "task.failed"],
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");

    // Another publication moves the Active while this card keeps its input.
    activeVersion = 4;
    await userEvent.click(view.getByRole("button", { name: "保存" }));
    expect(await view.findByText("配置已更新，未保存")).toBeVisible();
    expect(view.getByLabelText("最大尝试次数")).toHaveValue("7");
    await waitFor(() =>
      expect(view.getByRole("button", { name: "保存" })).toBeDisabled(),
    );
    expect(view.getAllByRole("button", { name: "重新读取" })[0]).toBeEnabled();

    // The explicit check reads the current definition once. Because this
    // definition is unchanged, that read becomes the checked baseline.
    await userEvent.click(view.getAllByRole("button", { name: "重新读取" })[0]);
    expect(
      await screen.findByText("已核对当前配置", { exact: true }),
    ).toBeVisible();
    expect(view.getByRole("button", { name: "保存" })).toHaveFocus();
    await waitFor(() =>
      expect(view.getByRole("button", { name: "保存" })).toBeEnabled(),
    );
    await userEvent.click(view.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(
        screen.getByText(`已保存 Webhook「${WEBHOOK_ID}」。`, { exact: true }),
      ).toBeVisible(),
    );
    expect(publishes).toBe(2);
    expect(
      calls.filter(
        (call) =>
          call.method === "PUT" &&
          call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`),
      ),
    ).toHaveLength(2);
  });

  it("requires a close and reopen when the edited definition itself changed", async () => {
    let activeVersion = 3;
    let prompted = false;
    recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`)
      ) {
        activeVersion = 4;
        prompted = true;
        return jsonResponse(
          {
            error: {
              code: "configuration_version_conflict",
              details: { currentVersion: 4 },
            },
          },
          409,
        );
      }
      if (
        call.method === "GET" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}` &&
        prompted
      ) {
        return jsonResponse({
          webhook: definitionPayload({
            maxAttempts: 9,
            activeConfiguration: {
              revisionId: ACTIVE_REVISION,
              version: activeVersion,
              revisionSequence: activeVersion,
              status: "active",
            },
          }),
          activeConfiguration: {
            revisionId: ACTIVE_REVISION,
            version: activeVersion,
            revisionSequence: activeVersion,
            status: "active",
          },
          supportedEvents: ["task.completed", "task.failed"],
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    await userEvent.click(view.getByRole("button", { name: "保存" }));
    expect(await view.findByText("配置已更新，未保存")).toBeVisible();
    await userEvent.click(view.getAllByRole("button", { name: "重新读取" })[0]);
    expect(
      await view.findByText(/当前定义已被修改，本次输入不会覆盖新配置/),
    ).toBeVisible();
    expect(view.getByLabelText("最大尝试次数")).toHaveValue("7");
    await waitFor(() =>
      expect(view.getByRole("button", { name: "保存" })).toBeDisabled(),
    );
  });

  it("closes with 本次未保存 when the edited definition was removed", async () => {
    let publishes = 0;
    recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`)
      ) {
        publishes += 1;
        return jsonResponse(
          {
            error: {
              code: "webhook_definition_not_found",
              details: {
                durableState: "active_preserved",
                sideEffects: "none",
              },
            },
          },
          409,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    await userEvent.click(view.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByText("编辑对象已被移除，本次未保存。", {
        exact: true,
      }),
    ).toBeVisible();
    expect(publishes).toBe(1);
  });

  it("still sends one write when browser session storage is blocked", async () => {
    const { calls } = recordingFetch();
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("denied", "SecurityError");
      });
    try {
      authStore.setToken(TOKEN);
      renderApp("/operations/notifications/webhooks/new");
      const view = within(await dialog());
      await userEvent.type(view.getByLabelText("标识符"), "unretained-webhook");
      await userEvent.type(
        view.getByLabelText("HTTPS 接收地址"),
        "https://example.invalid/hooks/unretained",
      );
      await userEvent.type(
        view.getByLabelText("密钥环境变量"),
        "MEDIAFLOW_WEBHOOK_SECRET",
      );
      await userEvent.click(view.getAllByRole("checkbox")[0]);
      await userEvent.click(view.getByRole("button", { name: "保存" }));
      await waitFor(() =>
        expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1),
      );
      expect(screen.queryByText("本次未提交，没有写入")).toBeNull();
    } finally {
      setItem.mockRestore();
    }
  });

  it("shows deployment recovery when the edited candidate cannot load", async () => {
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`
      ) {
        return jsonResponse(
          {
            error: {
              code: "webhook_runtime_failed",
              details: {
                durableState: "active_preserved",
                sideEffects: "none",
              },
            },
          },
          503,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    const address = await view.findByLabelText("HTTPS 接收地址");
    const receiver = "https://example.invalid/hooks/candidate";
    await userEvent.clear(address);
    await userEvent.type(address, receiver);
    const save = view.getByRole("button", { name: "保存" });
    await userEvent.click(save);

    const feedback = within(await view.findByRole("alert"));
    expect(feedback.getByText("本次未保存")).toBeVisible();
    expect(
      feedback.getByText(/候选配置未能载入，原配置仍生效。.*恢复配置运行状态/),
    ).toBeVisible();
    expect(address).toHaveValue(receiver);
    const close = feedback.getByRole("button", { name: "关闭提示" });
    expect(close).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(view.queryByRole("alert")).not.toBeInTheDocument();
    expect(view.getByRole("button", { name: "重新读取" })).toHaveFocus();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
    expect(
      calls.filter((call) => call.url.includes("/reconcile")),
    ).toHaveLength(0);
  });

  it("states one whole-candidate validation refusal inside the card", async () => {
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`
      ) {
        return jsonResponse(
          {
            error: {
              code: "invalid_request",
              details: {
                objectKind: "Webhook",
                reason: "candidate_validation_failed",
              },
            },
          },
          400,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    const save = view.getByRole("button", { name: "保存" });
    await userEvent.click(save);

    // A whole-candidate refusal names no field and stays in the card's own
    // review overlay; the typed values, the opened block and the scroll area
    // are untouched.
    const feedback = within(await view.findByRole("alert"));
    expect(feedback.getByText("未保存", { exact: true })).toBeVisible();
    expect(
      feedback.getByText("完整配置校验未通过。请修正配置后再保存。"),
    ).toBeVisible();
    expect(attempts).toHaveValue("7");
    expect(await view.findByText("超时与重试")).toBeVisible();
    const close = feedback.getByRole("button", { name: "关闭提示" });
    expect(close).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(view.queryByRole("alert")).not.toBeInTheDocument();
    expect(save).toHaveFocus();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(1);
  });

  it("says 已确认 only when the original request receipt confirms the refusal", async () => {
    let submissionId: string | null = null;
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`
      ) {
        submissionId = (call.body as { submissionId: string }).submissionId;
        throw new TypeError("network lost after the refusal");
      }
      if (
        call.method === "GET" &&
        call.url.startsWith("/api/system/settings/reconcile")
      ) {
        return jsonResponse({
          state: "NOT_COMMITTED",
          committed: false,
          submissionId,
          webhookReceipt: {
            action: "guided_update",
            objectId: WEBHOOK_ID,
            sourceId: null,
            baselineRevisionId: ACTIVE_REVISION,
            baselineVersion: 3,
            code: "invalid_request",
            reason: "candidate_validation_failed",
          },
          sideEffects: "none",
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "6");
    await userEvent.click(view.getByRole("button", { name: "保存" }));

    const feedback = within(await view.findByRole("alert"));
    expect(feedback.getByText("已确认：本次未保存")).toBeVisible();
    expect(
      feedback.getByText("完整配置校验未通过。请修正配置后再保存。"),
    ).toBeVisible();
    expect(attempts).toHaveValue("6");
    expect(
      calls.filter(
        (call) =>
          call.method === "PUT" &&
          call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`),
      ),
    ).toHaveLength(1);
  });

  it("times out a lost creation receipt without a jump or a second write", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let publishes = 0;
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks`
      ) {
        publishes += 1;
        return new Promise<Response>(() => {});
      }
      if (
        call.method === "GET" &&
        call.url.startsWith("/api/system/settings/reconcile")
      ) {
        return jsonResponse({ state: "UNRESOLVED", committed: false });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const rendered = renderApp("/operations/notifications/webhooks/new");
    const view = within(await dialog());
    await userEvent.type(view.getByLabelText("标识符"), "timeout-webhook");
    await userEvent.type(
      view.getByLabelText("HTTPS 接收地址"),
      "https://example.invalid/hooks/timeout",
    );
    await userEvent.type(
      view.getByLabelText("密钥环境变量"),
      "MEDIAFLOW_WEBHOOK_SECRET",
    );
    await userEvent.click(view.getAllByRole("checkbox")[0]);
    await userEvent.click(view.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 12_000,
    });
    expect(rendered.router.state.location.pathname).toBe(
      "/operations/notifications",
    );
    expect(
      screen.getByText("操作超时，请以实际页面为准", { exact: true }),
    ).toBeVisible();
    expect(publishes).toBe(1);
  }, 20_000);
});

describe("[Task65.2] Notification outcome handoff", () => {
  it("keeps the settled save when the read-back inventory fails", async () => {
    let reads = 0;
    recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`)
      ) {
        return jsonResponse({
          revisionId: "revision-active-3",
          version: 4,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          webhook: webhookDocument({ maxAttempts: 7 }),
        });
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        reads += 1;
        // The first read is this opening's own inventory; the read-back after
        // the published save is the one that fails.
        if (reads > 1) {
          return jsonResponse(
            {
              error: {
                code: "service_unavailable",
                message: "unavailable",
              },
            },
            503,
          );
        }
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    await userEvent.click(view.getByRole("button", { name: "保存" }));

    // The known save result survives a failed read-back, and the read is
    // offered again without repeating the write.
    await expect(
      screen.findByText(`已保存 Webhook「${WEBHOOK_ID}」。`, { exact: true }),
    ).resolves.toBeVisible();
    // The list states its own bounded read failure beside the known result.
    await expect(
      screen.findByRole("button", { name: "重新读取" }),
    ).resolves.toBeEnabled();
  });

  it("[PATCH-20261214-2] adopts the silent read-only retry after a failed saved readback", async () => {
    let listReads = 0;
    let writes = 0;
    const updatedList = () => listPayloadAtRevision("revision-active-3", 4);
    const { calls } = recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`)
      ) {
        writes += 1;
        return jsonResponse({
          revisionId: "revision-active-3",
          version: 4,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          webhook: webhookDocument({ maxAttempts: 7 }),
        });
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        listReads += 1;
        if (listReads === 2) {
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        if (listReads >= 3) return jsonResponse(updatedList());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    await userEvent.click(view.getByRole("button", { name: "保存" }));

    const notice = await screen.findByText(
      `已保存 Webhook「${WEBHOOK_ID}」。`,
      { exact: true },
    );
    expect(notice).toBeVisible();
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    await waitFor(() => expect(listReads).toBe(2));
    // The same request's one silent read restores the real list without a
    // manual retry and without replaying the write or the notice.
    await waitFor(() => expect(screen.queryByText("清单读取失败")).toBeNull(), {
      timeout: 3_000,
    });
    expect(listReads).toBe(3);
    expect(screen.getByText(`已保存 Webhook「${WEBHOOK_ID}」。`)).toBeVisible();
    expect(writes).toBe(1);
    expect(
      calls.filter(
        (call) =>
          call.method === "PUT" &&
          call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`),
      ),
    ).toHaveLength(1);
  });

  it("[PATCH-20261214-2] manual readback retries keep old-version results and expire older callbacks", async () => {
    let listReads = 0;
    const newerList = () => listPayloadAtRevision("revision-active-3", 4);
    const behindActive = {
      revisionId: ACTIVE_REVISION,
      version: 3,
      revisionSequence: 2,
      status: "active",
    };
    recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`)
      ) {
        return jsonResponse({
          revisionId: "revision-active-3",
          version: 4,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          webhook: webhookDocument({ maxAttempts: 7 }),
        });
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        listReads += 1;
        if (listReads === 2) {
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        if (listReads === 3) {
          return jsonResponse(
            listPayload({ activeConfiguration: behindActive }),
          );
        }
        if (listReads >= 4) {
          return jsonResponse(newerList());
        }
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    await userEvent.click(view.getByRole("button", { name: "保存" }));

    await screen.findByText("清单读取失败");
    const retry = screen.getByRole("button", { name: "重新读取" });
    await userEvent.click(retry);
    expect(await screen.findByText("清单尚未更新")).toBeVisible();
    await userEvent.click(
      await screen.findByRole("button", { name: "重新读取" }),
    );
    await waitFor(() => expect(screen.queryByText("清单尚未更新")).toBeNull());
    expect(listReads).toBe(4);
    // The earlier failure's silent callback is expired by the manual retries.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_150));
    });
    expect(listReads).toBe(4);
    expect(screen.queryByText("清单读取失败")).toBeNull();
  });

  it("[PATCH-20261214-2] a failed manual readback retry schedules no further automatic read", async () => {
    let listReads = 0;
    let writes = 0;
    const updatedList = () => listPayloadAtRevision("revision-active-3", 4);
    recordingFetch((call) => {
      if (
        call.method === "PUT" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`)
      ) {
        writes += 1;
        return jsonResponse({
          revisionId: "revision-active-3",
          version: 4,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          webhook: webhookDocument({ maxAttempts: 7 }),
        });
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        listReads += 1;
        if (listReads >= 2 && listReads <= 4) {
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        return jsonResponse(updatedList());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/editor/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.click(
      await view.findByText("超时与重试", { selector: "summary span" }),
    );
    const attempts = await view.findByLabelText("最大尝试次数");
    await userEvent.clear(attempts);
    await userEvent.type(attempts, "7");
    await userEvent.click(view.getByRole("button", { name: "保存" }));

    await screen.findByText(`已保存 Webhook「${WEBHOOK_ID}」。`, {
      exact: true,
    });
    // First readback (2) fails, then its one automatic readback (3) fails.
    await screen.findByText("清单读取失败");
    await waitFor(() => expect(listReads).toBe(3), { timeout: 3_000 });
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(listReads).toBe(4));
    expect(await screen.findByText("清单读取失败")).toBeVisible();
    expect(screen.getByRole("button", { name: "重新读取" })).toBeEnabled();
    // The manual read's failure schedules no second automatic readback.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_150));
    });
    expect(listReads).toBe(4);
    expect(screen.getByText("清单读取失败")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() => expect(screen.queryByText("清单读取失败")).toBeNull());
    expect(listReads).toBe(5);
    expect(writes).toBe(1);
    expect(
      screen.getByText(`已保存 Webhook「${WEBHOOK_ID}」。`, { exact: true }),
    ).toBeVisible();
  });

  it.each([
    ["before", false],
    ["after", true],
  ])(
    "[PATCH-20261214-2] presents a missing-object readback failure %s the card exits",
    async (_timing, afterClose) => {
      let listReads = 0;
      let writes = 0;
      let missing = false;
      const held = heldResponse();
      const updatedList = () => listPayloadAtRevision("revision-active-3", 4);
      recordingFetch(async (call) => {
        if (
          call.method === "PUT" &&
          call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`)
        ) {
          writes += 1;
          return jsonResponse({
            revisionId: "revision-active-3",
            version: 4,
            publishedFromRevisionId: ACTIVE_REVISION,
            publishedFromVersion: 3,
            webhook: webhookDocument({ maxAttempts: 7 }),
          });
        }
        if (
          missing &&
          call.method === "GET" &&
          call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}`
        ) {
          return jsonResponse({ error: { code: "not_found" } }, 404);
        }
        if (
          call.method === "GET" &&
          call.url === "/api/operations/notifications/webhooks"
        ) {
          listReads += 1;
          if (listReads === 2) return jsonResponse(updatedList());
          if (listReads === 3) {
            if (afterClose) await held.gate;
            return jsonResponse(
              { error: { code: "service_unavailable" } },
              503,
            );
          }
          if (listReads >= 4) {
            return jsonResponse(
              listPayloadAtRevision("revision-active-3", 4, {
                items: [],
                total: 0,
              }),
            );
          }
        }
        return undefined;
      });
      authStore.setToken(TOKEN);
      renderApp("/operations/notifications");
      await screen.findByRole("heading", { name: WEBHOOK_ID });
      await userEvent.click(screen.getByRole("button", { name: "编辑定义" }));
      const editView = within(await dialog());
      const address = await editView.findByLabelText("HTTPS 接收地址");
      await userEvent.clear(address);
      await userEvent.type(
        address,
        "https://example.invalid/hooks/edited-for-missing",
      );
      await userEvent.click(editView.getByRole("button", { name: "保存" }));
      await screen.findByText(`已保存 Webhook「${WEBHOOK_ID}」。`, {
        exact: true,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(listReads).toBe(2));
      missing = true;

      await userEvent.click(screen.getByRole("button", { name: "查看定义" }));
      const missingCard = within(await dialog());
      expect(
        await missingCard.findByText("这个 Webhook 定义已不在当前配置中"),
      ).toBeVisible();
      await waitFor(() => expect(listReads).toBe(3));
      expect(
        document.getElementById(`notification-definition-${WEBHOOK_ID}`),
      ).not.toBeNull();
      await userEvent.click(missingCard.getByRole("button", { name: "关闭" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      if (afterClose) held.release();

      expect(await screen.findByText("清单读取失败")).toBeVisible();
      expect(
        document.getElementById(`notification-definition-${WEBHOOK_ID}`),
      ).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
      expect(await screen.findByText("还没有 Webhook 定义。")).toBeVisible();
      await waitFor(() =>
        expect(screen.queryByText("清单读取失败")).toBeNull(),
      );
      expect(listReads).toBe(4);
      expect(writes).toBe(1);
    },
  );

  it("never invents a published row the bounded inventory did not return", async () => {
    recordingFetch((call) => {
      if (
        call.method === "POST" &&
        call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}/copy`)
      ) {
        return jsonResponse({
          revisionId: "revision-active-3",
          version: 4,
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          object: webhookDocument({ id: "beyond-the-page", enabled: false }),
        });
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        return jsonResponse(
          listPayload({
            activeConfiguration: {
              revisionId: ACTIVE_REVISION,
              version: 4,
              revisionSequence: 3,
              status: "active",
            },
          }),
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp(`/operations/notifications/copy/${WEBHOOK_ID}`);
    const view = within(await dialog());
    await userEvent.clear(await view.findByLabelText("标识符"));
    await userEvent.type(view.getByLabelText("标识符"), "beyond-the-page");
    await userEvent.click(view.getByRole("button", { name: "保存" }));
    await expect(
      screen.findByText("已保存停用副本「beyond-the-page」。", {
        exact: true,
      }),
    ).resolves.toBeVisible();
    // The bounded page still contains only the definitions it really returned.
    expect(screen.queryByText("beyond-the-page", { exact: true })).toBeNull();
    expect(
      document.getElementById("notification-definition-beyond-the-page"),
    ).toBeNull();
  });
});

describe("[Task65.1] Notification card opening", () => {
  const DELIVERY_ID = "delivery-opening-1";
  const definitionUrl = `/api/operations/notifications/webhooks/${WEBHOOK_ID}`;
  const deliveryUrl = `/api/operations/notifications/deliveries/${DELIVERY_ID}`;

  /**
   * The exact bounded delivery-detail document the real API publishes: the
   * one delivery, its lease, its advertised recovery and its transports.
   */
  function deliveryDetailPayload(
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      deliveryId: DELIVERY_ID,
      webhookId: WEBHOOK_ID,
      eventType: "task.failed",
      eventId: "task:task-1:failed",
      status: "dead-letter",
      attempts: 3,
      failureCategory: "http_400",
      responseStatus: 400,
      nextAttemptAt: "2026-12-04T00:24:00Z",
      createdAt: "2026-12-04T00:20:00Z",
      updatedAt: "2026-12-04T00:24:00Z",
      deliveredAt: null,
      lease: { state: "not_leased" },
      knownEffects: "the receiver may have processed one request",
      retrySafe: true,
      nextAction: "the receiver must tolerate a duplicate",
      recovery: {
        availableActions: ["requeue-dead-letter"],
        reason: "the delivery reached the terminal dead-letter state",
        actions: [
          {
            name: "requeue-dead-letter",
            durableState:
              "the delivery returns to pending with the same identity; attempts are reset",
            sideEffects:
              "no new delivery and no media, Task, Job, schedule or Storage change",
            retrySafe: true,
            duplicateImplication:
              "the receiver may process the event more than once (at-least-once)",
            nextAction: "explicitly requeue, then refresh",
          },
        ],
      },
      actions: {
        requeue: {
          available: true,
          reason: null,
          method: "POST",
          path: `/api/notifications/${DELIVERY_ID}/requeue`,
          requiresConfirmation: true,
          sideEffects: "delivery_queue_state_only",
          durableOutcome:
            "the dead-letter delivery returns to pending with the same identity",
          nextAction: "confirm the exact delivery",
        },
        resolveStale: null,
      },
      ...overrides,
    };
  }

  function deliveryListPayload(
    status = "dead-letter",
  ): Record<string, unknown> {
    return {
      limit: 20,
      status: status === "all" ? null : status,
      items: [
        {
          deliveryId: DELIVERY_ID,
          webhookId: WEBHOOK_ID,
          eventType: "task.failed",
          eventId: "task:task-1:failed",
          status,
          attempts: status === "pending" ? 0 : 3,
          failureCategory: status === "dead-letter" ? "http_400" : null,
          responseStatus: status === "dead-letter" ? 400 : null,
          nextAttemptAt: "2026-12-04T00:24:00Z",
          createdAt: "2026-12-04T00:20:00Z",
          updatedAt: "2026-12-04T00:24:00Z",
          deliveredAt: null,
        },
      ],
      previous_cursor: null,
      next_cursor: null,
    };
  }

  it("opens a fast definition read directly without painting a compact card", async () => {
    const { calls } = recordingFetch();
    authStore.setToken(TOKEN);
    await openDefinitionView();
    const view = within(await dialog());
    expect(
      await view.findByRole("heading", { name: "查看定义" }),
    ).toBeVisible();
    expect(view.getByText("HTTPS 接收地址")).toBeVisible();
    // The compact mark never painted, and the card did not open a second read.
    expect(screen.queryByText("加载中")).toBeNull();
    expect(
      calls.filter(
        (call) => call.method === "GET" && call.url === definitionUrl,
      ),
    ).toHaveLength(1);
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });

  it("shows the compact card for a slow definition read and closes back to its entry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = heldResponse();
    let released = false;
    recordingFetch(async (call) => {
      if (call.method === "GET" && call.url === definitionUrl) {
        await held.gate;
        released = true;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    await openDefinitionView();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 20));
    const compact = await screen.findByRole("dialog");
    expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS - 200));
    // Still the same compact card inside its own minimum.
    expect(screen.getByRole("dialog")).toBe(compact);
    expect(released).toBe(false);
    held.release();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 60));
    const settled = await screen.findByRole("dialog");
    expect(
      await within(settled).findByRole("heading", { name: "查看定义" }),
    ).toBeVisible();
    // The same card handed over: the leaving loading mark completes its own
    // exit inside this card instead of a second card replacing it.
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_LEAVING_MS));
    expect(screen.queryByText("加载中")).toBeNull();
  });

  it("times out at eight seconds, drops the late answer and reopens from the entry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = heldResponse();
    const { calls } = recordingFetch(async (call) => {
      if (call.method === "GET" && call.url === definitionUrl) {
        await held.gate;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = await openDefinitionView();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_DEADLINE_MS + 40));
    const timedOut = await screen.findByRole("dialog");
    expect(within(timedOut).getByRole("alert")).toHaveTextContent("加载超时");
    expect(
      within(timedOut).queryByRole("button", { name: "发送签名测试" }),
    ).toBeNull();
    held.release();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    // The late answer never opens content that no longer has an intent.
    expect(screen.queryByText("发送签名测试")).toBeNull();
    await userEvent.click(
      within(timedOut).getByRole("button", { name: "关闭" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/notifications"),
    );
    expect(
      calls.filter(
        (call) => call.method === "GET" && call.url === definitionUrl,
      ),
    ).toHaveLength(1);
  });

  it("keeps a read failed definition in a close-only card and rereads on reopen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let attempts = 0;
    recordingFetch((call) => {
      if (call.method === "GET" && call.url === definitionUrl) {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = await openDefinitionView();
    // A read that fails inside the silent window shows its failure mark
    // directly: there is no content to hand over, so nothing flashes.
    const failed = within(await dialog());
    expect(failed.getByRole("alert")).toHaveTextContent("加载失败");
    expect(failed.queryByRole("button", { name: "发送签名测试" })).toBeNull();
    await userEvent.click(failed.getByRole("button", { name: "关闭" }));
    await act(() => vi.advanceTimersByTimeAsync(WORKSPACE_CARD_EXIT_MS));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/notifications"),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "查看定义" }),
    );
    const reopened = within(await dialog());
    expect(
      await reopened.findByRole("heading", { name: "查看定义" }),
    ).toBeVisible();
    expect(attempts).toBe(2);
  });

  it("dismisses a create deep link with Escape during the silent stage without painting a card", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    recordingFetch(async (call) => {
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        await held;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/notifications/webhooks/new");
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/notifications"),
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 40));
    // The dismissed opening never paints its card, even though the inventory
    // read it started is still in flight.
    expect(screen.queryByRole("dialog")).toBeNull();
    release();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "新建 Webhook" }),
    ).toBeInTheDocument();
  });

  it("opens the editor with the same bounded card on a definite read failure and rereads after closing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let attempts = 0;
    recordingFetch((call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}`
      ) {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      `/operations/notifications/editor/${WEBHOOK_ID}`,
    );
    const failed = within(await dialog());
    expect(failed.getByRole("alert")).toHaveTextContent("加载失败");
    // A 503 is a failed read, never a claim that the definition is gone.
    expect(
      failed.queryByText(/当前生效配置不包含这个 Webhook 定义/),
    ).toBeNull();
    expect(failed.queryByRole("button", { name: "保存" })).toBeNull();
    await userEvent.click(failed.getByRole("button", { name: "关闭" }));
    await act(() => vi.advanceTimersByTimeAsync(WORKSPACE_CARD_EXIT_MS));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/notifications"),
    );
    const editLink = await waitFor(() => {
      const element = document.getElementById(
        `notification-edit-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("edit link not rendered");
      return element;
    });
    await userEvent.click(editLink);
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 40));
    const reopened = within(await dialog());
    expect(await reopened.findByLabelText("HTTPS 接收地址")).toBeVisible();
    // Reopening starts a new read of its own instead of joining the old one.
    expect(attempts).toBe(2);
  });

  it("dismisses a definition opening with Escape during the silent stage without painting a card", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { calls } = recordingFetch(async (call) => {
      if (
        call.method === "GET" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}`
      ) {
        await held;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/notifications");
    const view = await screen.findByRole("button", { name: "查看定义" });
    view.focus();
    await router.navigate({ to: "/operations/notifications" });
    // The first half second owns no layer at all: the list keeps its focus.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view);
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/operations/notifications"),
    );
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 40));
    // The dismissed opening never paints its card, even though its read is
    // still in flight.
    expect(screen.queryByRole("dialog")).toBeNull();
    release();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS * 2));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view);
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" && /notifications|webhooks/.test(call.url),
      ),
    ).toEqual([]);
  });

  it("opens the exact recovery confirmation without a command and cancels back to its row", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        return jsonResponse(deliveryDetailPayload());
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = await openDeliveryView();
    const detail = within(await dialog());
    // The eligible detail follows the fixed design: one cancel and one
    // recovery action, with no duplicate list link.
    expect(detail.getByRole("button", { name: "取消" })).toBeVisible();
    expect(detail.queryByRole("link", { name: "返回投递列表" })).toBeNull();
    expect(detail.queryByRole("button", { name: "关闭" })).toBeNull();
    await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
    const confirmationDialog = await screen.findByRole("dialog", {
      name: `重新入队 ${DELIVERY_ID}`,
    });
    const confirmation = within(confirmationDialog);
    // The switched card itself owns initial focus, so the key that opened it
    // cannot repeat into the confirmation button.
    await waitFor(() => expect(confirmationDialog).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
    expect(confirmation.getByText(DELIVERY_ID, { exact: true })).toBeVisible();
    expect(confirmation.getByText(WEBHOOK_ID, { exact: true })).toBeVisible();
    expect(
      confirmation.getByText("接收端可能收到重复通知。", { exact: true }),
    ).toBeVisible();
    expect(calls.some((call) => call.method !== "GET")).toBe(false);

    await userEvent.click(confirmation.getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/operations/notifications/deliveries",
      ),
    );
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });

  it("submits one exact recovery only after confirmation and reads the list back", async () => {
    let listStatus = "dead-letter";
    const { calls } = recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        return jsonResponse(deliveryDetailPayload());
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload(listStatus));
      }
      if (
        call.method === "POST" &&
        call.url === `/api/notifications/${DELIVERY_ID}/requeue`
      ) {
        listStatus = "pending";
        return jsonResponse({
          action: "requeue-dead-letter",
          outcome: "success",
          deliveryId: DELIVERY_ID,
          previousStatus: "dead-letter",
          status: "pending",
          attempts: 0,
          durableState: "dead_letter_requeued_same_identity",
          sideEffects: "delivery_queue_state_only_no_new_row_no_media_change",
          retrySafe: true,
          atLeastOnce: "the receiver may process the event more than once",
          nextAction: "the worker will retry it",
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = await openDeliveryView();
    const detail = within(await dialog());
    await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
    const confirmation = within(
      await screen.findByRole("dialog", {
        name: `重新入队 ${DELIVERY_ID}`,
      }),
    );
    const confirm = confirmation.getByRole("button", {
      name: "确认重新入队",
    });
    await userEvent.dblClick(confirm);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/operations/notifications/deliveries",
      ),
    );
    expect(
      await screen.findByText("已将投递重新入队。", { exact: true }),
    ).toBeVisible();
    const posts = calls.filter(
      (call) =>
        call.method === "POST" &&
        call.url === `/api/notifications/${DELIVERY_ID}/requeue`,
    );
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      expectedStatus: "dead-letter",
      expectedUpdatedAt: "2026-12-04T00:24:00Z",
    });
  });

  it("keeps the retained rows and blocks activation while a recovery readback is held", async () => {
    const held = heldResponse();
    let requeued = false;
    let heldReadStarted = false;
    recordingFetch(async (call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        return jsonResponse(deliveryDetailPayload());
      }
      if (
        call.method === "POST" &&
        call.url === `/api/notifications/${DELIVERY_ID}/requeue`
      ) {
        requeued = true;
        return jsonResponse({
          action: "requeue-dead-letter",
          outcome: "success",
          deliveryId: DELIVERY_ID,
          previousStatus: "dead-letter",
          status: "pending",
          attempts: 0,
          durableState: "dead_letter_requeued_same_identity",
          sideEffects: "delivery_queue_state_only_no_new_row_no_media_change",
          retrySafe: true,
          atLeastOnce: "the receiver may process the event more than once",
          nextAction: "the worker will retry it",
        });
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        const status =
          new URL(call.url, "http://localhost").searchParams.get("status") ??
          "all";
        if (status === "pending") {
          return jsonResponse(deliveryListPayload("pending"));
        }
        if (requeued) {
          heldReadStarted = true;
          await held.gate;
          return jsonResponse({
            ...deliveryListPayload("dead-letter"),
            items: [],
          });
        }
        return jsonResponse(deliveryListPayload("dead-letter"));
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = await openDeliveryView();
    const detail = within(await dialog());
    await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
    const confirmation = within(
      await screen.findByRole("dialog", {
        name: `重新入队 ${DELIVERY_ID}`,
      }),
    );
    await userEvent.click(
      confirmation.getByRole("button", { name: "确认重新入队" }),
    );
    expect(
      await screen.findByText("已将投递重新入队。", { exact: true }),
    ).toBeVisible();
    await waitFor(() => expect(heldReadStarted).toBe(true));

    const retained = document.getElementById(
      `notification-delivery-${DELIVERY_ID}`,
    );
    expect(retained).not.toBeNull();
    const viewButton = within(retained as HTMLElement).getByRole("button", {
      name: "查看投递",
    });
    await userEvent.click(viewButton);
    expect(screen.queryByRole("dialog")).toBeNull();
    held.release();
    await waitFor(() =>
      expect(screen.getByText("暂无投递记录。")).toBeVisible(),
    );
    expect(
      document.getElementById(`notification-delivery-${DELIVERY_ID}`),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.state.location.pathname).toBe(
      "/operations/notifications/deliveries",
    );
  });

  it("keeps a conflicting recovery on its card until the unchanged delivery is checked", async () => {
    let attempts = 0;
    recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        return jsonResponse(deliveryDetailPayload());
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload());
      }
      if (
        call.method === "POST" &&
        call.url === `/api/notifications/${DELIVERY_ID}/requeue`
      ) {
        attempts += 1;
        if (attempts === 1) {
          return jsonResponse(
            { error: { code: "notification_delivery_conflict" } },
            409,
          );
        }
        return jsonResponse({
          action: "requeue-dead-letter",
          outcome: "success",
          deliveryId: DELIVERY_ID,
          previousStatus: "dead-letter",
          status: "pending",
          attempts: 0,
          durableState: "dead_letter_requeued_same_identity",
          sideEffects: "delivery_queue_state_only_no_new_row_no_media_change",
          retrySafe: true,
          atLeastOnce: "the receiver may process the event more than once",
          nextAction: "the worker will retry it",
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    await openDeliveryView();
    const detail = within(await dialog());
    await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
    const confirmation = within(
      await screen.findByRole("dialog", {
        name: `重新入队 ${DELIVERY_ID}`,
      }),
    );
    await userEvent.click(
      confirmation.getByRole("button", { name: "确认重新入队" }),
    );
    const conflictNotice = await confirmation.findByRole("alert");
    expect(
      within(conflictNotice).getByText("投递状态或租约已变化，未恢复"),
    ).toBeVisible();
    const confirm = confirmation.getByRole("button", {
      name: "确认重新入队",
    });
    expect(confirm).toBeDisabled();
    expect(attempts).toBe(1);

    const check = confirmation.getByRole("button", {
      name: "核对当前投递",
    });
    // The closeable in-card notice leaves the footer in place and returns the
    // keyboard to the only legal next action.
    await userEvent.click(
      within(conflictNotice).getByRole("button", { name: "关闭提示" }),
    );
    expect(check).toHaveFocus();
    // The operator is still holding Enter when the check answers. Focus moves
    // to confirm, but that same key cannot submit the recovery.
    fireEvent.keyDown(check, { key: "Enter" });
    fireEvent.click(check);
    await waitFor(() => expect(confirm).toBeEnabled());
    expect(confirm).toHaveFocus();
    expect(
      await screen.findByText("已核对当前投递", { exact: true }),
    ).toBeVisible();
    expect(confirmation.queryByText("投递状态或租约已变化，未恢复")).toBeNull();
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(confirm);
    expect(attempts).toBe(1);
    fireEvent.keyUp(window, { key: "Enter" });
    await waitFor(() => expect(confirm).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(confirm);
    expect(
      await screen.findByText("已将投递重新入队。", { exact: true }),
    ).toBeVisible();
    expect(attempts).toBe(2);
  });

  it("does not submit an old recovery after the checked delivery changed", async () => {
    let reads = 0;
    recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        reads += 1;
        return jsonResponse(
          reads === 1
            ? deliveryDetailPayload()
            : deliveryDetailPayload({
                status: "pending",
                updatedAt: "2026-12-04T00:30:00Z",
                attempts: 0,
                failureCategory: null,
                responseStatus: null,
                lease: { state: "not_leased" },
                recovery: {
                  availableActions: [],
                  reason: "This delivery is pending automatic delivery.",
                  actions: [],
                },
                actions: {},
              }),
        );
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload());
      }
      if (
        call.method === "POST" &&
        call.url === `/api/notifications/${DELIVERY_ID}/requeue`
      ) {
        return jsonResponse(
          { error: { code: "notification_delivery_conflict" } },
          409,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    await openDeliveryView();
    const detail = within(await dialog());
    await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
    const confirmation = within(
      await screen.findByRole("dialog", {
        name: `重新入队 ${DELIVERY_ID}`,
      }),
    );
    await userEvent.click(
      confirmation.getByRole("button", { name: "确认重新入队" }),
    );
    expect(
      await confirmation.findByText("投递状态或租约已变化，未恢复"),
    ).toBeVisible();
    await userEvent.click(
      confirmation.getByRole("button", { name: "核对当前投递" }),
    );
    await waitFor(() => expect(reads).toBe(2));
    expect(
      await confirmation.findByText("当前投递已变化，未恢复"),
    ).toBeVisible();
    expect(
      confirmation.getByRole("button", { name: "确认重新入队" }),
    ).toBeDisabled();
  });

  it("sends a rejected 401 check through formal sign-in and keeps a 403 session", async () => {
    let detailReads = 0;
    let writes = 0;
    recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        detailReads += 1;
        if (detailReads === 2) {
          return jsonResponse({ error: { code: "unauthorized" } }, 401);
        }
        return jsonResponse(deliveryDetailPayload());
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload());
      }
      if (
        call.method === "POST" &&
        call.url === `/api/notifications/${DELIVERY_ID}/requeue`
      ) {
        writes += 1;
        return jsonResponse(
          { error: { code: "notification_delivery_conflict" } },
          409,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = await openDeliveryView();
    const detail = within(await dialog());
    await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
    const confirmation = within(
      await screen.findByRole("dialog", {
        name: `重新入队 ${DELIVERY_ID}`,
      }),
    );
    await userEvent.click(
      confirmation.getByRole("button", { name: "确认重新入队" }),
    );
    expect(
      await confirmation.findByText("投递状态或租约已变化，未恢复"),
    ).toBeVisible();
    await userEvent.click(
      confirmation.getByRole("button", { name: "核对当前投递" }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    expect(authStore.getToken()).toBeNull();
    expect(authStore.getIntendedPath()).toBe(
      "/operations/notifications/deliveries",
    );
    expect(authStore.getIntendedSearch()).toBeNull();
    // The check was a read; only the one rejected confirmation wrote.
    expect(writes).toBe(1);
  });

  it("keeps the session and explains a 403 while checking the delivery", async () => {
    let detailReads = 0;
    recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        detailReads += 1;
        if (detailReads === 2) {
          return jsonResponse({ error: { code: "forbidden" } }, 403);
        }
        return jsonResponse(deliveryDetailPayload());
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload());
      }
      if (
        call.method === "POST" &&
        call.url === `/api/notifications/${DELIVERY_ID}/requeue`
      ) {
        return jsonResponse(
          { error: { code: "notification_delivery_conflict" } },
          409,
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    await openDeliveryView();
    const detail = within(await dialog());
    await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
    const confirmation = within(
      await screen.findByRole("dialog", {
        name: `重新入队 ${DELIVERY_ID}`,
      }),
    );
    await userEvent.click(
      confirmation.getByRole("button", { name: "确认重新入队" }),
    );
    expect(
      await confirmation.findByText("投递状态或租约已变化，未恢复"),
    ).toBeVisible();
    await userEvent.click(
      confirmation.getByRole("button", { name: "核对当前投递" }),
    );
    expect(
      await confirmation.findByText("当前账号不能读取这条投递", {
        exact: true,
      }),
    ).toBeVisible();
    expect(authStore.getToken()).toBe(TOKEN);
    expect(
      confirmation.getByRole("button", { name: "确认重新入队" }),
    ).toBeDisabled();
  });

  it("opens a slow delivery read in the same card and keeps its close back to the filtered list", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = heldResponse();
    const { calls } = recordingFetch(async (call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        await held.gate;
        return jsonResponse(deliveryDetailPayload());
      }

      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse({
          limit: 20,
          status: null,
          items: [
            {
              deliveryId: DELIVERY_ID,
              webhookId: WEBHOOK_ID,
              eventType: "task.failed",
              eventId: "task:task-1:failed",
              status: "dead-letter",
              attempts: 3,
              failureCategory: "http_400",
              responseStatus: 400,
              nextAttemptAt: "2026-12-04T00:24:00Z",
              createdAt: "2026-12-04T00:20:00Z",
              updatedAt: "2026-12-04T00:24:00Z",
              deliveredAt: null,
            },
          ],
          previous_cursor: null,
          next_cursor: null,
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    await openDeliveryView();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_REVEAL_MS + 20));
    const compact = await screen.findByRole("dialog");
    expect(within(compact).getByRole("status")).toHaveTextContent("加载中");
    held.release();
    await act(() => vi.advanceTimersByTimeAsync(CARD_OPENING_MINIMUM_MS + 60));
    const settled = within(await dialog());
    // The design's card states the status once, in the identity row above the
    // facts; the row's own next step is the only other line.
    expect(settled.getAllByText("死信")).toHaveLength(1);
    expect(settled.getByRole("button", { name: "重新入队" })).toBeEnabled();
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
    expect(calls.filter((call) => call.url === deliveryUrl)).toHaveLength(1);
  });

  it(
    "keeps the recovery progress for its minimum and closes on the eight second timeout",
    { timeout: 15_000 },
    async () => {
      const held = heldResponse();
      const { calls } = recordingFetch(async (call) => {
        if (call.method === "GET" && call.url === deliveryUrl) {
          return jsonResponse(deliveryDetailPayload());
        }
        if (
          call.method === "GET" &&
          call.url.startsWith("/api/notifications?")
        ) {
          return jsonResponse(deliveryListPayload());
        }
        if (
          call.method === "POST" &&
          call.url === `/api/notifications/${DELIVERY_ID}/requeue`
        ) {
          await held.gate;
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        return undefined;
      });
      authStore.setToken(TOKEN);
      const { router } = await openDeliveryView();
      const detail = within(await dialog());
      await userEvent.click(detail.getByRole("button", { name: "重新入队" }));
      const confirmation = within(
        await screen.findByRole("dialog", {
          name: `重新入队 ${DELIVERY_ID}`,
        }),
      );
      await userEvent.click(
        confirmation.getByRole("button", { name: "确认重新入队" }),
      );
      const posts = () =>
        calls.filter(
          (call) =>
            call.method === "POST" &&
            call.url === `/api/notifications/${DELIVERY_ID}/requeue`,
        );
      expect(posts()).toHaveLength(1);
      // Nothing is painted on the main button during its silent half second.
      expect(
        confirmation.getByRole("button", { name: "确认重新入队" }),
      ).toBeVisible();
      const progressButton = await confirmation.findByRole(
        "button",
        { name: "正在恢复" },
        { timeout: 1_500 },
      );
      expect(progressButton).toBeVisible();
      expect(progressButton).toHaveFocus();
      // Two seconds later the painted progress is still the only status shown;
      // the request has not received a confirmed result.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(
        confirmation.getByRole("button", { name: "正在恢复" }),
      ).toHaveFocus();
      // At eight seconds without proof the card closes with the fixed
      // timeout statement and never claims the recovery happened.
      expect(
        await screen.findByText(
          "操作超时，请以实际页面为准",
          {},
          { timeout: 9_000 },
        ),
      ).toBeVisible();
      await waitFor(() =>
        expect(router.state.location.pathname).toBe(
          "/operations/notifications/deliveries",
        ),
      );
      // The late 503 never changes the timeout statement or sends another write.
      held.release();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(
        screen.getByText("操作超时，请以实际页面为准", { exact: true }),
      ).toBeVisible();
      expect(posts()).toHaveLength(1);
    },
  );

  it("states the delivery facts and its recent result in the identity row and one column", async () => {
    recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        return jsonResponse(deliveryDetailPayload());
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload("dead-letter"));
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    await openDeliveryView();
    const card = await dialog();
    const view = within(card);
    // The event name and the status sit in the identity row; the webhook, the
    // delivery identity, the update time, the attempts and the latest result
    // are the facts. The long identity never occupies the heading area.
    expect(view.getByText("任务失败", { selector: "strong" })).toBeVisible();
    expect(view.getByText("死信", { exact: true })).toBeVisible();
    expect(view.getByText("Webhook")).toBeVisible();
    expect(view.getByText("投递标识")).toBeVisible();
    expect(view.getByText("更新时间")).toBeVisible();
    expect(view.getByText("已尝试")).toBeVisible();
    expect(view.getByText("最近结果")).toBeVisible();
    expect(
      view.getByText("接收端返回 HTTP 400", { exact: true }),
    ).toBeVisible();
    // The delivery card no longer carries a diagnostics block or its manual
    // reread; the identity row and facts are the whole first screen.
    expect(card.querySelector(".mf-notification-diagnostics")).toBeNull();
    const identity = card.querySelector(".mf-notification-identity");
    if (identity === null) throw new Error("no identity row");
    expect(identity.textContent).not.toContain(DELIVERY_ID);
    const facts = card.querySelector(".mf-notification-facts");
    if (facts === null) throw new Error("no facts column");
    expect(within(facts as HTMLElement).getByText(DELIVERY_ID)).toBeVisible();
    expect(
      within(facts as HTMLElement)
        .getAllByRole("term")
        .map((node) => node.textContent),
    ).toEqual(["Webhook", "投递标识", "更新时间", "已尝试", "最近结果"]);
    expect(within(facts as HTMLElement).queryByText("已知接收效果")).toBeNull();
  });

  it("states the expired lease beside the result instead of waiting for a next attempt", async () => {
    recordingFetch((call) => {
      if (call.method === "GET" && call.url === deliveryUrl) {
        return jsonResponse(
          deliveryDetailPayload({
            status: "delivering",
            attempts: 1,
            failureCategory: null,
            responseStatus: null,
            lease: {
              state: "expired",
              leaseSeconds: 30,
              claimedAt: "2026-12-04T00:20:00Z",
              expiresAt: "2026-12-04T00:24:00Z",
            },
            knownEffects: "the original attempt may have reached the receiver",
            nextAction: "confirm recovery of the exact expired lease",
            recovery: {
              availableActions: ["resolve-stale"],
              reason: "the delivery lease expired",
              actions: [
                {
                  name: "resolve-stale",
                  durableState:
                    "the expired lease returns to pending with the same identity",
                  sideEffects:
                    "no new delivery and no media, Task, Job, schedule or Storage change",
                  retrySafe: true,
                  duplicateImplication:
                    "the receiver may process the event more than once (at-least-once)",
                  nextAction: "explicitly resolve the expired lease",
                },
              ],
            },
            actions: {
              requeue: null,
              resolveStale: {
                available: true,
                reason: null,
                method: "POST",
                path: `/api/notifications/${DELIVERY_ID}/resolve-stale`,
                requiresConfirmation: true,
                sideEffects: "delivery_queue_state_only",
                durableOutcome:
                  "the expired lease returns to pending with the same identity",
                nextAction: "confirm the exact delivery",
              },
            },
          }),
        );
      }
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse(deliveryListPayload("delivering"));
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    await openDeliveryView();
    const card = await dialog();
    const view = within(card);
    expect(view.getByText("没有已记录的接收结果")).toBeVisible();
    expect(
      view.getByText("投递租约已过期，原请求可能已到达接收端。", {
        exact: true,
      }),
    ).toBeVisible();
    expect(view.queryByText("等待下一次投递")).toBeNull();
    expect(view.getByRole("button", { name: "恢复过期租约" })).toBeEnabled();
    expect(view.queryByRole("button", { name: "关闭" })).toBeNull();
    expect(view.getByRole("button", { name: "取消" })).toBeVisible();
  });
});

describe("[Task65.1] Notification inventory read states", () => {
  it("keeps the ordinary lists free of refresh and filter toolbars", async () => {
    recordingFetch((call) => {
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        return jsonResponse({
          limit: 20,
          status: null,
          items: [],
          previous_cursor: null,
          next_cursor: null,
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications/deliveries");
    await screen.findByRole("region", { name: "投递记录" });
    // The design's ordinary state carries neither a refresh control nor a
    // permanent filter toolbar.
    expect(screen.queryByRole("button", { name: "刷新" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "投递状态" })).toBeNull();
    expect(screen.getByText("暂无投递记录。")).toBeVisible();
  });

  it("appends each forward batch in order without a status filter and cleans an old link", async () => {
    const requested: string[] = [];
    const delivery = (
      deliveryId: string,
      status: "dead-letter" | "pending" = "dead-letter",
    ) => ({
      deliveryId,
      webhookId: WEBHOOK_ID,
      eventType: "task.failed",
      eventId: `task:${deliveryId}:failed`,
      status,
      attempts: 2,
      failureCategory: "http_400",
      responseStatus: 400,
      nextAttemptAt: "2026-12-04T00:24:00Z",
      createdAt: "2026-12-04T00:20:00Z",
      updatedAt: "2026-12-04T00:24:00Z",
      deliveredAt: null,
    });
    recordingFetch((call) => {
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        const cursor = new URL(call.url, "http://localhost").searchParams.get(
          "cursor",
        );
        requested.push(cursor ?? "first");
        if (cursor === null) {
          return jsonResponse({
            limit: 20,
            status: "dead-letter",
            items: [delivery("delivery-page-1"), delivery("delivery-page-2")],
            previous_cursor: null,
            next_cursor: "cursor-page-2",
          });
        }
        // The same delivery id is not listed twice when a batch overlaps.
        return jsonResponse({
          limit: 20,
          status: "dead-letter",
          items: [delivery("delivery-page-2"), delivery("delivery-page-3")],
          previous_cursor: "cursor-page-1",
          next_cursor: null,
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp(
      "/operations/notifications/deliveries?status=dead-letter",
    );
    await screen.findByRole("region", { name: "投递记录" });
    // The next batch is appended forward; the old page controls are gone.
    await waitFor(() => expect(requested).toEqual(["first", "cursor-page-2"]));
    await waitFor(() =>
      expect(
        document.getElementById("notification-delivery-delivery-page-3"),
      ).not.toBeNull(),
    );
    const rows = Array.from(
      document.querySelectorAll(
        ".mf-notification-list-section :is(.mf-notification-list-card, [data-webhook-row])",
      ),
    ).map((row) => row.id);
    expect(rows).toEqual([
      "notification-delivery-delivery-page-1",
      "notification-delivery-delivery-page-2",
      "notification-delivery-delivery-page-3",
    ]);
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
    expect(screen.queryByRole("button", { name: "上一页" })).toBeNull();
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.queryByRole("combobox", { name: "投递状态" })).toBeNull();
    expect(screen.queryByRole("button", { name: "清除筛选" })).toBeNull();
    expect(
      requested.filter(
        (cursor) => cursor !== "first" && cursor !== "cursor-page-2",
      ),
    ).toEqual([]);
  });

  it("distinguishes a real empty list from an unusable Active", async () => {
    recordingFetch((call) => {
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        return jsonResponse(
          listPayload({
            activeConfiguration: null,
            items: [],
            total: 0,
            actions: {
              create: {
                available: false,
                reason: "no Active configuration exists",
                method: "POST",
                path: null,
                sideEffects: "none",
                durableOutcome: "none",
                nextAction: "initialize configuration in Settings",
              },
            },
          }),
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    expect(await screen.findByText("还没有 Webhook 定义。")).toBeVisible();
    expect(screen.queryByRole("button", { name: "新建 Webhook" })).toBeNull();
    expect(screen.getByText(/完成配置初始化|配置/)).toBeVisible();
  });

  it("presents a failed inventory read as its own bounded state", async () => {
    recordingFetch((call) => {
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        return jsonResponse({ error: { code: "service_unavailable" } }, 503);
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    // A failed read is never presented as an empty inventory: the card list is
    // absent and the bounded failure names the same read-only retry.
    expect(await screen.findByText("Operations unavailable")).toBeVisible();
    expect(screen.getByRole("button", { name: "重新读取" })).toBeEnabled();
    expect(screen.queryByText("还没有 Webhook 定义。")).toBeNull();
  });

  it("keeps the read rows and retries only a failed trailing batch", async () => {
    let failed = false;
    recordingFetch((call) => {
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        const cursor = new URL(call.url, "http://localhost").searchParams.get(
          "cursor",
        );
        if (cursor === "cursor-page-2") {
          if (!failed) {
            failed = true;
            return jsonResponse({ error: { code: "unavailable" } }, 503);
          }
          return jsonResponse({
            limit: 20,
            status: null,
            items: [
              {
                deliveryId: "delivery-page-2",
                webhookId: WEBHOOK_ID,
                eventType: "task.failed",
                eventId: "task:task-2:failed",
                status: "dead-letter",
                attempts: 2,
                failureCategory: "http_400",
                responseStatus: 400,
                nextAttemptAt: "2026-12-04T00:24:00Z",
                createdAt: "2026-12-04T00:20:00Z",
                updatedAt: "2026-12-04T00:24:00Z",
                deliveredAt: null,
              },
            ],
            previous_cursor: "cursor-page-1",
            next_cursor: null,
          });
        }
        return jsonResponse({
          limit: 20,
          status: null,
          items: [
            {
              deliveryId: "delivery-page-1",
              webhookId: WEBHOOK_ID,
              eventType: "task.failed",
              eventId: "task:task-1:failed",
              status: "dead-letter",
              attempts: 2,
              failureCategory: "http_400",
              responseStatus: 400,
              nextAttemptAt: "2026-12-04T00:24:00Z",
              createdAt: "2026-12-04T00:20:00Z",
              updatedAt: "2026-12-04T00:24:00Z",
              deliveredAt: null,
            },
          ],
          previous_cursor: null,
          next_cursor: "cursor-page-2",
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications/deliveries");
    await screen.findByRole("region", { name: "投递记录" });
    expect(await screen.findByText("未能读取更多投递")).toBeVisible();
    // The batch above the failure stays readable and is not replayed.
    expect(
      document.getElementById("notification-delivery-delivery-page-1"),
    ).not.toBeNull();
    expect(
      document.getElementById("notification-delivery-delivery-page-2"),
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() =>
      expect(
        document.getElementById("notification-delivery-delivery-page-2"),
      ).not.toBeNull(),
    );
    expect(screen.queryByText("未能读取更多投递")).toBeNull();
    expect(
      document.getElementById("notification-delivery-delivery-page-1"),
    ).not.toBeNull();
  });

  it("states the definition facts above a diagnostics block and keeps readiness inside it", async () => {
    recordingFetch();
    authStore.setToken(TOKEN);
    await openDefinitionView();
    const card = await dialog();
    const view = within(card);
    // The design gives the identity and its enabled state first, then the
    // address, events, timeout, attempts and retry interval as one reading
    // column.
    const identity = view.getByText(WEBHOOK_ID, { selector: "strong" });
    expect(identity).toBeVisible();
    expect(view.getByText("HTTPS 接收地址")).toBeVisible();
    expect(view.getByText("订阅事件")).toBeVisible();
    expect(view.getByText("请求超时", { selector: "dt" })).toBeVisible();
    expect(view.getByText("最大尝试次数")).toBeVisible();
    expect(view.getByText("重试间隔")).toBeVisible();
    // The diagnostics block and its manual reread are retired; only the
    // definition facts remain.
    expect(card.querySelector(".mf-notification-diagnostics")).toBeNull();
    expect(view.queryByText("读取最新定义", { exact: true })).toBeNull();
    expect(view.queryByText("密钥环境变量", { exact: true })).toBeNull();
  });
});

describe("[Task65.3] in-list enable, disable and delete", () => {
  function actionPayload(overrides: Record<string, unknown> = {}) {
    return {
      revisionId: "revision-next",
      version: 4,
      revisionSequence: 3,
      status: "active",
      publishedFromRevisionId: ACTIVE_REVISION,
      publishedFromVersion: 3,
      object: {
        id: WEBHOOK_ID,
        enabled: false,
        url: "https://example.invalid/hooks/mediaflow",
      },
      ...overrides,
    };
  }

  it("opens one confirmation from the row and writes only after the operator confirms", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        return jsonResponse(actionPayload());
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    const toggle = within(row).getByRole("button", { name: "停用" });
    const deleteEntry = within(row).getByRole("button", { name: "删除" });
    expect(deleteEntry).toBeVisible();
    const writes = () => calls.filter((call) => call.method !== "GET");

    // Nothing is written while the confirmation is open, and it names the
    // selected identifier and receiver address.
    await userEvent.click(toggle);
    const card = await dialog();
    expect(within(card).getByText(WEBHOOK_ID)).toBeVisible();
    expect(
      within(card).getByText("https://example.invalid/hooks/mediaflow"),
    ).toBeVisible();
    // The design's toggle confirmation carries only the identity and the two
    // actions; it adds no prose.
    expect(card.querySelector(".mf-notification-confirm-statement")).toBeNull();
    expect(writes()).toEqual([]);

    // Cancelling leaves the list exactly as it was.
    await userEvent.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes()).toEqual([]);

    await userEvent.click(toggle);
    const confirmed = await dialog();
    await userEvent.click(
      within(confirmed).getByRole("button", { name: "确认停用" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Exactly one write, on the exact route and bound to the row's baseline.
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.url).toBe(
      `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}/disable`,
    );
    expect(writes()[0]?.body).toMatchObject({ expectedVersion: 3 });
    // No notification test, no delivery and no configuration publication.
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" &&
          !call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`),
      ),
    ).toEqual([]);
  });
});

describe("[Task65.3] Webhook in-list removal and its recovery", () => {
  function removalPayload(overrides: Record<string, unknown> = {}) {
    return {
      revisionId: "revision-next",
      version: 4,
      revisionSequence: 3,
      status: "active",
      publishedFromRevisionId: ACTIVE_REVISION,
      publishedFromVersion: 3,
      ...overrides,
    };
  }

  /** The next inventory read answers without the removed definition. */
  function inventoryWithoutRemoved() {
    return listPayload({
      activeConfiguration: {
        revisionId: ACTIVE_REVISION,
        version: 4,
        revisionSequence: 3,
        status: "active",
      },
      items: [],
      total: 0,
    });
  }

  it("removes one definition from its row and states what the removal keeps", async () => {
    let inventoryRead = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "DELETE" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`
      ) {
        return jsonResponse(removalPayload());
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        inventoryRead += 1;
        return jsonResponse(
          inventoryRead === 1 ? listPayload() : inventoryWithoutRemoved(),
        );
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    await userEvent.click(within(row).getByRole("button", { name: "删除" }));
    // A destructive confirmation is the shared alert dialog.
    const card = await screen.findByRole("alertdialog");
    expect(within(card).getByText(WEBHOOK_ID)).toBeVisible();
    // The confirmation states exactly what a removal keeps.
    expect(
      within(card).getByText(
        "删除后，该 Webhook 将停止接收新通知。已有投递记录仍可查看。",
        { exact: true },
      ),
    ).toBeVisible();
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);

    await userEvent.click(
      within(card).getByRole("button", { name: "确认删除" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const writes = calls.filter((call) => call.method !== "GET");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.url).toBe(
      `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`,
    );
    expect(writes[0]?.body).toMatchObject({ expectedVersion: 3 });
    // The known result is stated once and the list is read again.
    expect(await screen.findByText(`「${WEBHOOK_ID}」已删除`)).toBeVisible();
    expect(inventoryRead).toBeGreaterThan(1);
    // A removal is not a notification: no test, delivery or media command.
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" &&
          !call.url.endsWith(`/objects/webhooks/${WEBHOOK_ID}`),
      ),
    ).toEqual([]);
    await waitFor(() =>
      expect(screen.getByText("还没有 Webhook 定义。")).toBeVisible(),
    );
    expect(
      document
        .getElementById("notification-definitions-background")
        ?.contains(document.activeElement),
    ).toBe(true);
  });

  it("closes the confirmation and states that nothing applied when the configuration already moved", async () => {
    let inventoryRead = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        return jsonResponse(
          {
            error: {
              code: "configuration_version_conflict",
              message: "the displayed configuration is stale",
              details: {
                durableState: "active_preserved",
                sideEffects: "none",
              },
            },
          },
          409,
        );
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        inventoryRead += 1;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    const readsBefore = inventoryRead;
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    // The card leaves; the inventory states once that this request did not
    // apply, reads the current list and returns to the entry for a fresh
    // decision.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      await screen.findByText(
        "配置已被更新，本次未停用。请核对最新清单后重新选择。",
        { exact: true },
      ),
    ).toBeVisible();
    await waitFor(() => expect(inventoryRead).toBe(readsBefore + 1));
    await waitFor(() =>
      expect(within(row).getByRole("button", { name: "停用" })).toHaveFocus(),
    );
    // The refused write is never repeated.
    expect(
      calls.filter(
        (call) => call.method !== "GET" && call.url.endsWith("/disable"),
      ),
    ).toHaveLength(1);
  });

  it("keeps the sent command's progress label through the shared exit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let resolveReply!: (value: Response) => void;
    const reply = new Promise<Response>((settle) => {
      resolveReply = settle;
    });
    recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        return reply;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        NOTIFICATION_SUBMISSION_REVEAL_MS + 100,
      );
    });
    expect(
      within(card).getByRole("button", { name: "正在停用" }),
    ).toBeVisible();

    // The real answer arrives after the progress mark was painted.
    await act(async () => {
      resolveReply(
        jsonResponse({
          revisionId: "revision-next",
          version: 4,
          revisionSequence: 3,
          status: "active",
          publishedFromRevisionId: ACTIVE_REVISION,
          publishedFromVersion: 3,
          object: { id: WEBHOOK_ID, enabled: false },
        }),
      );
      await vi.advanceTimersByTimeAsync(
        NOTIFICATION_SUBMISSION_MINIMUM_MS - 130,
      );
    });
    expect(
      within(card).getByRole("button", { name: "正在停用" }),
    ).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40);
    });
    // The shared exit has begun; the button still names the command it sent.
    expect(document.querySelector(".mf-modal-layer-exiting")).not.toBeNull();
    expect(
      within(card).getByRole("button", { name: "正在停用" }),
    ).toHaveAttribute("data-pending");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WORKSPACE_CARD_EXIT_MS);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(`「${WEBHOOK_ID}」已停用`)).toBeVisible();
  });

  it("confirms a toggle whose own reply is withheld from its retained request", async () => {
    let writes = 0;
    let reconcileReads = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        writes += 1;
        // The server applies the write; its browser reply never arrives.
        return new Promise<Response>(() => {});
      }
      if (call.url.startsWith("/api/system/settings/reconcile")) {
        reconcileReads += 1;
        return jsonResponse({
          state: "COMMITTED",
          committed: true,
          submissionId: new URL(call.url, "http://localhost").searchParams.get(
            "submissionId",
          ),
          committedRevisionId: "revision-next",
          committedRevisionVersion: 4,
          nextAction: "this exact submission published",
          sideEffects: "none",
          webhookReceipt: {
            action: "disable",
            objectId: WEBHOOK_ID,
            sourceId: null,
            baselineRevisionId: ACTIVE_REVISION,
            baselineVersion: 3,
            code: null,
          },
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    // The outstanding write is checked by its own identity before the window
    // ends; the card leaves with the applied statement, not a timeout.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 6_000,
    });
    expect(await screen.findByText(`「${WEBHOOK_ID}」已停用`)).toBeVisible();
    expect(screen.queryByText("操作超时，请以实际页面为准")).toBeNull();
    expect(writes).toBe(1);
    expect(reconcileReads).toBeGreaterThanOrEqual(1);
    expect(
      calls.filter(
        (call) => call.method !== "GET" && call.url.endsWith("/disable"),
      ),
    ).toHaveLength(1);
  });

  it("does not present a competing removal as this request's success", async () => {
    let inventoryRead = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "DELETE" &&
        call.url ===
          `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`
      ) {
        return jsonResponse({ error: { code: "not_found" } }, 404);
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        inventoryRead += 1;
        return inventoryRead === 1
          ? undefined
          : jsonResponse(listPayload({ items: [], total: 0 }));
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    await userEvent.click(within(row).getByRole("button", { name: "删除" }));
    const card = await screen.findByRole("alertdialog");
    await userEvent.click(
      within(card).getByRole("button", { name: "确认删除" }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      await screen.findByText(
        "这个 Webhook 已不在当前配置中，本次未删除。请核对最新清单后重新选择。",
        { exact: true },
      ),
    ).toBeVisible();
    expect(await screen.findByText("还没有 Webhook 定义。")).toBeVisible();
    // The competing removal is not reported as this request's success and the
    // original request is not sent again.
    expect(screen.queryByText(`「${WEBHOOK_ID}」已删除`)).toBeNull();
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" &&
          call.url ===
            `/api/configuration/revisions/${ACTIVE_REVISION}/objects/webhooks/${WEBHOOK_ID}`,
      ),
    ).toHaveLength(1);
    expect(
      document
        .getElementById("notification-definitions-background")
        ?.contains(document.activeElement),
    ).toBe(true);
  });

  it("points a refused command to the configuration that must be corrected", async () => {
    let inventoryRead = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        return jsonResponse({ error: { code: "invalid_request" } }, 400);
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        inventoryRead += 1;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    const readsBefore = inventoryRead;
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      await screen.findByText("配置校验未通过，本次未停用。请先修正配置。", {
        exact: true,
      }),
    ).toBeVisible();
    await waitFor(() => expect(inventoryRead).toBe(readsBefore + 1));
    expect(
      calls.filter(
        (call) => call.method !== "GET" && call.url.endsWith("/disable"),
      ),
    ).toHaveLength(1);
  });

  it("states the deployment recovery step when the write was rolled back", async () => {
    let reconcileReads = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        return jsonResponse(
          {
            error: {
              code: "webhook_persistence_failed",
              details: {
                durableState: "active_preserved",
                sideEffects: "none",
              },
            },
          },
          503,
        );
      }
      if (call.url.startsWith("/api/system/settings/reconcile")) {
        reconcileReads += 1;
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      await screen.findByText(
        "本次未停用：配置写入已回滚，原配置仍生效。请在部署端恢复配置数据库写入后重新操作。",
        { exact: true },
      ),
    ).toBeVisible();
    // A definite reply settles the request; no receipt is read and no second
    // write is sent.
    expect(reconcileReads).toBe(0);
    expect(
      calls.filter(
        (call) => call.method !== "GET" && call.url.endsWith("/disable"),
      ),
    ).toHaveLength(1);
  });

  it("starts the destructive confirmation on its close entry and returns to the row", async () => {
    recordingFetch((call) =>
      call.url === "/api/auth/principal"
        ? jsonResponse({ principal_id: "notification-admin" })
        : undefined,
    );
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    const removal = within(row).getByRole("button", { name: "删除" });
    removal.focus();
    await userEvent.keyboard("{Enter}");
    const card = await screen.findByRole("alertdialog");
    const close = within(card).getByRole("button", {
      name: "关闭确认卡片",
    });
    await waitFor(() => expect(close).toHaveFocus());
    const destructive = within(card).getByRole("button", {
      name: "确认删除",
    });
    expect(destructive).toBeEnabled();
    expect(destructive).not.toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(removal).toHaveFocus();
    // The same keyboard reopen starts on the non-destructive entry again.
    await userEvent.keyboard("{Enter}");
    const reopened = await screen.findByRole("alertdialog");
    await waitFor(() =>
      expect(
        within(reopened).getByRole("button", { name: "关闭确认卡片" }),
      ).toHaveFocus(),
    );
    expect(
      within(reopened).getByRole("button", { name: "确认删除" }),
    ).not.toHaveFocus();
  });

  it("has no direct enable or disable command on the definition card", async () => {
    const { calls } = recordingFetch((call) =>
      call.url === "/api/auth/principal"
        ? jsonResponse({ principal_id: "notification-admin" })
        : undefined,
    );
    authStore.setToken(TOKEN);
    await openDefinitionView();
    const card = await dialog();
    expect(within(card).queryByRole("button", { name: "启用定义" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "停用定义" })).toBeNull();
    // The signed test is a row command; the deep link stays read-only.
    expect(
      within(card).queryByRole("button", { name: "发送签名测试" }),
    ).toBeNull();
    expect(card.textContent).not.toContain("发送一次签名测试");
    // The read-only card keeps only its main close action. Edit and copy stay
    // on the existing inventory row entries.
    const close = within(card).getByRole("button", { name: "关闭" });
    expect(close).toBeVisible();
    expect(close.className).toContain("mf-button-primary");
    expect(within(card).queryByRole("button", { name: "编辑定义" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "复制定义" })).toBeNull();
    expect(card.textContent).not.toContain("定义内动作");
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });
});

describe("[Task65.3] confirmation submission rhythm and receipt", () => {
  function nextRevision(overrides: Record<string, unknown> = {}) {
    return {
      revisionId: "revision-next",
      version: 4,
      revisionSequence: 3,
      status: "active",
      publishedFromRevisionId: ACTIVE_REVISION,
      publishedFromVersion: 3,
      object: { id: WEBHOOK_ID, enabled: true },
      ...overrides,
    };
  }

  async function openRow() {
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    return waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
  }

  it("shows no progress for the first half second and then only on the confirm button", async () => {
    let releaseHeldResponse!: () => void;
    const heldResponseGate = new Promise<void>((resolve) => {
      releaseHeldResponse = resolve;
    });
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        return heldResponseGate.then(() =>
          jsonResponse(
            nextRevision({ object: { id: WEBHOOK_ID, enabled: false } }),
          ),
        );
      }
      return undefined;
    });
    const row = await openRow();
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    const confirm = within(card).getByRole("button", { name: "确认停用" });
    await userEvent.click(confirm);
    // The silent half second paints nothing at all.
    expect(confirm.getAttribute("aria-busy")).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    // After the reveal only the main button carries the spinner and its words.
    const inFlight = await waitFor(() => {
      const element = card.querySelector<HTMLElement>(
        "button[aria-label='正在停用']",
      );
      if (element === null) throw new Error("progress was not revealed yet");
      return element;
    });
    expect(inFlight.getAttribute("aria-busy")).toBe("true");
    expect(
      within(card)
        .getByRole("button", { name: "取消" })
        .getAttribute("aria-busy"),
    ).toBeNull();
    expect(
      calls.filter(
        (call) => call.method !== "GET" && call.url.endsWith("/disable"),
      ),
    ).toHaveLength(1);
    releaseHeldResponse();
  });

  it("reconciles a lost toggle reply by its own request and never repeats the write", async () => {
    let writes = 0;
    let reconcileReads = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        writes += 1;
        return jsonResponse(
          nextRevision({ object: { id: WEBHOOK_ID, enabled: false } }),
          503,
        );
      }
      if (call.url.startsWith("/api/system/settings/reconcile")) {
        reconcileReads += 1;
        return jsonResponse({
          state: "COMMITTED",
          committed: true,
          submissionId: new URL(call.url, "http://localhost").searchParams.get(
            "submissionId",
          ),
          committedRevisionId: "revision-next",
          committedRevisionVersion: 4,
          nextAction: "this exact submission published",
          sideEffects: "none",
          webhookReceipt: {
            action: "disable",
            objectId: WEBHOOK_ID,
            sourceId: null,
            baselineRevisionId: ACTIVE_REVISION,
            baselineVersion: 3,
            code: null,
          },
        });
      }
      return undefined;
    });
    const row = await openRow();
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), {
      timeout: 6_000,
    });
    expect(writes).toBe(1);
    expect(reconcileReads).toBeGreaterThanOrEqual(1);
    // The read names the exact retained request; no second write is sent.
    expect(
      calls.filter(
        (call) => call.method !== "GET" && call.url.endsWith("/disable"),
      ),
    ).toHaveLength(1);
    expect(await screen.findByText(`「${WEBHOOK_ID}」已停用`)).toBeVisible();
  });

  it("closes with the timeout statement and only reads when nothing confirmed the request", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let writes = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`)
      ) {
        writes += 1;
        return new Promise<Response>(() => {});
      }
      if (call.url.startsWith("/api/system/settings/reconcile")) {
        return jsonResponse({ state: "UNRESOLVED", committed: false });
      }
      return undefined;
    });
    const row = await openRow();
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "确认停用" }),
    );
    // Eight seconds without a confirmed answer closes the card with the one
    // timeout statement; the already sent write is not cancelled or repeated.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("操作超时，请以实际页面为准")).toBeVisible();
    expect(writes).toBe(1);
    const readsAfterClose = calls.filter((call) =>
      call.url.startsWith("/api/system/settings/reconcile"),
    ).length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    });
    // Nothing reads an old receipt after the timeout closed the card.
    expect(
      calls.filter((call) =>
        call.url.startsWith("/api/system/settings/reconcile"),
      ),
    ).toHaveLength(readsAfterClose);
    expect(
      calls.filter(
        (call) => call.method !== "GET" && call.url.endsWith("/disable"),
      ),
    ).toHaveLength(1);
  });

  it("still sends one in-list command when browser session storage is blocked", async () => {
    const { calls } = recordingFetch((call) =>
      call.url === "/api/auth/principal"
        ? jsonResponse({ principal_id: "notification-admin" })
        : undefined,
    );
    const row = await openRow();
    await userEvent.click(within(row).getByRole("button", { name: "停用" }));
    const card = await dialog();
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage unavailable");
      });
    try {
      await userEvent.click(
        within(card).getByRole("button", { name: "确认停用" }),
      );
      await waitFor(() =>
        expect(
          calls.filter((call) =>
            call.url.endsWith(`/webhooks/${WEBHOOK_ID}/disable`),
          ),
        ).toHaveLength(1),
      );
      expect(screen.queryByText(/无法保存这次的核对信息/)).toBeNull();
    } finally {
      setItem.mockRestore();
    }
  });
});

describe("[Task65.4] Webhook signed test from the inventory", () => {
  function testPayload(overrides: Record<string, unknown> = {}) {
    return {
      testId: "test-list-1",
      testEvidenceId: "evidence-list-1",
      webhookId: WEBHOOK_ID,
      revision: {
        revisionId: ACTIVE_REVISION,
        version: 3,
        status: "active",
      },
      webhook: webhookDocument(),
      outcome: "success",
      category: "http_204",
      responseStatus: 204,
      message: "the Webhook endpoint returned HTTP 204",
      durableState: "no_delivery_created_no_configuration_change",
      sideEffects: "none",
      retrySafe: true,
      nextAction: "no further action required",
      ...overrides,
    };
  }

  async function openListRow() {
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    const row = await waitFor(() => {
      const element = document.getElementById(
        `notification-definition-${WEBHOOK_ID}`,
      );
      if (element === null) throw new Error("row is not rendered yet");
      return element;
    });
    return row;
  }

  it("keeps the tested row and blocks new cards while its list readback is held", async () => {
    const held = heldResponse();
    let listReads = 0;
    recordingFetch(async (call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`
      ) {
        return jsonResponse(testPayload());
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        listReads += 1;
        if (listReads === 2) await held.gate;
      }
      return undefined;
    });
    const row = await openListRow();
    await userEvent.click(
      within(row).getByRole("button", { name: "发送测试" }),
    );
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "发送测试" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("测试发送成功。")).toBeVisible();
    await waitFor(() => expect(listReads).toBe(2));
    expect(
      document.getElementById(`notification-definition-${WEBHOOK_ID}`),
    ).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "新建 Webhook" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("正在读回清单")).toBeVisible();
    held.release();
    await waitFor(() => expect(screen.queryByText("正在读回清单")).toBeNull());
    expect(
      document.getElementById(`notification-definition-${WEBHOOK_ID}`),
    ).not.toBeNull();
  });

  it("sends one version-bound test only after the row confirmation", async () => {
    let inventoryRead = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`
      ) {
        return jsonResponse(testPayload());
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        inventoryRead += 1;
        return undefined;
      }
      return undefined;
    });
    const row = await openListRow();
    const entry = within(row).getByRole("button", { name: "发送测试" });
    await userEvent.click(entry);
    const card = await dialog();
    expect(within(card).getByText(WEBHOOK_ID)).toBeVisible();
    expect(
      within(card).getByText("https://example.invalid/hooks/mediaflow"),
    ).toBeVisible();
    expect(
      within(card).getByRole("button", { name: "发送测试" }),
    ).toBeVisible();
    await userEvent.click(within(card).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);

    await userEvent.click(entry);
    const confirmed = await dialog();
    await userEvent.click(
      within(confirmed).getByRole("button", { name: "发送测试" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const writes = calls.filter((call) => call.method !== "GET");
    expect(writes).toHaveLength(1);
    expect(writes[0]?.url).toBe(
      `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`,
    );
    expect(writes[0]?.body).toEqual({
      expectedRevisionId: ACTIVE_REVISION,
      expectedVersion: 3,
    });
    expect(await screen.findByText("测试发送成功。")).toBeVisible();
    expect(inventoryRead).toBeGreaterThan(1);
    // No configuration publication, delivery or receipt read belongs here.
    expect(
      calls.filter(
        (call) =>
          call.method !== "GET" &&
          call.url.includes("/configuration/revisions/"),
      ),
    ).toEqual([]);
    expect(
      calls.filter((call) =>
        call.url.startsWith("/api/system/settings/reconcile"),
      ),
    ).toEqual([]);

    // Opening the next card dismisses the list's old short notice.
    await userEvent.click(
      within(row).getByRole("button", { name: "编辑定义" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("测试发送成功。")).toBeNull(),
    );
  });

  it("keeps the keyboard focus on a slow test and sends once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = heldResponse();
    let testWrites = 0;
    recordingFetch(async (call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`
      ) {
        testWrites += 1;
        await held.gate;
        return jsonResponse(testPayload());
      }
      return undefined;
    });
    const row = await openListRow();
    const entry = within(row).getByRole("button", { name: "发送测试" });
    await userEvent.click(entry);
    const card = await dialog();
    const confirm = within(card).getByRole("button", { name: "发送测试" });
    confirm.focus();
    await userEvent.keyboard("{Enter}");
    expect(confirm).toHaveFocus();
    expect(confirm).toHaveAttribute("aria-disabled", "true");
    await act(() => vi.advanceTimersByTimeAsync(500));
    const progress = within(await dialog()).getByRole("button", {
      name: "发送中",
    });
    expect(progress).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(testWrites).toBe(1);
    held.release();
    await act(() => vi.advanceTimersByTimeAsync(2_100));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("测试发送成功。")).toBeVisible();
    await waitFor(() => expect(entry).toHaveFocus());
    expect(testWrites).toBe(1);
  });

  it("states the receiver's HTTP refusal as a sent request", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`
      ) {
        return jsonResponse(
          testPayload({
            testEvidenceId: null,
            outcome: "failure",
            category: "http_403",
            responseStatus: 403,
            message:
              "the Webhook endpoint rejected the signed test with HTTP 403",
            nextAction: "check the receiver",
          }),
        );
      }
      return undefined;
    });
    const row = await openListRow();
    await userEvent.click(
      within(row).getByRole("button", { name: "发送测试" }),
    );
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "发送测试" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText(/接收端返回 HTTP 403/)).toBeVisible();
    expect(screen.getByText(/请求已送达接收端/)).toBeVisible();
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/webhooks/${WEBHOOK_ID}/test`),
      ),
    ).toHaveLength(1);
  });

  it("states a moved configuration as not sent and reads the list back", async () => {
    let inventoryRead = 0;
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`
      ) {
        return jsonResponse(
          {
            error: {
              code: "configuration_version_conflict",
              message: "the selected Webhook revision is stale",
              details: { durableState: "no test request was sent" },
            },
          },
          409,
        );
      }
      if (
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        inventoryRead += 1;
      }
      return undefined;
    });
    const row = await openListRow();
    await userEvent.click(
      within(row).getByRole("button", { name: "发送测试" }),
    );
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "发送测试" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const notice = await screen.findByText(
      "未发送测试：配置已更新。请刷新清单后重新确认。",
    );
    expect(notice.closest(".mf-storage-success-toast")).not.toBeNull();
    expect(notice.closest(".mf-automation-success-toast")).toBeNull();
    expect(inventoryRead).toBeGreaterThan(1);
    expect(
      calls.filter(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/webhooks/${WEBHOOK_ID}/test`),
      ),
    ).toHaveLength(1);
  });

  it("shows the shared progress after half a second and closes as unknown at eight seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = heldResponse();
    let testWrites = 0;
    recordingFetch(async (call) => {
      if (call.url === "/api/auth/principal") {
        return jsonResponse({ principal_id: "notification-admin" });
      }
      if (
        call.method === "POST" &&
        call.url === `/api/operations/notifications/webhooks/${WEBHOOK_ID}/test`
      ) {
        testWrites += 1;
        await held.gate;
        return jsonResponse(testPayload());
      }
      return undefined;
    });
    const row = await openListRow();
    await userEvent.click(
      within(row).getByRole("button", { name: "发送测试" }),
    );
    const card = await dialog();
    await userEvent.click(
      within(card).getByRole("button", { name: "发送测试" }),
    );
    // The silent half second paints no new label.
    expect(
      within(card).getByRole("button", { name: "发送测试" }),
    ).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(
      within(await dialog()).getByRole("button", { name: "发送中" }),
    ).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(7_500));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      await screen.findByText(
        "测试结果未知。签名请求可能已发送，请先核对接收端，再决定是否重测。不会自动重发。",
      ),
    ).toBeVisible();
    expect(testWrites).toBe(1);
  });
});

describe("[PATCH-20261215-1] list shell failure and settings return", () => {
  it("restores the delivery range on settings return and immediately rereads from the first cursor", async () => {
    const { calls } = recordingFetch((call) => {
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        const params = new URL(call.url, "http://localhost").searchParams;
        if (params.get("cursor") === "cursor-page-2") {
          return jsonResponse({
            limit: 20,
            status: "dead-letter",
            items: [
              {
                deliveryId: "delivery-page-2",
                webhookId: WEBHOOK_ID,
                eventType: "task.failed",
                eventId: "task:task-2:failed",
                status: "dead-letter",
                attempts: 2,
                failureCategory: "http_400",
                responseStatus: 400,
                nextAttemptAt: "2026-12-04T00:24:00Z",
                createdAt: "2026-12-04T00:20:00Z",
                updatedAt: "2026-12-04T00:24:00Z",
                deliveredAt: null,
              },
            ],
            previous_cursor: null,
            next_cursor: null,
          });
        }
        return jsonResponse({
          limit: 20,
          status: "dead-letter",
          items: [
            {
              deliveryId: "delivery-page-1",
              webhookId: WEBHOOK_ID,
              eventType: "task.failed",
              eventId: "task:task-1:failed",
              status: "dead-letter",
              attempts: 2,
              failureCategory: "http_400",
              responseStatus: 400,
              nextAttemptAt: "2026-12-04T00:24:00Z",
              createdAt: "2026-12-04T00:20:00Z",
              updatedAt: "2026-12-04T00:24:00Z",
              deliveredAt: null,
            },
          ],
          previous_cursor: null,
          next_cursor: "cursor-page-2",
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/notifications/deliveries");
    await screen.findByRole("region", { name: "投递记录" });
    await waitFor(() =>
      expect(
        document.getElementById("notification-delivery-delivery-page-2"),
      ).not.toBeNull(),
    );
    const beforeReturn = calls.length;
    await userEvent.click(screen.getByRole("link", { name: "Configuration" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    router.history.back();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/operations/notifications/deliveries",
      ),
    );
    await screen.findByRole("region", { name: "投递记录" });
    expect(
      document.getElementById("notification-delivery-delivery-page-1"),
    ).not.toBeNull();
    expect(
      document.getElementById("notification-delivery-delivery-page-2"),
    ).not.toBeNull();
    await waitFor(() =>
      expect(
        calls
          .slice(beforeReturn)
          .filter((call) => call.url.startsWith("/api/notifications?"))
          .some((call) => !call.url.includes("cursor=")),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        calls
          .slice(beforeReturn)
          .filter((call) => call.url.startsWith("/api/notifications?"))
          .some((call) => call.url.includes("cursor=cursor-page-2")),
      ).toBe(true),
    );
    expect(
      calls.slice(beforeReturn).filter((call) => call.method !== "GET"),
    ).toEqual([]);
  });

  it("retains the restore target when the second batch fails and delivers the full range on retry", async () => {
    let phase = "initial";
    let failedOnce = false;
    const listUrl = (call: Call) => call.url.startsWith("/api/notifications?");
    const pageItem = (id: string, order: number) => ({
      deliveryId: id,
      webhookId: WEBHOOK_ID,
      eventType: "task.failed",
      eventId: `task:${id}:failed`,
      status: "dead-letter",
      attempts: 2,
      failureCategory: "http_400",
      responseStatus: 400,
      nextAttemptAt: "2026-12-04T00:24:00Z",
      createdAt: `2026-12-04T00:2${order}:00Z`,
      updatedAt: `2026-12-04T00:2${order}:00Z`,
      deliveredAt: null,
    });
    const { calls } = recordingFetch((call) => {
      if (call.method === "GET" && listUrl(call)) {
        const cursor = new URL(call.url, "http://localhost").searchParams.get(
          "cursor",
        );
        if (cursor === null) {
          return jsonResponse({
            limit: 20,
            status: null,
            items: [pageItem("delivery-restore-1", 1)],
            previous_cursor: null,
            next_cursor: "cursor-restore-2",
          });
        }
        if (phase === "return" && !failedOnce) {
          failedOnce = true;
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        return jsonResponse({
          limit: 20,
          status: null,
          items: [pageItem("delivery-restore-2", 2)],
          previous_cursor: "cursor-restore-1",
          next_cursor: null,
        });
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/notifications/deliveries");
    await screen.findByRole("region", { name: "投递记录" });
    await waitFor(() =>
      expect(
        document.getElementById("notification-delivery-delivery-restore-2"),
      ).not.toBeNull(),
    );
    await userEvent.click(screen.getByRole("link", { name: "Configuration" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    phase = "return";
    router.history.back();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/operations/notifications/deliveries",
      ),
    );
    expect(
      await screen.findByRole("button", { name: "重新读取" }),
    ).toBeVisible();
    expect(
      document.getElementById("notification-delivery-delivery-restore-2"),
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    await waitFor(() =>
      expect(
        document.getElementById("notification-delivery-delivery-restore-2"),
      ).not.toBeNull(),
    );
    expect(
      document.getElementById("notification-delivery-delivery-restore-1"),
    ).not.toBeNull();
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("starts one first delivery read after initial session restore and keeps its failure for one manual retry", async () => {
    let failedOnce = false;
    const listUrl = (call: Call) => call.url.startsWith("/api/notifications?");
    const { calls } = recordingFetch((call) => {
      if (call.url === "/api/auth/status") {
        return jsonResponse({
          authenticated: true,
          firstAdministratorRequired: false,
          configurationRequired: false,
          account: {
            principalId: TOKEN,
            accountId: "account-restore",
            username: "admin",
            roles: ["admin"],
            permissions: ["notifications.read"],
          },
          expiresAt: null,
          absoluteExpiresAt: null,
        });
      }
      if (call.method === "GET" && listUrl(call)) {
        if (!failedOnce) {
          failedOnce = true;
          return jsonResponse({ error: { code: "service_unavailable" } }, 503);
        }
        return jsonResponse({
          limit: 20,
          status: null,
          items: [
            {
              deliveryId: "delivery-first-read-1",
              webhookId: WEBHOOK_ID,
              eventType: "task.failed",
              eventId: "task:first-read-1:failed",
              status: "dead-letter",
              attempts: 2,
              failureCategory: "http_400",
              responseStatus: 400,
              nextAttemptAt: "2026-12-04T00:24:00Z",
              createdAt: "2026-12-04T00:20:00Z",
              updatedAt: "2026-12-04T00:24:00Z",
              deliveredAt: null,
            },
          ],
          previous_cursor: null,
          next_cursor: null,
        });
      }
      return undefined;
    });
    authStore.clearToken();
    authStore.beginSessionRestore();
    const { router } = renderApp(
      "/operations/notifications/deliveries?status=dead-letter",
    );
    expect(
      await screen.findByRole("button", { name: "重新读取" }),
    ).toBeVisible();
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(calls.filter(listUrl)).toHaveLength(1);
    expect(
      document.getElementById("notification-delivery-delivery-first-read-1"),
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(
      await screen.findByRole("region", { name: "投递记录" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        document.getElementById("notification-delivery-delivery-first-read-1"),
      ).not.toBeNull(),
    );
    expect(calls.filter(listUrl)).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls.filter(listUrl)).toHaveLength(2);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it("clears the previous account's delivery state and ignores its late first read", async () => {
    const held = heldResponse();
    let reads = 0;
    const listItem = (deliveryId: string) => ({
      deliveryId,
      webhookId: WEBHOOK_ID,
      eventType: "task.failed",
      eventId: `task:${deliveryId}:failed`,
      status: "dead-letter",
      attempts: 2,
      failureCategory: "http_400",
      responseStatus: 400,
      nextAttemptAt: "2026-12-04T00:24:00Z",
      createdAt: "2026-12-04T00:20:00Z",
      updatedAt: "2026-12-04T00:24:00Z",
      deliveredAt: null,
    });
    const { calls } = recordingFetch(async (call) => {
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        reads += 1;
        if (reads === 1) {
          await held.gate;
          return jsonResponse({
            limit: 20,
            status: null,
            items: [listItem("delivery-account-a")],
            previous_cursor: null,
            next_cursor: null,
          });
        }
        return jsonResponse({
          limit: 20,
          status: null,
          items: [listItem("delivery-account-b")],
          previous_cursor: null,
          next_cursor: null,
        });
      }
      return undefined;
    });
    const account = (principalId: string, username: string) => ({
      principalId,
      accountId: `${principalId}-account`,
      username,
      roles: ["admin"],
      permissions: ["notifications.read"],
    });
    authStore.setSession(account("account-a", "alice"));
    renderApp("/operations/notifications/deliveries");
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.startsWith("/api/notifications?")),
      ).toHaveLength(1),
    );
    await act(async () => {
      authStore.setSession(account("account-b", "bob"));
    });
    await waitFor(() =>
      expect(
        document.getElementById("notification-delivery-delivery-account-b"),
      ).not.toBeNull(),
    );
    const switched = calls.filter((call) =>
      call.url.startsWith("/api/notifications?"),
    );
    expect(switched).toHaveLength(2);
    held.release();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(
      document.getElementById("notification-delivery-delivery-account-a"),
    ).toBeNull();
    expect(
      document.getElementById("notification-delivery-delivery-account-b"),
    ).not.toBeNull();
    expect(
      calls.filter((call) => call.url.startsWith("/api/notifications?")),
    ).toHaveLength(2);
  });

  it("preserves the two browsed batches across repeated settings returns and then loads only the next cursor", async () => {
    let observerCallback: IntersectionObserverCallback | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          observerCallback = callback;
        }
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const pageItem = (id: string) => ({
      deliveryId: id,
      webhookId: WEBHOOK_ID,
      eventType: "task.failed",
      eventId: `task:${id}:failed`,
      status: "dead-letter",
      attempts: 2,
      failureCategory: "http_400",
      responseStatus: 400,
      nextAttemptAt: "2026-12-04T00:24:00Z",
      createdAt: "2026-12-04T00:20:00Z",
      updatedAt: "2026-12-04T00:24:00Z",
      deliveredAt: null,
    });
    const { calls } = recordingFetch((call) => {
      if (call.method === "GET" && call.url.startsWith("/api/notifications?")) {
        const cursor = new URL(call.url, "http://localhost").searchParams.get(
          "cursor",
        );
        if (cursor === null) {
          return jsonResponse({
            limit: 20,
            status: null,
            items: [
              pageItem("delivery-batch-1a"),
              pageItem("delivery-batch-1b"),
            ],
            previous_cursor: null,
            next_cursor: "cursor-batch-2",
          });
        }
        if (cursor === "cursor-batch-2") {
          return jsonResponse({
            limit: 20,
            status: null,
            items: [
              pageItem("delivery-batch-2a"),
              pageItem("delivery-batch-2b"),
            ],
            previous_cursor: "cursor-batch-1",
            next_cursor: "cursor-batch-3",
          });
        }
        return jsonResponse({
          limit: 20,
          status: null,
          items: [pageItem("delivery-batch-3a")],
          previous_cursor: "cursor-batch-2",
          next_cursor: null,
        });
      }
      return undefined;
    });
    const listCursors = (from: number) =>
      calls
        .slice(from)
        .filter((call) => call.url.startsWith("/api/notifications?"))
        .map((call) =>
          new URL(call.url, "http://localhost").searchParams.get("cursor"),
        );
    authStore.setToken(TOKEN);
    const { router } = renderApp("/operations/notifications/deliveries");
    const rowIds = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          "li:is(.mf-notification-list-card, [data-webhook-row])",
        ),
      ).map((row) => row.id);
    await screen.findByRole("region", { name: "投递记录" });
    await waitFor(() => expect(rowIds()).toHaveLength(2));
    observerCallback?.(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
    await waitFor(() => expect(rowIds()).toHaveLength(4));
    const order = rowIds();
    expect(order).toEqual([
      "notification-delivery-delivery-batch-1a",
      "notification-delivery-delivery-batch-1b",
      "notification-delivery-delivery-batch-2a",
      "notification-delivery-delivery-batch-2b",
    ]);

    for (let visit = 0; visit < 2; visit += 1) {
      await userEvent.click(
        screen.getByRole("link", { name: "Configuration" }),
      );
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/configuration"),
      );
      const beforeReturn = calls.length;
      router.history.back();
      await waitFor(() =>
        expect(router.state.location.pathname).toBe(
          "/operations/notifications/deliveries",
        ),
      );
      await waitFor(() =>
        expect(listCursors(beforeReturn)).toEqual([null, "cursor-batch-2"]),
      );
      await waitFor(() => expect(rowIds()).toEqual(order));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(listCursors(beforeReturn)).toEqual([null, "cursor-batch-2"]);
    }

    const beforeTail = calls.length;
    observerCallback?.(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
    await waitFor(() => expect(rowIds()).toHaveLength(5));
    expect(listCursors(beforeTail)).toEqual(["cursor-batch-3"]);
    expect(rowIds()).toEqual([
      ...order,
      "notification-delivery-delivery-batch-3a",
    ]);
    const afterTail = calls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(listCursors(afterTail)).toEqual([]);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });

  it.each(["first", "second"] as const)(
    "keeps the restore cursor and order after the %s batch fails and retries",
    async (failureBatch) => {
      let observerCallback: IntersectionObserverCallback | undefined;
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(callback: IntersectionObserverCallback) {
            observerCallback = callback;
          }
          observe() {}
          disconnect() {}
          unobserve() {}
        },
      );
      let phase = "initial";
      let failed = false;
      const pageItem = (id: string) => ({
        deliveryId: id,
        webhookId: WEBHOOK_ID,
        eventType: "task.failed",
        eventId: `task:${id}:failed`,
        status: "dead-letter",
        attempts: 2,
        failureCategory: "http_400",
        responseStatus: 400,
        nextAttemptAt: "2026-12-04T00:24:00Z",
        createdAt: "2026-12-04T00:20:00Z",
        updatedAt: "2026-12-04T00:24:00Z",
        deliveredAt: null,
      });
      const { calls } = recordingFetch((call) => {
        if (
          call.method === "GET" &&
          call.url.startsWith("/api/notifications?")
        ) {
          const cursor = new URL(call.url, "http://localhost").searchParams.get(
            "cursor",
          );
          if (
            phase === "restore" &&
            !failed &&
            ((failureBatch === "first" && cursor === null) ||
              (failureBatch === "second" && cursor === "cursor-batch-2"))
          ) {
            failed = true;
            return jsonResponse(
              { error: { code: "service_unavailable" } },
              503,
            );
          }
          if (cursor === null) {
            return jsonResponse({
              limit: 20,
              status: null,
              items: [
                pageItem("delivery-retry-1a"),
                pageItem("delivery-retry-1b"),
              ],
              previous_cursor: null,
              next_cursor: "cursor-batch-2",
            });
          }
          if (cursor === "cursor-batch-2") {
            return jsonResponse({
              limit: 20,
              status: null,
              items: [
                pageItem("delivery-retry-2a"),
                pageItem("delivery-retry-2b"),
              ],
              previous_cursor: "cursor-batch-1",
              next_cursor: "cursor-batch-3",
            });
          }
          return jsonResponse({
            limit: 20,
            status: null,
            items: [pageItem("delivery-retry-3a")],
            previous_cursor: "cursor-batch-2",
            next_cursor: null,
          });
        }
        return undefined;
      });
      const listCursors = (from: number) =>
        calls
          .slice(from)
          .filter((call) => call.url.startsWith("/api/notifications?"))
          .map((call) =>
            new URL(call.url, "http://localhost").searchParams.get("cursor"),
          );
      authStore.setToken(TOKEN);
      const { router } = renderApp("/operations/notifications/deliveries");
      const rowIds = () =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            "li:is(.mf-notification-list-card, [data-webhook-row])",
          ),
        ).map((row) => row.id);
      await screen.findByRole("region", { name: "投递记录" });
      await waitFor(() => expect(rowIds()).toHaveLength(2));
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      await waitFor(() => expect(rowIds()).toHaveLength(4));
      const order = rowIds();
      await userEvent.click(
        screen.getByRole("link", { name: "Configuration" }),
      );
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/configuration"),
      );
      phase = "restore";
      const beforeReturn = calls.length;
      router.history.back();
      await waitFor(() =>
        expect(router.state.location.pathname).toBe(
          "/operations/notifications/deliveries",
        ),
      );
      expect(
        await screen.findByRole("button", { name: "重新读取" }),
      ).toBeVisible();
      const beforeRetry = calls.length;
      await userEvent.click(screen.getByRole("button", { name: "重新读取" }));
      await waitFor(() =>
        expect(listCursors(beforeRetry)).toEqual([null, "cursor-batch-2"]),
      );
      await waitFor(() => expect(rowIds()).toEqual(order));
      expect(listCursors(beforeReturn).slice(-2)).toEqual([
        null,
        "cursor-batch-2",
      ]);
      const beforeTail = calls.length;
      observerCallback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      await waitFor(() => expect(rowIds()).toHaveLength(5));
      expect(listCursors(beforeTail)).toEqual(["cursor-batch-3"]);
      expect(rowIds()).toEqual([
        ...order,
        "notification-delivery-delivery-retry-3a",
      ]);
      expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    },
  );

  it("keeps the page header and tabs with a fixed retry when the first Webhook read fails", async () => {
    let fail = true;
    recordingFetch((call) => {
      if (
        fail &&
        call.method === "GET" &&
        call.url === "/api/operations/notifications/webhooks"
      ) {
        fail = false;
        return jsonResponse({ error: { code: "service_unavailable" } }, 503);
      }
      return undefined;
    });
    authStore.setToken(TOKEN);
    renderApp("/operations/notifications");
    expect(await screen.findByRole("heading", { name: "通知" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Webhook" })).toBeVisible();
    expect(screen.getByRole("link", { name: "投递记录" })).toBeVisible();
    expect(await screen.findByText("Operations unavailable")).toBeVisible();
    expect(screen.getByRole("button", { name: "新建 Webhook" })).toBeDisabled();
    const retry = screen.getByRole("button", { name: "重新读取" });
    expect(retry).toBeEnabled();
    await userEvent.click(retry);
    await waitFor(() => expect(screen.getByText("ops-webhook")).toBeVisible());
    expect(screen.queryByText("Operations unavailable")).toBeNull();
    expect(screen.getByRole("button", { name: "新建 Webhook" })).toBeEnabled();
  });
});

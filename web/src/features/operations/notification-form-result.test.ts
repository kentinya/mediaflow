import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearNotificationFormDraft,
  draftBaselineMatches,
  notificationFormDraftScope,
  readNotificationFormDraft,
  writeNotificationFormDraft,
  type NotificationFormDraft,
} from "./notification-form-draft";
import {
  notificationFormNotice,
  notificationFormOutcomeState,
  orderNotificationRows,
  readNotificationFormOutcome,
} from "./notification-form-result";
import type { WebhookFormValues } from "./notification-presentation";

const PRINCIPAL = "notification-admin";
const FORM: WebhookFormValues = {
  url: "https://example.invalid/hooks/new",
  secretEnv: "MEDIAFLOW_WEBHOOK_SECRET",
  events: ["task.completed"],
  enabled: true,
  timeoutSeconds: "10",
  maxAttempts: "5",
  baseRetrySeconds: "5",
  maxRetrySeconds: "300",
};

const DRAFT: NotificationFormDraft = {
  kind: "edit",
  subject: "ops-webhook",
  revisionId: "revision-active-1",
  version: 3,
  form: FORM,
};

/**
 * The retained Webhook form input: it survives an explicit re-entry for its own
 * principal and exact card, it never becomes a sent request, and a moved Active
 * keeps the input while requiring one explicit current-configuration check.
 */
describe("[Task65.2] Notification form drafts", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });
  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("retains one reviewed form for its own principal and card", () => {
    expect(
      writeNotificationFormDraft(
        PRINCIPAL,
        notificationFormDraftScope("edit", "ops-webhook"),
        DRAFT,
      ),
    ).toBe(true);
    expect(
      readNotificationFormDraft(
        PRINCIPAL,
        notificationFormDraftScope("edit", "ops-webhook"),
      ),
    ).toEqual(DRAFT);
    // Another principal and another card never adopt it.
    expect(
      readNotificationFormDraft(
        "another-admin",
        notificationFormDraftScope("edit", "ops-webhook"),
      ),
    ).toBeNull();
    expect(
      readNotificationFormDraft(
        PRINCIPAL,
        notificationFormDraftScope("edit", "sibling-webhook"),
      ),
    ).toBeNull();
  });

  it("keeps the copy identity with the copy draft", () => {
    const copy: NotificationFormDraft = {
      ...DRAFT,
      kind: "copy",
      subject: "ops-webhook",
      copyId: "reviewed-copy",
    };
    expect(
      writeNotificationFormDraft(
        PRINCIPAL,
        notificationFormDraftScope("copy", "ops-webhook"),
        copy,
      ),
    ).toBe(true);
    expect(
      readNotificationFormDraft(
        PRINCIPAL,
        notificationFormDraftScope("copy", "ops-webhook"),
      )?.copyId,
    ).toBe("reviewed-copy");
  });

  it("clears the exact draft without touching another card's input", () => {
    writeNotificationFormDraft(PRINCIPAL, "edit:ops-webhook", DRAFT);
    writeNotificationFormDraft(PRINCIPAL, "create", {
      ...DRAFT,
      kind: "create",
      subject: "",
    });
    clearNotificationFormDraft(PRINCIPAL, "edit:ops-webhook");
    expect(readNotificationFormDraft(PRINCIPAL, "edit:ops-webhook")).toBeNull();
    expect(readNotificationFormDraft(PRINCIPAL, "create")).not.toBeNull();
  });

  it("ignores refresh-only storage drafts and keeps the page-session draft", () => {
    clearNotificationFormDraft(PRINCIPAL, "create");
    window.sessionStorage.setItem(
      `mediaflow.notification.form-draft:v1:${encodeURIComponent(PRINCIPAL)}:create`,
      JSON.stringify(DRAFT),
    );
    expect(readNotificationFormDraft(PRINCIPAL, "create")).toBeNull();
    expect(writeNotificationFormDraft(PRINCIPAL, "create", DRAFT)).toBe(true);
    expect(readNotificationFormDraft(PRINCIPAL, "create")).not.toBeNull();
    clearNotificationFormDraft(PRINCIPAL, "create");
    expect(readNotificationFormDraft(PRINCIPAL, "create")).toBeNull();
  });

  it("matches only the exact Active the input was reviewed against", () => {
    expect(
      draftBaselineMatches(DRAFT, {
        revisionId: "revision-active-1",
        version: 3,
      }),
    ).toBe(true);
    expect(
      draftBaselineMatches(DRAFT, {
        revisionId: "revision-active-2",
        version: 4,
      }),
    ).toBe(false);
    expect(draftBaselineMatches(DRAFT, null)).toBe(false);
  });
});

/**
 * The one outcome a settled form hands to the inventory: the operator's own
 * words, the definition that action really created or saved, and the placement
 * of the row the server read back.
 */
describe("[Task65.2] Notification form outcomes", () => {
  it("names each action in its own words", () => {
    expect(notificationFormNotice({ kind: "created", webhookId: "a" })).toEqual(
      {
        message: "已新建 Webhook「a」。",
        tone: "status",
        mark: "a",
        after: null,
      },
    );
    expect(
      notificationFormNotice({ kind: "saved", webhookId: "a" }).message,
    ).toBe("已保存 Webhook「a」。");
    const copied = notificationFormNotice({
      kind: "copied",
      webhookId: "a-copy",
      sourceWebhookId: "a",
    });
    expect(copied.message).toBe("已保存停用副本「a-copy」。");
    expect(copied.after).toBe("a");
    expect(
      notificationFormNotice({
        kind: "removed",
        action: "copy",
        subject: "gone",
      }),
    ).toMatchObject({
      message: "复制源已被移除，本次未保存。",
      tone: "error",
    });
    expect(notificationFormNotice({ kind: "timeout" })).toMatchObject({
      message: "操作超时，请以实际页面为准",
      tone: "warning",
      mark: null,
    });
  });

  it("round-trips the outcome a card carries back to the list", () => {
    const state = notificationFormOutcomeState({
      kind: "copied",
      webhookId: "a-copy",
      sourceWebhookId: "a",
    });
    expect(readNotificationFormOutcome(state)).toEqual({
      kind: "copied",
      webhookId: "a-copy",
      sourceWebhookId: "a",
    });
    expect(readNotificationFormOutcome({})).toBeNull();
    expect(
      readNotificationFormOutcome({
        notificationFormOutcome: { kind: "created", webhookId: "../escape" },
      }),
    ).toBeNull();
  });

  it("places a created row first and a copy directly after its source", () => {
    const rows = [{ id: "a" }, { id: "b" }];
    const idOf = (row: { id: string }) => row.id;
    expect(orderNotificationRows(rows, "b", null, idOf)).toEqual([
      { id: "b" },
      { id: "a" },
    ]);
    expect(
      orderNotificationRows(
        [{ id: "a-copy" }, { id: "a" }, { id: "b" }],
        "a-copy",
        "a",
        idOf,
      ),
    ).toEqual([{ id: "a" }, { id: "a-copy" }, { id: "b" }]);
    // A row the read did not return is never invented.
    expect(orderNotificationRows(rows, "missing", "a", idOf)).toEqual(rows);
    expect(orderNotificationRows(rows, null, null, idOf)).toEqual(rows);
  });
});

import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import type { NotificationDefinitionsPage } from "../../../entities/operations/notification";
import { authStore } from "../../../shared/api/auth-store";
import { useNotificationFormSignIn } from "../../../shared/auth/form-sign-in";
import {
  captureRowRemoval,
  focusAvailableEntry,
} from "../../../shared/ui/inventory-row-feedback";
import { AutomationSuccessToast } from "../automation/AutomationSuccessToast";
import { NotificationShortNotice } from "./NotificationShortNotice";
import type { NotificationListActionResult } from "./NotificationActionConfirmation";
import type { NotificationActionTarget } from "./use-notification-list-cards";
import type { useNotificationListReadback } from "./use-notification-list-readback";
import {
  notificationFormNotice,
  readNotificationFormOutcome,
  type NotificationFormOutcome,
} from "./notification-form-result";
import { notificationListQueryKey } from "./notification-query";
import { NOTIFICATION_TIMEOUT_MESSAGE } from "./notification-submission";
import { NOTIFICATION_TEST_UNKNOWN_MESSAGE } from "./notification-test-result";

/** Capture the rows below one removed card so the settled list can close the gap once. */
function captureNotificationRemoval(webhookId: string): (() => void) | null {
  const removed = document
    .getElementById(`notification-definition-${webhookId}`)
    ?.closest("li");
  return captureRowRemoval(removed);
}

type NotificationListFeedbackOptions = Pick<
  ReturnType<typeof useNotificationListReadback>,
  | "startReadback"
  | "completeFormReadback"
  | "releaseTestReadback"
  | "canRestoreActionFocus"
> & {
  readonly livePage: NotificationDefinitionsPage | null;
  readonly isFetching: boolean;
};

export function useNotificationListFeedback({
  startReadback,
  completeFormReadback,
  releaseTestReadback,
  canRestoreActionFocus,
  livePage,
  isFetching,
}: NotificationListFeedbackOptions) {
  const navigate = useNavigate();
  const location = useLocation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [toast, setToast] = useState<ReturnType<
    typeof notificationFormNotice
  > | null>(null);
  const presentedOutcome = useRef<unknown>(null);
  const removalMotion = useRef<(() => void) | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    readonly message: string;
    readonly tone: "status" | "error" | "warning";
  } | null>(null);
  // A signed-test failure is a longer, closeable statement than the ordinary
  // short notice: it distinguishes a sent request from a MediaFlow refusal and
  // keeps the next step readable. Closing it returns focus to the row entry.
  const [testFailure, setTestFailure] = useState<{
    readonly sequence: number;
    readonly message: string;
  } | null>(null);
  const testFailureFocusId = useRef<string | null>(null);
  const dismissNotice = useCallback(() => {
    setToast(null);
    setActionNotice(null);
    setTestFailure(null);
  }, []);

  const [focusAfterRead, setFocusAfterRead] = useState<{
    readonly action: "view" | "enable" | "disable" | "entry";
    readonly webhookId: string;
    readonly index: number;
    readonly entryId?: string;
  } | null>(null);
  const returnToSignIn = useNotificationFormSignIn();

  const presentFormOutcome = useCallback(
    (outcome: NotificationFormOutcome) => {
      // Give the original result at card exit. The independent list read places
      // the currently published definition and has its own feedback.
      setToast(notificationFormNotice(outcome));
      completeFormReadback(outcome);
    },
    [completeFormReadback],
  );

  useEffect(() => {
    const outcome = readNotificationFormOutcome(location.state);
    if (outcome === null || presentedOutcome.current === location.state) return;
    presentedOutcome.current = location.state;
    presentFormOutcome(outcome);
    void navigate({
      to: "/operations/notifications",
      search: {},
      state: {} as never,
      replace: true,
    });
  }, [location.state, navigate, presentFormOutcome]);

  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(() => setToast(null), 4_000);
    const unsubscribe = router.subscribe(
      "onBeforeNavigate",
      ({ toLocation }) => {
        if (
          /^\/operations\/notifications\/(webhooks|editor|copy)\//.test(
            toLocation.pathname,
          )
        ) {
          setToast(null);
        }
      },
    );
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [router, toast]);

  const notice =
    actionNotice !== null ? (
      <NotificationShortNotice
        message={actionNotice.message}
        tone={actionNotice.tone}
        corner={actionNotice.tone !== "status"}
      />
    ) : toast !== null ? (
      <NotificationShortNotice
        message={toast.message}
        tone={toast.tone}
        corner={toast.tone !== "status"}
      />
    ) : null;

  useEffect(() => {
    if (actionNotice === null) return;
    const timer = window.setTimeout(() => setActionNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [actionNotice]);

  /**
   * Continue from the current list after a settled command.
   *
   * A completed toggle continues on the row's opposite action, a completed
   * removal on its neighbour, and a known refusal returns to the entry that
   * opened the card while it still exists. When a competing command removed
   * that row, the nearest remaining entry or the list itself keeps the
   * keyboard usable.
   */
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (focusAfterRead === null) return;
    if (isFetching || !canRestoreActionFocus) return;
    if (focusAfterRead.action === "view") {
      const motion = removalMotion.current;
      removalMotion.current = null;
      motion?.();
    }
    setFocusAfterRead(null);
    if (focusAfterRead.action === "entry") {
      if (focusAvailableEntry([focusAfterRead.entryId]) !== null) return;
    }
    if (focusAfterRead.action === "view" || focusAfterRead.action === "entry") {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".mf-notifications-page [data-webhook-row]",
        ),
      );
      if (rows.length === 0) {
        focusAvailableEntry([
          "notification-create-entry",
          "notification-definitions-background",
        ]);
        return;
      }
      const order = [
        ...rows.slice(focusAfterRead.index),
        ...rows.slice(0, focusAfterRead.index).reverse(),
      ];
      focusAvailableEntry(
        order.map(
          (row) =>
            row.querySelector<HTMLElement>("[id^='notification-view-']")?.id ??
            null,
        ),
      );
      return;
    }
    focusAvailableEntry([
      `notification-${focusAfterRead.action}-${focusAfterRead.webhookId}`,
    ]);
  }, [focusAfterRead, livePage, isFetching, canRestoreActionFocus]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const settleAction = (
    result: NotificationListActionResult,
    settledTarget: NotificationActionTarget,
    rowIndex: number,
  ) => {
    if (result.kind === "tested") {
      if (result.signIn) {
        authStore.setEntryNotice({
          kind: "warning",
          title: "登录已过期",
          message: result.message,
          nextAction: "请重新登录后回到清单，核对当前 Webhook 再重新选择。",
        });
        returnToSignIn();
        return;
      }
      if (result.tone === "success") {
        setActionNotice({ message: result.message, tone: "status" });
        setFocusAfterRead({
          action: "entry",
          webhookId: result.webhookId,

          index: rowIndex,
          entryId: `notification-test-${result.webhookId}`,
        });
        startReadback(
          {
            published: null,
            outcome: null,
          },
          result.readbackId,
        );
        return;
      }
      if (result.shortNotice) {
        // A moved configuration is a MediaFlow refusal, not a receiver
        // failure: the fixed design states it in the one short corner notice.
        setActionNotice({ message: result.message, tone: "error" });
      } else {
        testFailureFocusId.current = `notification-test-${result.webhookId}`;
        setTestFailure({ sequence: Date.now(), message: result.message });
      }
      setFocusAfterRead({
        action: "entry",
        webhookId: result.webhookId,

        index: rowIndex,
        entryId: `notification-test-${result.webhookId}`,
      });
      if (!releaseTestReadback(result.readbackId)) {
        void queryClient.invalidateQueries({
          queryKey: [notificationListQueryKey],
        });
      }
      return;
    }
    if (result.kind === "timeout") {
      setActionNotice({
        message:
          result.action === "test"
            ? NOTIFICATION_TEST_UNKNOWN_MESSAGE
            : NOTIFICATION_TIMEOUT_MESSAGE,
        tone: "warning",
      });
      if (result.action === "test") {
        setFocusAfterRead({
          action: "entry",
          webhookId: settledTarget.webhookId,

          index: rowIndex,
          entryId: `notification-test-${settledTarget.webhookId}`,
        });
      }
      if (result.action === "test") {
        void queryClient.invalidateQueries({
          queryKey: [notificationListQueryKey],
        });
      }
      return;
    }
    if (result.kind === "rejected") {
      if (result.signIn) {
        authStore.setEntryNotice({
          kind: "warning",
          title: "登录已过期",
          message: result.message,
          nextAction: "请重新登录后回到清单，核对当前状态再重新选择。",
        });
        returnToSignIn();
        return;
      }
      setActionNotice({ message: result.message, tone: "error" });
      setFocusAfterRead({
        action: "entry",
        webhookId: result.webhookId,

        index: rowIndex,
        entryId:
          result.action === "delete"
            ? `notification-delete-${result.webhookId}`
            : `notification-${result.action}-${result.webhookId}`,
      });
      void queryClient.invalidateQueries({
        queryKey: [notificationListQueryKey],
      });
      return;
    }
    const verb =
      result.action === "delete"
        ? "删除"
        : result.action === "enable"
          ? "启用"
          : "停用";
    setActionNotice({
      message: `「${result.webhookId}」已${verb}`,
      tone: "status",
    });
    if (result.action === "delete") {
      removalMotion.current = captureNotificationRemoval(result.webhookId);
    }
    setFocusAfterRead({
      action:
        result.action === "delete"
          ? "view"
          : result.action === "enable"
            ? "disable"
            : "enable",
      webhookId: result.webhookId,

      index: rowIndex,
    });
    // The command is confirmed; this read only places it on the current list.
    startReadback(
      {
        published: result.published ?? null,
        outcome: null,
      },
      result.readbackId,
    );
  };

  const notices = (
    <>
      {notice}
      {testFailure !== null && (
        <AutomationSuccessToast
          toast={{
            sequence: testFailure.sequence,
            message: testFailure.message,
            tone: "error",
          }}
          onClose={() => {
            setTestFailure(null);
            const id = testFailureFocusId.current;
            const target = id === null ? null : document.getElementById(id);
            (
              target ??
              document.getElementById("notification-definitions-background")
            )?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );

  return { dismissNotice, presentFormOutcome, settleAction, notices };
}

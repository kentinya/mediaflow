import { startCardOpening } from "../../shared/ui/card-opening";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  StorageActiveIdentity,
  StorageCheckEvidenceModel,
  StorageDetailModel,
} from "../../entities/storage/storage-management";
import { ApiReadError } from "../../shared/api/api-errors";
import {
  fetchStorageCheckRun,
  fetchStorageDetail,
} from "../../shared/api/storage-management-api";
import { authStore } from "../../shared/api/auth-store";
import { useExpiredSignIn } from "../../shared/auth/form-sign-in";
import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";

export interface StorageViewIntent {
  readonly intentId: number;
  readonly principalId: string;
  readonly storageId: string;
  /**
   * The exact list entry this View was invoked from.
   *
   * The card is painted later than the click, so the entry is taken from the
   * gesture rather than from whatever the document focuses meanwhile: closing
   * the loading, failed or timed-out card returns here.
   */
  readonly entryId: string;
  readonly active: StorageActiveIdentity;
}

export interface StorageDetailNotice {
  readonly title: string;
  readonly summary: string;
}

export type StorageDetailOpeningPhase =
  "reading" | "loading" | "ready" | "failed" | "timeout";

export interface StorageDetailReadState {
  readonly detail: StorageDetailModel | null;
  readonly failed: boolean;
  /** The opening explicitly answered that this Storage is no longer present. */
  readonly missing: boolean;
  readonly notice: StorageDetailNotice | null;
  /** From the request onward: no card, compact card, or the full detail. */
  readonly phase: StorageDetailOpeningPhase;
  /** The compact loading card was already on screen for this outcome. */
  readonly shown: boolean;
  /** The entry this View was opened from, kept for every stage of the card. */
  readonly entryId: string | null;
}

type CheckFailureKind =
  | "active"
  | "missing"
  | "permission"
  | "connection"
  | "root"
  | "credentials"
  | "unknown"
  | "check";

interface CheckAttempt {
  readonly key: string;
  readonly principalId: string;
  readonly storageId: string;
  readonly active: StorageActiveIdentity;
  readonly baselineCheckedAt: string | null;
  readonly generation: number;
  readonly phase: "running" | "unknown" | "passed" | "failed";
  readonly failureKind: CheckFailureKind | null;
  /**
   * The server or an unconfirmed outcome forbids a new check POST for this
   * exact Active: a later View only reconciles through its own detail GET
   * until newer, safe evidence for the same Active explains the outcome.
   */
  readonly retryBlocked: boolean;
}

interface RetainedCheckAttempt {
  readonly version: 1;
  readonly principalId: string;
  readonly storageId: string;
  readonly active: StorageActiveIdentity;
  readonly baselineCheckedAt: string | null;
  readonly phase: "running" | "unknown" | "failed";
  readonly failureKind: CheckFailureKind | null;
  readonly retryBlocked: boolean;
}

const CHECK_FAILURE_KINDS: readonly CheckFailureKind[] = [
  "active",
  "missing",
  "permission",
  "connection",
  "root",
  "credentials",
  "unknown",
  "check",
];

const RETAINED_PREFIX = "mediaflow.storage.detail-check:v1:";
const attempts = new Map<string, CheckAttempt>();
const listeners = new Set<() => void>();

function attemptKey(
  principalId: string,
  storageId: string,
  active: StorageActiveIdentity,
): string {
  return [
    principalIdStorageSegment(principalId),
    encodeURIComponent(storageId),
    encodeURIComponent(active.revisionId),
    String(active.revisionSequence ?? active.version),
  ].join(":");
}

function retainedKey(key: string): string {
  return `${RETAINED_PREFIX}${key}`;
}

function isActive(value: unknown): value is StorageActiveIdentity {
  if (value === null || typeof value !== "object") return false;
  const active = value as Record<string, unknown>;
  return (
    typeof active.revisionId === "string" &&
    active.revisionId.length > 0 &&
    typeof active.version === "number" &&
    Number.isSafeInteger(active.version) &&
    (active.revisionSequence === null ||
      (typeof active.revisionSequence === "number" &&
        Number.isSafeInteger(active.revisionSequence))) &&
    typeof active.status === "string"
  );
}

function readRetained(key: string): RetainedCheckAttempt | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(retainedKey(key));
    if (raw === null || raw.length > 4096) return null;
    const value = JSON.parse(raw) as unknown;
    if (value === null || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (
      record.version !== 1 ||
      typeof record.principalId !== "string" ||
      typeof record.storageId !== "string" ||
      !isActive(record.active) ||
      (record.baselineCheckedAt !== null &&
        typeof record.baselineCheckedAt !== "string") ||
      (record.phase !== "running" &&
        record.phase !== "unknown" &&
        record.phase !== "failed")
    ) {
      return null;
    }
    const failureKind =
      record.phase === "failed" &&
      typeof record.failureKind === "string" &&
      (CHECK_FAILURE_KINDS as readonly string[]).includes(record.failureKind)
        ? (record.failureKind as CheckFailureKind)
        : null;
    return {
      version: 1,
      principalId: record.principalId,
      storageId: record.storageId,
      active: record.active,
      baselineCheckedAt: record.baselineCheckedAt,
      phase: record.phase,
      failureKind,
      // Records written before this field existed only ever held an
      // unresolved phase, which already blocks a new check on its own.
      retryBlocked: record.retryBlocked === true,
    };
  } catch {
    return null;
  }
}

function writeRetained(attempt: CheckAttempt): void {
  if (typeof window === "undefined") return;
  try {
    const key = retainedKey(attempt.key);
    // A conclusion that is still resend-blocked is not finished: it must
    // survive a reload of this tab so a fresh page cannot admit a second
    // check for the same account, Storage and Active.
    const releaseResendLimit =
      attempt.phase === "passed" ||
      (attempt.phase === "failed" && !attempt.retryBlocked);
    if (releaseResendLimit) {
      window.sessionStorage.removeItem(key);
      return;
    }
    const retained: RetainedCheckAttempt = {
      version: 1,
      principalId: attempt.principalId,
      storageId: attempt.storageId,
      active: attempt.active,
      baselineCheckedAt: attempt.baselineCheckedAt,
      phase: attempt.phase,
      failureKind: attempt.failureKind,
      retryBlocked: attempt.retryBlocked,
    };
    window.sessionStorage.setItem(key, JSON.stringify(retained));
  } catch {
    // The in-memory attempt remains authoritative for this mounted tab.
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

function currentAttempt(attempt: CheckAttempt): boolean {
  return (
    authStore.getToken() === attempt.principalId &&
    authStore.getGeneration() === attempt.generation
  );
}

function putAttempt(attempt: CheckAttempt): void {
  attempts.set(attempt.key, attempt);
  // A terminal record also drops a retained "running" entry written by an
  // earlier session of the same principal: the request it described ended.
  if (
    currentAttempt(attempt) ||
    attempt.phase === "passed" ||
    attempt.phase === "failed"
  ) {
    writeRetained(attempt);
  }
  notify();
}

function getAttempt(
  principalId: string,
  storageId: string,
  active: StorageActiveIdentity,
): CheckAttempt | null {
  const key = attemptKey(principalId, storageId, active);
  const existing = attempts.get(key);
  if (existing !== undefined) {
    if (existing.principalId !== principalId) return null;
    const generation = authStore.getGeneration();
    if (existing.generation === generation) return existing;
    // The record belongs to an ended session. A late result from that
    // session is fenced out by the map identity, a still-running request can
    // only be reconciled as unknown, and a settled conclusion carries over
    // without inheriting the old session's ownership.
    const owned: CheckAttempt =
      existing.phase === "running"
        ? {
            ...existing,
            generation,
            phase: "unknown",
            failureKind: "unknown",
            retryBlocked: true,
          }
        : { ...existing, generation };
    attempts.set(key, owned);
    return owned;
  }
  const retained = readRetained(key);
  if (
    retained === null ||
    retained.principalId !== principalId ||
    retained.storageId !== storageId ||
    retained.active.revisionId !== active.revisionId ||
    (retained.active.revisionSequence ?? retained.active.version) !==
      (active.revisionSequence ?? active.version)
  ) {
    return null;
  }
  // A reload cannot still own the old network request: an unresolved one is
  // restored as unknown and the next view reconciles it with a detail GET.
  // A resend-blocked conclusion carries over with its exact explanation so
  // the fresh page keeps the same zero-resend boundary.
  const restored: CheckAttempt =
    retained.phase === "failed"
      ? {
          key,
          principalId,
          storageId,
          active,
          baselineCheckedAt: retained.baselineCheckedAt,
          generation: authStore.getGeneration(),
          phase: "failed",
          failureKind: retained.failureKind,
          retryBlocked: retained.retryBlocked,
        }
      : {
          key,
          principalId,
          storageId,
          active,
          baselineCheckedAt: retained.baselineCheckedAt,
          generation: authStore.getGeneration(),
          phase: "unknown",
          failureKind: "unknown",
          retryBlocked: retained.retryBlocked,
        };
  attempts.set(key, restored);
  return restored;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

registerPrincipalSessionDataCleaner(() => {
  attempts.clear();
  if (typeof window === "undefined") return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key?.startsWith(RETAINED_PREFIX)) keys.push(key);
    }
    for (const key of keys) window.sessionStorage.removeItem(key);
  } catch {
    // Auth cleanup does not depend on browser storage availability.
  }
});

const UNKNOWN_NOTICE: StorageDetailNotice = {
  title: "暂未收到读取结果",
  summary: "已显示当前配置。稍后重新查看，系统会先核对上次记录。",
};

function failureNotice(kind: CheckFailureKind): StorageDetailNotice {
  switch (kind) {
    case "active":
      return {
        title: "存储配置已更新",
        summary: "请关闭详情，等清单更新后重新查看。",
      };
    case "missing":
      return {
        title: "存储已不在当前配置中",
        summary: "请关闭详情，待清单读回后选择现有存储。",
      };
    case "permission":
      return {
        title: "当前账号无法执行只读检查",
        summary: "已显示当前配置。请使用具有配置管理权限的账号重新查看。",
      };
    case "connection":
      return {
        title: "连接存储超时",
        summary: "已显示当前配置。请确认存储服务或挂载可用，再重新查看。",
      };
    case "root":
      return {
        title: "无法读取存储根目录",
        summary: "已显示当前配置。请核对根路径和读取权限，再重新查看。",
      };
    case "credentials":
      return {
        title: "存储凭据不可用",
        summary: "已显示当前配置。请修正凭据引用或部署凭据，再重新查看。",
      };
    case "unknown":
      return UNKNOWN_NOTICE;
    case "check":
      return {
        title: "存储读取检查未完成",
        summary: "已显示当前配置。请核对存储状态后重新查看。",
      };
  }
}

function attemptNotice(attempt: CheckAttempt): StorageDetailNotice | null {
  if (attempt.phase === "unknown") return UNKNOWN_NOTICE;
  if (attempt.phase === "failed") {
    return failureNotice(attempt.failureKind ?? "check");
  }
  return null;
}

function resultFailureKind(failureCategory: string | null): CheckFailureKind {
  switch (failureCategory) {
    case "timeout":
    case "connection_failed":
    case "unavailable":
      return "connection";
    case "permission_denied":
    case "not_found":
    case "invalid_path":
      return "root";
    case "authentication_failed":
    case "missing_secret":
      return "credentials";
    case "unknown":
      return "unknown";
    default:
      return "check";
  }
}

/**
 * Codes whose rejection is explicit regardless of status: the server states
 * the check was refused before it ran (version conflict, missing object,
 * RBAC, unavailable Active), so the attempt can be concluded as rejected.
 */
const EXPLICIT_CHECK_REJECTIONS = new Set([
  "configuration_version_conflict",
  "configuration_unavailable",
  "invalid_request",
  "not_found",
  "storage_not_found",
  "forbidden",
  "unauthorized",
]);

/**
 * Combine the HTTP status with the trusted error code to decide whether the
 * request was explicitly rejected. A 5xx (or transport/malformed failure)
 * whose execution cannot be determined stays an unknown outcome: it must be
 * reconciled by a later detail read, never re-sent on a reopened View.
 */
function checkOutcome(
  status: number,
  code: string,
): { readonly unknown: boolean; readonly kind: CheckFailureKind } {
  if (code === "configuration_version_conflict") {
    return { unknown: false, kind: "active" };
  }
  if (code === "not_found" || code === "storage_not_found") {
    return { unknown: false, kind: "missing" };
  }
  if (code === "forbidden" || code === "unauthorized") {
    return { unknown: false, kind: "permission" };
  }
  if (
    status === 0 ||
    status >= 500 ||
    code === "transport_unavailable" ||
    code === "malformed_response" ||
    code === "internal_error" ||
    code === "service_unavailable"
  ) {
    if (!EXPLICIT_CHECK_REJECTIONS.has(code)) {
      return { unknown: true, kind: "unknown" };
    }
  }
  return { unknown: false, kind: "check" };
}

function sameActive(
  left: StorageActiveIdentity | null,
  right: StorageActiveIdentity,
): boolean {
  return (
    left !== null &&
    left.revisionId === right.revisionId &&
    (left.revisionSequence ?? left.version) ===
      (right.revisionSequence ?? right.version)
  );
}

function evidenceIsNewer(
  detail: StorageDetailModel,
  attempt: CheckAttempt,
): boolean {
  const evidence = detail.latestCheck;
  if (
    evidence === null ||
    !evidence.current ||
    evidence.stale ||
    evidence.storageId !== attempt.storageId ||
    evidence.revisionId !== attempt.active.revisionId ||
    evidence.revisionVersion !== attempt.active.version
  ) {
    return false;
  }
  if (attempt.baselineCheckedAt === null) return true;
  const previous = Date.parse(attempt.baselineCheckedAt);
  const current = Date.parse(evidence.checkedAt);
  return (
    Number.isFinite(previous) && Number.isFinite(current) && current > previous
  );
}

const INITIAL_STATE: StorageDetailReadState = {
  detail: null,
  failed: false,
  missing: false,
  notice: null,
  phase: "reading",
  shown: false,
  entryId: null,
};

/**
 * Own one fresh View intent and its exact-Active automatic read check.
 * Ordinary inventory reads never call this hook's POST path. Closing before
 * the detail arrives withdraws that intent's admission for a new check while
 * an already submitted attempt lives in the principal/Storage/Active map and
 * can be reused by a later View.
 */
export function useStorageDetailCheck(
  intent: StorageViewIntent | null,
  onActiveChange: () => void,
): StorageDetailReadState & {
  readonly withdraw: () => void;
} {
  const intentId = intent?.intentId ?? null;
  const [stateIntentId, setStateIntentId] = useState(intentId);
  const [state, setState] = useState<StorageDetailReadState>(INITIAL_STATE);
  if (stateIntentId !== intentId) {
    setStateIntentId(intentId);
    setState(INITIAL_STATE);
  }
  const expiredSignIn = useExpiredSignIn();
  const intentRef = useRef(intent);
  const activeChangeRef = useRef(onActiveChange);
  // Set by the owner the moment a close gesture begins: this intent can no
  // longer admit a new check even while its exit animation still plays.
  const withdrawnRef = useRef<number | null>(null);
  const withdraw = useCallback(() => {
    const current = intentRef.current;
    if (current !== null) withdrawnRef.current = current.intentId;
  }, []);
  useEffect(() => {
    intentRef.current = intent;
    activeChangeRef.current = onActiveChange;
  });

  useEffect(() => {
    if (intent === null) return undefined;
    let cancelled = false;
    let opening: ReturnType<
      typeof startCardOpening<StorageDetailModel>
    > | null = null;
    const principalId = intent.principalId;
    const generation = authStore.getGeneration();
    const openedAttempt = getAttempt(
      principalId,
      intent.storageId,
      intent.active,
    );
    const reusedAttempt =
      openedAttempt?.phase === "running" || openedAttempt?.phase === "unknown";
    const isCurrent = () =>
      !cancelled &&
      intentRef.current?.intentId === intent.intentId &&
      authStore.getToken() === principalId &&
      authStore.getGeneration() === generation;
    // Admission for a new check POST: revoked the moment the operator starts
    // closing this View, so a detail that arrives during the exit animation
    // can neither paint over the closing card nor send a check the operator
    // no longer asked for.
    const admitsNewCheck = () =>
      isCurrent() && withdrawnRef.current !== intent.intentId;
    const publishNotice = (notice: StorageDetailNotice | null) => {
      if (!admitsNewCheck()) return;
      setState((previous) => ({ ...previous, notice }));
    };
    const unsubscribe = subscribe(() => {
      const current = getAttempt(principalId, intent.storageId, intent.active);
      if (current !== null) publishNotice(attemptNotice(current));
    });

    const refreshAuthoritativeDetail = async (attempt: CheckAttempt) => {
      /**
       * The authoritative read-back belongs to whichever View is open right
       * now for the same account, Storage and exact Active: a View reopened
       * while the check was in flight receives the capabilities this check
       * just proved. A View for another account, Storage or Active never
       * sees this receipt.
       */
      const currentViewForAttempt = (): boolean => {
        const current = intentRef.current;
        return (
          current !== null &&
          current.principalId === principalId &&
          current.storageId === attempt.storageId &&
          sameActive(current.active, attempt.active) &&
          authStore.getToken() === principalId &&
          authStore.getGeneration() === generation
        );
      };
      try {
        const refreshed = await fetchStorageDetail(
          principalId,
          attempt.storageId,
        );
        if (!currentViewForAttempt()) return;
        const sameView =
          refreshed.storage.id === attempt.storageId &&
          sameActive(refreshed.activeConfiguration, attempt.active);
        // A View the operator is closing is never repainted: this exact intent
        // is withdrawn and still the one on screen. A View reopened for the
        // same subject is another intent and does receive the read-back.
        const closingThisView =
          intentRef.current?.intentId === intent.intentId &&
          withdrawnRef.current === intent.intentId;
        if (closingThisView) {
          // The already issued check keeps its own settlement.
          if (!sameView) activeChangeRef.current();
          return;
        }
        if (sameView) {
          setState((previous) => ({
            ...previous,
            detail: refreshed,
            failed: false,
          }));
          return;
        }
        // The read-back discovered a successor Active (or object): keep the
        // material this View already shows, mark its version state, tell the
        // operator to close and re-view, and reread the original filtered
        // inventory so the next View uses the new version.
        setState((previous) => ({
          ...previous,
          notice: failureNotice("active"),
        }));
        activeChangeRef.current();
      } catch (error) {
        if (
          error instanceof ApiReadError &&
          error.category === "unauthorized"
        ) {
          if (currentViewForAttempt()) authStore.clearRejectedAuthority();
          return;
        }
        if (error instanceof ApiReadError && error.category === "rejected") {
          // The exact object left the Active configuration while this check
          // ran. Say it on the open View and reread the original filtered
          // inventory so closing cannot reselect a row that no longer exists.
          if (authStore.getToken() === principalId) {
            activeChangeRef.current();
          }
          if (currentViewForAttempt()) {
            setState((previous) => ({
              ...previous,
              notice: failureNotice("missing"),
            }));
          }
        }
      }
    };

    const settle = (
      attempt: CheckAttempt,
      phase: CheckAttempt["phase"],
      failureKind: CheckFailureKind | null,
      refreshDetail: boolean,
      patch?: {
        readonly baselineCheckedAt?: string;
        readonly retryBlocked?: boolean;
        /** Conclude a request whose rejection also ended its session. */
        readonly sessionIndependent?: boolean;
      },
    ) => {
      // Map identity fences a late result from an ended session out of any
      // later attempt recorded under the same key.
      if (attempts.get(attempt.key) !== attempt) return;
      if (!patch?.sessionIndependent && !currentAttempt(attempt)) return;
      const next: CheckAttempt = {
        ...attempt,
        phase,
        failureKind,
        baselineCheckedAt:
          patch?.baselineCheckedAt ?? attempt.baselineCheckedAt,
        retryBlocked: patch?.retryBlocked ?? attempt.retryBlocked,
      };
      putAttempt(next);
      if (refreshDetail) void refreshAuthoritativeDetail(next);
    };

    /**
     * Explain the current conclusion from newer authoritative evidence of the
     * same Active. Only a conclusive, safe record lifts the resend limit; a
     * newer unsafe or still-unknown record updates the explanation while the
     * restriction stays in force.
     */
    const applyEvidence = (
      attempt: CheckAttempt,
      evidence: StorageCheckEvidenceModel,
    ) => {
      const baseline = evidence.checkedAt;
      if (evidence.status === "passed") {
        settle(attempt, "passed", null, false, {
          baselineCheckedAt: baseline,
          retryBlocked: false,
        });
        return;
      }
      const kind = resultFailureKind(evidence.failureCategory);
      if (kind === "unknown") {
        settle(attempt, "unknown", "unknown", false, {
          baselineCheckedAt: baseline,
        });
        return;
      }
      if (!evidence.retrySafe) {
        settle(attempt, "failed", kind, false, {
          baselineCheckedAt: baseline,
          retryBlocked: true,
        });
        return;
      }
      settle(attempt, "failed", kind, false, {
        baselineCheckedAt: baseline,
        retryBlocked: false,
      });
    };

    const runCheck = (detail: StorageDetailModel) => {
      const attempt: CheckAttempt = {
        key: attemptKey(principalId, intent.storageId, intent.active),
        principalId,
        storageId: intent.storageId,
        active: intent.active,
        baselineCheckedAt: detail.latestCheck?.checkedAt ?? null,
        generation,
        phase: "running",
        failureKind: null,
        retryBlocked: false,
      };
      putAttempt(attempt);
      void (async () => {
        const result = await fetchStorageCheckRun(principalId, {
          storageId: intent.storageId,
          expectedRevisionId: intent.active.revisionId,
          expectedVersion:
            intent.active.revisionSequence ?? intent.active.version,
        });
        if (!result.ok) {
          const outcome = checkOutcome(result.status, result.code);
          if (outcome.unknown) {
            // Execution cannot be determined: keep it unknown and forbid a
            // resend until a later detail read explains it.
            settle(attempt, "unknown", "unknown", false, {
              retryBlocked: true,
            });
            return;
          }
          if (result.code === "unauthorized") {
            // A definitive 401 ends this request even though it also ends the
            // session that sent it; the map-identity fence keeps it from
            // touching any later attempt under the same key.
            settle(attempt, "failed", outcome.kind, false, {
              sessionIndependent: true,
            });
            if (currentAttempt(attempt)) {
              authStore.clearRejectedAuthority();
            }
            return;
          }
          if (currentAttempt(attempt) && outcome.kind === "active") {
            activeChangeRef.current();
          }
          settle(attempt, "failed", outcome.kind, false);
          return;
        }
        const model = result.model;
        if (!model.current || model.stale) {
          if (currentAttempt(attempt)) activeChangeRef.current();
          settle(attempt, "failed", "active", false);
          return;
        }
        if (model.status === "passed") {
          settle(attempt, "passed", null, true);
          return;
        }
        const kind = resultFailureKind(model.failureCategory);
        if (kind === "unknown" || !model.retrySafe) {
          settle(attempt, "unknown", kind, false, {
            retryBlocked: !model.retrySafe,
          });
          return;
        }
        settle(attempt, "failed", kind, true, { retryBlocked: false });
      })();
    };

    const acceptDetail = (detail: StorageDetailModel, shown: boolean) => {
      // A close gesture already withdrew this opening: the late detail keeps
      // the card the operator is dismissing exactly as it was and admits no
      // check.
      if (!admitsNewCheck()) return;
      setState((previous) => ({
        ...previous,
        detail,
        entryId: intent.entryId,
        failed: false,
        phase: "ready",
        shown,
      }));
      if (
        detail.storage.id !== intent.storageId ||
        !sameActive(detail.activeConfiguration, intent.active)
      ) {
        publishNotice(failureNotice("active"));
        activeChangeRef.current();
        return;
      }
      if (!detail.storage.enabled || !detail.actions.check?.available) {
        publishNotice(null);
        return;
      }
      const current = getAttempt(principalId, intent.storageId, intent.active);
      if (current !== null) {
        if (current.phase === "running") {
          return;
        }
        if (current.phase === "unknown" || current.retryBlocked) {
          // Read-only reconciliation of an unresolved or server-blocked
          // attempt: this View's own detail read is the whole reconciliation
          // and never admits another POST.
          const evidence = detail.latestCheck;
          if (evidence !== null && evidenceIsNewer(detail, current)) {
            applyEvidence(current, evidence);
          } else {
            publishNotice(
              current.phase === "unknown"
                ? UNKNOWN_NOTICE
                : attemptNotice(current),
            );
          }
          return;
        }
        if (reusedAttempt) {
          // The adopted attempt concluded while this View's detail read was
          // in flight: its own result is this View's result, not a new check.
          publishNotice(attemptNotice(current));
          return;
        }
      }
      if (!admitsNewCheck()) return;
      const unsafeEvidence = detail.latestCheck;
      if (
        unsafeEvidence !== null &&
        unsafeEvidence.status !== "passed" &&
        !unsafeEvidence.retrySafe &&
        unsafeEvidence.current &&
        !unsafeEvidence.stale &&
        unsafeEvidence.storageId === intent.storageId &&
        unsafeEvidence.revisionId === intent.active.revisionId &&
        unsafeEvidence.revisionVersion === intent.active.version
      ) {
        // The server already holds an outcome it forbids re-running for this
        // exact Active — for example evidence written by another tab or an
        // earlier session. Admit no new POST: adopt that evidence as this
        // View's conclusion, exactly like the reconciliation of an attempt
        // this tab still owns.
        const blocked: CheckAttempt = {
          key: attemptKey(principalId, intent.storageId, intent.active),
          principalId,
          storageId: intent.storageId,
          active: intent.active,
          baselineCheckedAt: null,
          generation,
          phase: "unknown",
          failureKind: null,
          retryBlocked: true,
        };
        putAttempt(blocked);
        applyEvidence(blocked, unsafeEvidence);
        return;
      }
      runCheck(detail);
    };

    opening = startCardOpening<StorageDetailModel>(
      (signal) =>
        fetchStorageDetail(principalId, intent.storageId, (url, init) =>
          fetch(url, { ...init, signal }),
        ),
      () =>
        setState((previous) => ({
          ...previous,
          entryId: intent.entryId,
          phase: "loading",
        })),
      (outcome) => {
        if (!admitsNewCheck()) return;
        if (outcome.kind === "timeout") {
          setState({
            detail: null,
            entryId: intent.entryId,
            failed: true,
            missing: false,
            notice: null,
            phase: "timeout",
            shown: true,
          });
          return;
        }
        if (outcome.kind === "failed") {
          if (
            outcome.error instanceof ApiReadError &&
            outcome.error.category === "unauthorized"
          ) {
            expiredSignIn({
              nextAction: "请重新登录后从存储清单重新打开。",
            });
            return;
          }
          const missing =
            outcome.error instanceof ApiReadError &&
            outcome.error.category === "rejected";
          setState({
            detail: null,
            entryId: intent.entryId,
            failed: true,
            missing,
            notice: null,
            phase: "failed",
            shown: outcome.shown,
          });
          return;
        }
        acceptDetail(outcome.value, outcome.shown);
      },
    );

    return () => {
      cancelled = true;
      opening?.cancel();
      unsubscribe();
    };
  }, [expiredSignIn, intent]);

  return {
    ...state,
    withdraw,
  };
}

import { useEffect, useRef, useState } from "react";
import type {
  StorageActiveIdentity,
  StorageCheckResultModel,
  StorageDetailModel,
} from "../../entities/storage/storage-management";
import { ApiReadError } from "../../shared/api/api-errors";
import {
  fetchStorageCheckRun,
  fetchStorageDetail,
} from "../../shared/api/api-client";
import { authStore } from "../../shared/api/auth-store";
import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";

export interface StorageViewIntent {
  readonly intentId: number;
  readonly principalId: string;
  readonly storageId: string;
  readonly active: StorageActiveIdentity;
}

export interface StorageDetailNotice {
  readonly title: string;
  readonly summary: string;
  readonly waiting: boolean;
}

export interface StorageDetailReadState {
  readonly detail: StorageDetailModel | null;
  readonly reading: boolean;
  readonly failed: boolean;
  readonly failureMessage: string | null;
  readonly notice: StorageDetailNotice | null;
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
}

interface RetainedCheckAttempt {
  readonly version: 1;
  readonly principalId: string;
  readonly storageId: string;
  readonly active: StorageActiveIdentity;
  readonly baselineCheckedAt: string | null;
  readonly phase: "running" | "unknown";
}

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
      (record.phase !== "running" && record.phase !== "unknown")
    ) {
      return null;
    }
    return {
      version: 1,
      principalId: record.principalId,
      storageId: record.storageId,
      active: record.active,
      baselineCheckedAt: record.baselineCheckedAt,
      phase: record.phase,
    };
  } catch {
    return null;
  }
}

function writeRetained(attempt: CheckAttempt): void {
  if (typeof window === "undefined") return;
  try {
    const key = retainedKey(attempt.key);
    if (attempt.phase === "passed" || attempt.phase === "failed") {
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
  if (currentAttempt(attempt)) writeRetained(attempt);
  notify();
}

function getAttempt(
  principalId: string,
  storageId: string,
  active: StorageActiveIdentity,
): CheckAttempt | null {
  const key = attemptKey(principalId, storageId, active);
  const existing = attempts.get(key);
  if (existing !== undefined) return existing;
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
  // A reload cannot still own the old network request. Its submitted outcome
  // remains unresolved and the next view reconciles it with a detail GET.
  const restored: CheckAttempt = {
    key,
    principalId,
    storageId,
    active,
    baselineCheckedAt: retained.baselineCheckedAt,
    generation: authStore.getGeneration(),
    phase: "unknown",
    failureKind: "unknown",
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
  waiting: false,
};

const RECONCILING_NOTICE: StorageDetailNotice = {
  title: "正在核对上次检查结果",
  summary: "核对期间可继续查看配置和引用。",
  waiting: true,
};

const RUNNING_NOTICE: StorageDetailNotice = {
  title: "正在读取存储",
  summary: "正在检查连接与根目录，配置和引用可先阅读。",
  waiting: true,
};

function failureNotice(kind: CheckFailureKind): StorageDetailNotice {
  switch (kind) {
    case "active":
      return {
        title: "存储配置已更新",
        summary: "请关闭详情，等清单更新后重新查看。",
        waiting: false,
      };
    case "missing":
      return {
        title: "存储已不在当前配置中",
        summary: "请关闭详情，待清单读回后选择现有存储。",
        waiting: false,
      };
    case "permission":
      return {
        title: "当前账号无法执行只读检查",
        summary: "已显示当前配置。请使用具有配置管理权限的账号重新查看。",
        waiting: false,
      };
    case "connection":
      return {
        title: "连接存储超时",
        summary: "已显示当前配置。请确认存储服务或挂载可用，再重新查看。",
        waiting: false,
      };
    case "root":
      return {
        title: "无法读取存储根目录",
        summary: "已显示当前配置。请核对根路径和读取权限，再重新查看。",
        waiting: false,
      };
    case "credentials":
      return {
        title: "存储凭据不可用",
        summary: "已显示当前配置。请修正凭据引用或部署凭据，再重新查看。",
        waiting: false,
      };
    case "unknown":
      return UNKNOWN_NOTICE;
    case "check":
      return {
        title: "存储读取检查未完成",
        summary: "已显示当前配置。请核对存储状态后重新查看。",
        waiting: false,
      };
  }
}

function attemptNotice(attempt: CheckAttempt): StorageDetailNotice | null {
  if (attempt.phase === "running") return RUNNING_NOTICE;
  if (attempt.phase === "unknown") return UNKNOWN_NOTICE;
  if (attempt.phase === "failed") {
    return failureNotice(attempt.failureKind ?? "check");
  }
  return null;
}

function resultFailureKind(result: StorageCheckResultModel): CheckFailureKind {
  switch (result.failureCategory) {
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

function apiFailureKind(code: string): CheckFailureKind {
  if (code === "configuration_version_conflict") return "active";
  if (code === "not_found" || code === "storage_not_found") return "missing";
  if (code === "forbidden" || code === "unauthorized") return "permission";
  if (
    code === "transport_unavailable" ||
    code === "malformed_response" ||
    code === "service_unavailable" ||
    code === "internal_error"
  ) {
    return "unknown";
  }
  return "check";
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
  reading: false,
  failed: false,
  failureMessage: null,
  notice: null,
};

/**
 * Own one fresh View intent and its exact-Active automatic read check.
 * Ordinary inventory reads never call this hook's POST path. Closing before
 * the detail arrives cancels that intent; an already submitted attempt lives
 * in the principal/Storage/Active map and can be reused by a later View.
 */
export function useStorageDetailCheck(
  intent: StorageViewIntent | null,
  onActiveChange: () => void,
): StorageDetailReadState & { readonly retry: () => void } {
  const [retryCount, setRetryCount] = useState(0);
  const requestKey =
    intent === null ? null : `${intent.intentId}:${retryCount}`;
  const [stateKey, setStateKey] = useState(requestKey);
  const [state, setState] = useState<StorageDetailReadState>(() => ({
    ...INITIAL_STATE,
    reading: intent !== null,
  }));
  if (stateKey !== requestKey) {
    setStateKey(requestKey);
    setState({ ...INITIAL_STATE, reading: intent !== null });
  }
  const intentRef = useRef(intent);
  const activeChangeRef = useRef(onActiveChange);
  useEffect(() => {
    intentRef.current = intent;
    activeChangeRef.current = onActiveChange;
  });

  useEffect(() => {
    if (intent === null) return undefined;
    let cancelled = false;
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
    const publishNotice = (notice: StorageDetailNotice | null) => {
      if (!isCurrent()) return;
      setState((previous) => ({ ...previous, notice }));
    };
    const unsubscribe = subscribe(() => {
      const current = getAttempt(principalId, intent.storageId, intent.active);
      if (current !== null) publishNotice(attemptNotice(current));
    });
    if (openedAttempt?.phase === "unknown") {
      queueMicrotask(() => publishNotice(RECONCILING_NOTICE));
    }

    const refreshAuthoritativeDetail = async (attempt: CheckAttempt) => {
      try {
        const refreshed = await fetchStorageDetail(
          principalId,
          intent.storageId,
        );
        if (
          isCurrent() &&
          refreshed.storage.id === intent.storageId &&
          sameActive(refreshed.activeConfiguration, attempt.active)
        ) {
          setState((previous) => ({
            ...previous,
            detail: refreshed,
            reading: false,
            failed: false,
            failureMessage: null,
          }));
        }
      } catch (error) {
        if (
          isCurrent() &&
          error instanceof ApiReadError &&
          error.category === "unauthorized"
        ) {
          authStore.clearRejectedAuthority();
        }
      }
    };

    const settle = (
      attempt: CheckAttempt,
      phase: CheckAttempt["phase"],
      failureKind: CheckFailureKind | null,
      refreshDetail: boolean,
    ) => {
      if (!currentAttempt(attempt) || attempts.get(attempt.key) !== attempt) {
        return;
      }
      const next: CheckAttempt = { ...attempt, phase, failureKind };
      putAttempt(next);
      if (refreshDetail) void refreshAuthoritativeDetail(next);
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
          const kind = apiFailureKind(result.code);
          if (currentAttempt(attempt) && result.code === "unauthorized") {
            authStore.clearRejectedAuthority();
          }
          if (currentAttempt(attempt) && kind === "active") {
            activeChangeRef.current();
          }
          settle(
            attempt,
            kind === "unknown" ? "unknown" : "failed",
            kind,
            false,
          );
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
        const kind = resultFailureKind(model);
        settle(
          attempt,
          !model.retrySafe || kind === "unknown" ? "unknown" : "failed",
          kind,
          model.retrySafe && kind !== "unknown",
        );
      })();
    };

    void (async () => {
      try {
        const detail = await fetchStorageDetail(principalId, intent.storageId);
        if (!isCurrent()) return;
        setState((previous) => ({
          ...previous,
          detail,
          reading: false,
          failed: false,
          failureMessage: null,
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
        const current = getAttempt(
          principalId,
          intent.storageId,
          intent.active,
        );
        if (reusedAttempt && current !== null) {
          if (current.phase === "unknown") {
            if (evidenceIsNewer(detail, current)) {
              const evidence = detail.latestCheck!;
              settle(
                current,
                evidence.status === "passed" ? "passed" : "failed",
                evidence.status === "passed"
                  ? null
                  : resultFailureKind({
                      ...evidence,
                      capabilityProbe: "not_run",
                    }),
                false,
              );
            } else {
              publishNotice(UNKNOWN_NOTICE);
            }
          } else {
            publishNotice(attemptNotice(current));
          }
          return;
        }
        if (current?.phase === "running") {
          publishNotice(RUNNING_NOTICE);
          return;
        }
        if (current?.phase === "unknown") {
          publishNotice(UNKNOWN_NOTICE);
          return;
        }
        runCheck(detail);
      } catch (error) {
        if (!isCurrent()) return;
        if (
          error instanceof ApiReadError &&
          error.category === "unauthorized"
        ) {
          authStore.clearRejectedAuthority();
          return;
        }
        const rejected =
          error instanceof ApiReadError && error.category === "rejected";
        if (rejected) activeChangeRef.current();
        setState({
          detail: null,
          reading: false,
          failed: true,
          failureMessage: rejected
            ? "该存储已不在当前 Active 配置中。请关闭详情，待清单读回后重新选择。"
            : openedAttempt?.phase === "unknown"
              ? "无法读取该存储的详情，上次检查结果仍未知。请确认 MediaFlow 服务可用后重新读取；系统不会重发检查。"
              : "无法读取该存储的详情；已有配置未被本次读取修改。请确认当前 Active 与 API 可用后重试，或返回存储清单。",
          notice: null,
        });
      }
    })();

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [intent, retryCount]);

  return {
    ...state,
    retry: () => setRetryCount((value) => value + 1),
  };
}

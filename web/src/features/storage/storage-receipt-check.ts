import { useCallback, useEffect, useRef } from "react";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { authStore } from "../../shared/api/auth-store";
import {
  fetchStorageAuthority,
  fetchStorageEdit,
  type AutomationMutationResult,
  type StorageSaveAuthority,
} from "../../shared/api/api-client";
import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import { storageEffectIdentity } from "../../entities/storage/storage-form";

const PREFIX = "mediaflow.storage.receipts:";
const EARLY_READ_MS = 1_000;
const CARD_WAIT_MS = 2_000;
const READ_TIMEOUT_MS = 10_000;
const UNKNOWN_CODES = new Set([
  "transport_unavailable",
  "malformed_response",
  "internal_error",
  "service_unavailable",
]);

export const STORAGE_RECEIPT_PENDING = "结果暂未确认，请刷新页面核对。";

function sameSaveAuthority(
  left: StorageSaveAuthority,
  right: StorageSaveAuthority,
): boolean {
  return (
    left.expectedRevisionId === right.expectedRevisionId &&
    left.expectedVersion === right.expectedVersion &&
    left.expectedDigest === right.expectedDigest
  );
}

type ReceiptTarget =
  | { kind: "remove" }
  | { kind: "toggle"; enabled: boolean }
  | { kind: "save"; fingerprint: string };

interface ReceiptIntent {
  storageId: string;
  copySourceId?: string;
  authority: StorageSaveAuthority;
  target: ReceiptTarget;
}

interface VerifiedReceipt {
  message: string;
  revisionId: string;
}

export function storageReceiptFingerprint(effect: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(effect)));
}

function sessionKey(principal: string): string {
  return PREFIX + principalIdStorageSegment(principal);
}

function readIntents(principal: string): ReceiptIntent[] {
  try {
    const entries: ReceiptIntent[] = JSON.parse(
      window.sessionStorage.getItem(sessionKey(principal)) ?? "[]",
    );
    return Array.isArray(entries)
      ? entries.filter(
          (entry) => entry?.storageId && entry.authority && entry.target,
        )
      : [];
  } catch {
    return [];
  }
}

function writeIntents(principal: string, entries: ReceiptIntent[]) {
  try {
    if (entries.length === 0)
      window.sessionStorage.removeItem(sessionKey(principal));
    else
      window.sessionStorage.setItem(
        sessionKey(principal),
        JSON.stringify(entries),
      );
  } catch {
    // The live receipt and its readback still work without reload persistence.
  }
}

registerPrincipalSessionDataCleaner(() => {
  for (const key of Object.keys(window.sessionStorage)) {
    if (key.startsWith(PREFIX)) window.sessionStorage.removeItem(key);
  }
});

async function checkReceipt(
  principal: string,
  intent: ReceiptIntent,
  signal: AbortSignal,
): Promise<VerifiedReceipt | null> {
  const read: typeof fetch = (input, init) =>
    fetch(input, { ...init, cache: "no-store", signal });
  const before = await fetchStorageAuthority(principal, read);
  if (
    !before.ok ||
    signal.aborted ||
    sameSaveAuthority(before.model, intent.authority)
  )
    return null;
  const target = await fetchStorageEdit(principal, intent.storageId, read);
  if (signal.aborted) return null;
  const after = await fetchStorageAuthority(principal, read);
  if (
    !after.ok ||
    signal.aborted ||
    !sameSaveAuthority(before.model, after.model)
  )
    return null;
  const revisionId = after.model.expectedRevisionId;
  if (intent.target.kind === "remove") {
    return !target.ok && target.code === "storage_not_found"
      ? {
          message: `已核对：当前配置中已无「${intent.storageId}」。`,
          revisionId,
        }
      : null;
  }
  if (
    !target.ok ||
    target.model.values.id !== intent.storageId ||
    !sameSaveAuthority(after.model, {
      expectedRevisionId: target.model.activeRevisionId,
      expectedVersion: target.model.activeRevisionSequence,
      expectedDigest: target.model.activeDigest,
    })
  )
    return null;

  const values = target.model.values;
  if (intent.target.kind === "toggle") {
    return values.enabled === intent.target.enabled
      ? {
          message: `已核对：「${values.name}」当前为${values.enabled ? "已启用" : "已停用"}。`,
          revisionId,
        }
      : null;
  }
  return storageReceiptFingerprint(storageEffectIdentity(target.model)) ===
    intent.target.fingerprint
    ? {
        message: `已核对：当前配置中「${values.name}」与本次保存一致。`,
        revisionId,
      }
    : null;
}

type ReceiptOutcome<T> =
  | { kind: "pending" }
  | { kind: "verified"; proof: VerifiedReceipt }
  | { kind: "receipt"; result: AutomationMutationResult<T> };

interface ActiveReceipt {
  intent: ReceiptIntent;
  check: () => Promise<void>;
}

function sameOperationTarget(left: ReceiptIntent, right: ReceiptIntent) {
  return (
    left.storageId === right.storageId ||
    (left.copySourceId !== undefined &&
      left.copySourceId === right.copySourceId)
  );
}

export function useStorageReceiptCheck(
  principal: string | null,
  onRestored: (messages: readonly string[]) => void,
) {
  const active = useRef(new Map<string, ActiveReceipt>());
  const mounted = useRef(false);
  const readControllers = useRef(new Set<AbortController>());

  useEffect(() => {
    mounted.current = true;
    const controllers = readControllers.current;
    const entries = active.current;
    return () => {
      mounted.current = false;
      entries.clear();
      for (const controller of controllers) controller.abort();
    };
  }, [principal]);

  const verify = useCallback(async (owner: string, intent: ReceiptIntent) => {
    const controller = new AbortController();
    readControllers.current.add(controller);
    const timer = window.setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    try {
      return await checkReceipt(owner, intent, controller.signal);
    } finally {
      window.clearTimeout(timer);
      readControllers.current.delete(controller);
    }
  }, []);

  useEffect(() => {
    if (principal === null) return;
    const generation = authStore.getGeneration();
    let cancelled = false;
    let restoring = false;
    const restore = async () => {
      if (restoring) return;
      const entries = readIntents(principal).filter(
        (entry) => !active.current.has(JSON.stringify(entry)),
      );
      if (entries.length === 0) return;
      restoring = true;
      try {
        const proofs = await Promise.all(
          entries.map((entry) => verify(principal, entry)),
        );
        if (cancelled || generation !== authStore.getGeneration()) return;
        const confirmed = new Set(
          entries.flatMap((entry, index) =>
            proofs[index] === null ? [] : [JSON.stringify(entry)],
          ),
        );
        if (confirmed.size > 0) {
          writeIntents(
            principal,
            readIntents(principal).filter(
              (entry) => !confirmed.has(JSON.stringify(entry)),
            ),
          );
        }
        const messages = proofs.flatMap((proof) =>
          proof === null ? [] : [proof.message],
        );
        if (messages.length > 0) onRestored(messages);
      } finally {
        restoring = false;
      }
    };
    void restore();
    const retry = () => {
      for (const entry of active.current.values()) void entry.check();
      void restore();
    };
    window.addEventListener("online", retry);
    return () => {
      cancelled = true;
      window.removeEventListener("online", retry);
    };
  }, [principal, onRestored, verify]);

  return useCallback(
    <T>(
      intent: ReceiptIntent,
      send: () => Promise<AutomationMutationResult<T>>,
      onOutcome: (outcome: ReceiptOutcome<T>, cardReleased: boolean) => void,
    ): void => {
      if (principal === null) return;
      const owner = principal;
      const generation = authStore.getGeneration();
      const entries = readIntents(owner);
      const key = JSON.stringify(intent);
      if (
        [...active.current.values()].some((entry) =>
          sameOperationTarget(entry.intent, intent),
        ) ||
        entries.some(
          (entry) =>
            sameOperationTarget(entry, intent) &&
            sameSaveAuthority(entry.authority, intent.authority),
        )
      ) {
        onOutcome({ kind: "pending" }, false);
        return;
      }
      writeIntents(owner, [...entries, intent]);

      const current = () =>
        mounted.current &&
        generation === authStore.getGeneration() &&
        active.current.has(key);
      let cardReleased = false;
      let checking = false;
      const finish = (outcome: ReceiptOutcome<T>) => {
        if (!current()) return;
        window.clearTimeout(earlyRead);
        window.clearTimeout(timer);
        active.current.delete(key);
        writeIntents(
          owner,
          readIntents(owner).filter((entry) => JSON.stringify(entry) !== key),
        );
        onOutcome(outcome, cardReleased);
      };
      const check = async () => {
        if (checking || !current()) return;
        checking = true;
        try {
          const proof = await verify(owner, intent);
          if (proof !== null) finish({ kind: "verified", proof });
        } finally {
          checking = false;
        }
      };
      active.current.set(key, { intent, check });
      // A committed write may still be waiting for its HTTP reply.
      const earlyRead = window.setTimeout(() => void check(), EARLY_READ_MS);
      const timer = window.setTimeout(() => {
        if (!current()) return;
        cardReleased = true;
        onOutcome({ kind: "pending" }, false);
        void check();
      }, CARD_WAIT_MS);
      void send().then(
        (result) => {
          window.clearTimeout(earlyRead);
          if (
            !result.ok &&
            (UNKNOWN_CODES.has(result.code) ||
              (result.status >= 500 && result.code === "request_rejected"))
          ) {
            void check();
            return;
          }
          finish({ kind: "receipt", result });
        },
        () => {
          window.clearTimeout(earlyRead);
          void check();
        },
      );
    },
    [principal, verify],
  );
}

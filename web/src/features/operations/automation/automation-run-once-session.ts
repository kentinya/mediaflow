/**
 * Principal-scoped request identity for one list Run-once submission.
 *
 * The identity is created before the POST so a lost reply can be read back by
 * this exact admission while the page still waits. It is not a pending result:
 * a reload reads only the current inventory, and a later explicit Run once
 * never waits for or replays an earlier one. No token, configuration digest,
 * definition fingerprint or reusable execution authority is stored here.
 */

import { newRequestId } from "../../../shared/api/request-id";
import { principalIdStorageSegment } from "../../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../../shared/auth/principal-session-data";

const LIST_INTENT_PREFIX = "mediaflow.operations.automation-run-once-intents:";
const MAX_DEFINITION_ID_LENGTH = 64;
const MAX_REQUEST_ID_LENGTH = 200;

export interface PendingRunOnceIntent {
  readonly definitionId: string;
  readonly requestId: string;
}

export type BeginRunOnceResult =
  | { readonly ok: true; readonly intent: PendingRunOnceIntent }
  | {
      readonly ok: false;
      readonly reason:
        | "identity-unavailable"
        | "request-id-unavailable"
        | "storage-unavailable";
    };

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function safeDefinitionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_DEFINITION_ID_LENGTH &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !hasControlCharacter(value)
  );
}

function safeRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}

function listKey(principalSegment: string, definitionId: string): string {
  return `${LIST_INTENT_PREFIX}${principalSegment}:${encodeURIComponent(definitionId)}`;
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function principalSegment(principalId: string): string | null {
  try {
    return principalIdStorageSegment(principalId);
  } catch {
    return null;
  }
}

/**
 * Create this submission's exact request identity.
 *
 * An earlier identity for the same definition is replaced: it belongs to a
 * request the operator can no longer observe, so it must neither block nor be
 * mistaken for this one.
 */
export function beginRunOnceSubmission(
  principalId: string | null,
  definitionId: string,
): BeginRunOnceResult {
  const session = storage();
  const segment = principalId === null ? null : principalSegment(principalId);
  if (session === null || segment === null || !safeDefinitionId(definitionId)) {
    return { ok: false, reason: "identity-unavailable" };
  }
  const requestId = newRequestId();
  if (requestId === null || !safeRequestId(requestId)) {
    return { ok: false, reason: "request-id-unavailable" };
  }
  try {
    session.setItem(
      listKey(segment, definitionId),
      JSON.stringify({
        version: 1,
        definitionId,
        requestId,
      }),
    );
  } catch {
    return { ok: false, reason: "storage-unavailable" };
  }
  return {
    ok: true,
    intent: { definitionId, requestId },
  };
}

/**
 * Remove one exact retained request after a proved admission/rejection.
 *
 * A different definition/request is never touched, so clearing one row's
 * outcome cannot release another row's unreconciled submission.
 */
export function clearRunOnceIntent(
  principalId: string | null,
  definitionId: string,
  requestId?: string,
): void {
  const session = storage();
  const segment = principalId === null ? null : principalSegment(principalId);
  if (session === null || segment === null || !safeDefinitionId(definitionId)) {
    return;
  }
  const key = listKey(segment, definitionId);
  try {
    const raw = session.getItem(key);
    if (raw === null) return;
    let stored: unknown;
    try {
      stored = JSON.parse(raw);
    } catch {
      return;
    }
    if (stored === null || typeof stored !== "object") return;
    const value = stored as Record<string, unknown>;
    if (
      value.version !== 1 ||
      value.definitionId !== definitionId ||
      !safeRequestId(value.requestId)
    ) {
      return;
    }
    if (requestId === undefined || value.requestId === requestId) {
      session.removeItem(key);
    }
  } catch {
    // A failed cleanup cannot make the outcome untrue; the next explicit
    // action creates its own identity regardless.
  }
}

registerPrincipalSessionDataCleaner(() => {
  if (typeof window === "undefined") return;
  const session = storage();
  if (session === null) return;
  const keys: string[] = [];
  for (let index = 0; index < session.length; index += 1) {
    const key = session.key(index);
    if (key?.startsWith(LIST_INTENT_PREFIX)) {
      keys.push(key);
    }
  }
  for (const key of keys) {
    try {
      session.removeItem(key);
    } catch {
      // One unavailable storage entry must not prevent the remaining keys from
      // being cleared on a principal change.
    }
  }
});

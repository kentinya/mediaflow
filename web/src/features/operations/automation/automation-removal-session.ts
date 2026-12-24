/**
 * Principal-scoped request identity for one submitted Automation removal.
 *
 * The identity is created before the DELETE so a lost reply can be reconciled
 * by this exact command while the page still waits. Nothing retained here is a
 * pending result: a reload reads only the current inventory, and a later
 * explicit removal never waits for or replays an earlier one. No token,
 * execution grant or reusable mutation authority is stored.
 */

import { newRequestId } from "../../../shared/api/request-id";
import { principalIdStorageSegment } from "../../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../../shared/auth/principal-session-data";

const INTENT_PREFIX = "mediaflow.operations.automation-removal-intents:";
const MAX_SOURCE_ID_LENGTH = 64;
const MAX_REVISION_ID_LENGTH = 200;
const MAX_DIGEST_LENGTH = 200;
const MAX_NAME_LENGTH = 160;

export interface RemovalAuthority {
  readonly revisionId: string;
  readonly version: number;
  readonly digest: string;
}

export interface PendingRemovalIntent {
  readonly sourceId: string;
  readonly sourceName: string | null;
  readonly authority: RemovalAuthority;
  readonly requestId: string;
}

export type BeginRemovalResult =
  | { readonly ok: true; readonly intent: PendingRemovalIntent }
  | {
      readonly ok: false;
      readonly reason:
        | "identity-unavailable"
        | "request-id-unavailable"
        | "invalid-authority"
        | "storage-unavailable";
    };

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function safeSourceId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_SOURCE_ID_LENGTH &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !hasControlCharacter(value)
  );
}

function safeAuthority(value: unknown): value is RemovalAuthority {
  if (value === null || typeof value !== "object") return false;
  const source = value as Record<string, unknown>;
  return (
    typeof source.revisionId === "string" &&
    source.revisionId.length > 0 &&
    source.revisionId.length <= MAX_REVISION_ID_LENGTH &&
    !hasControlCharacter(source.revisionId) &&
    typeof source.version === "number" &&
    Number.isInteger(source.version) &&
    source.version >= 0 &&
    typeof source.digest === "string" &&
    source.digest.length > 0 &&
    source.digest.length <= MAX_DIGEST_LENGTH &&
    !hasControlCharacter(source.digest)
  );
}

function intentKey(principalSegment: string, sourceId: string): string {
  return `${INTENT_PREFIX}${principalSegment}:${encodeURIComponent(sourceId)}`;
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
export function beginRemovalIntent(
  principalId: string | null,
  sourceId: string,
  sourceName: string | null,
  authority: RemovalAuthority,
): BeginRemovalResult {
  const session = storage();
  const segment = principalId === null ? null : principalSegment(principalId);
  if (session === null || segment === null || !safeSourceId(sourceId)) {
    return { ok: false, reason: "identity-unavailable" };
  }
  if (!safeAuthority(authority)) {
    return { ok: false, reason: "invalid-authority" };
  }
  if (
    sourceName !== null &&
    (typeof sourceName !== "string" ||
      sourceName.length > MAX_NAME_LENGTH ||
      hasControlCharacter(sourceName))
  ) {
    return { ok: false, reason: "identity-unavailable" };
  }
  const requestId = newRequestId();
  if (requestId === null) {
    return { ok: false, reason: "request-id-unavailable" };
  }
  try {
    session.setItem(
      intentKey(segment, sourceId),
      JSON.stringify({
        version: 1,
        sourceId,
        sourceName,
        authority,
        requestId,
      }),
    );
  } catch {
    return { ok: false, reason: "storage-unavailable" };
  }
  return { ok: true, intent: { sourceId, sourceName, authority, requestId } };
}

export function clearRemovalIntent(
  principalId: string | null,
  sourceId: string,
): void {
  const session = storage();
  const segment = principalId === null ? null : principalSegment(principalId);
  if (session === null || segment === null || !safeSourceId(sourceId)) return;
  try {
    session.removeItem(intentKey(segment, sourceId));
  } catch {
    // A proved removal remains true even if cleanup is temporarily blocked.
  }
}

registerPrincipalSessionDataCleaner(() => {
  if (typeof window === "undefined") return;
  const session = storage();
  if (session === null) return;
  const keys: string[] = [];
  for (let index = 0; index < session.length; index += 1) {
    const key = session.key(index);
    if (key?.startsWith(INTENT_PREFIX)) keys.push(key);
  }
  for (const key of keys) {
    try {
      session.removeItem(key);
    } catch {
      // Continue clearing the remaining principal-scoped entries.
    }
  }
});

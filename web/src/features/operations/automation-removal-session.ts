/**
 * Principal-scoped retention of one submitted Automation removal.
 *
 * A lost DELETE response may leave the definition removed. The browser
 * records the exact source, observed Active revision, display name and one
 * request identity before sending the command so a reload can only reconcile
 * that intent. No token, execution grant or reusable mutation authority is
 * stored.
 */

import { newRequestId } from "../../shared/api/request-id";
import { principalIdStorageSegment } from "../../shared/auth/principal-identity";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";

const INTENT_PREFIX = "mediaflow.operations.automation-removal-intents:";
const MAX_PENDING = 20;
const MAX_SOURCE_ID_LENGTH = 64;
const MAX_REVISION_ID_LENGTH = 200;
const MAX_DIGEST_LENGTH = 200;
const MAX_NAME_LENGTH = 160;
const MAX_REQUEST_ID_LENGTH = 200;

export interface RemovalAuthority {
  readonly revisionId: string;
  readonly version: number;
  readonly digest: string;
}

export interface PendingRemovalIntent {
  readonly sourceId: string;
  readonly sourceName: string | null;
  readonly authority: RemovalAuthority;
  /** The exact submitted DELETE request identity; `null` for legacy entries. */
  readonly requestId: string | null;
}

export interface RemovalSessionRead {
  readonly pending: readonly PendingRemovalIntent[];
}

export type BeginRemovalResult =
  | {
      readonly ok: true;
      readonly intent: PendingRemovalIntent & { readonly requestId: string };
    }
  | {
      readonly ok: false;
      readonly reason:
        | "identity-unavailable"
        | "request-id-unavailable"
        | "invalid-authority"
        | "storage-unavailable"
        | "already-pending"
        | "capacity";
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

function safeName(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" &&
      value.length <= MAX_NAME_LENGTH &&
      !hasControlCharacter(value))
  );
}

function safeRequestId(value: unknown): value is string | null {
  if (value === null || value === undefined) return true;
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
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

function keyPrefix(principalSegment: string): string {
  return `${INTENT_PREFIX}${principalSegment}:`;
}

function intentKey(principalSegment: string, sourceId: string): string {
  return `${keyPrefix(principalSegment)}${encodeURIComponent(sourceId)}`;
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

function readIntent(raw: string | null, expectedSourceId: string) {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const source = value as Record<string, unknown>;
  const sourceId = source.sourceId;
  if (
    source.version !== 1 ||
    !safeSourceId(sourceId) ||
    sourceId !== expectedSourceId ||
    !safeName(source.sourceName) ||
    !safeAuthority(source.authority) ||
    !safeRequestId(source.requestId)
  ) {
    return null;
  }
  return {
    sourceId,
    sourceName: source.sourceName,
    authority: {
      revisionId: source.authority.revisionId,
      version: source.authority.version,
      digest: source.authority.digest,
    },
    requestId: typeof source.requestId === "string" ? source.requestId : null,
  } satisfies PendingRemovalIntent;
}

function listPending(
  session: Storage,
  segment: string,
): PendingRemovalIntent[] {
  const prefix = keyPrefix(segment);
  const pending: PendingRemovalIntent[] = [];
  for (let index = 0; index < session.length; index += 1) {
    const key = session.key(index);
    if (key === null || !key.startsWith(prefix)) continue;
    let sourceId = key.slice(prefix.length);
    try {
      sourceId = decodeURIComponent(sourceId);
    } catch {
      continue;
    }
    const intent = readIntent(session.getItem(key), sourceId);
    if (intent !== null) pending.push(intent);
    if (pending.length >= MAX_PENDING) break;
  }
  return pending;
}

export function readRemovalSession(
  principalId: string | null,
): RemovalSessionRead {
  const session = storage();
  const segment = principalId === null ? null : principalSegment(principalId);
  if (session === null || segment === null) return { pending: [] };
  return { pending: listPending(session, segment) };
}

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
  if (!safeName(sourceName)) {
    return { ok: false, reason: "identity-unavailable" };
  }
  const requestId = newRequestId();
  if (requestId === null) {
    return { ok: false, reason: "request-id-unavailable" };
  }
  const existing = readRemovalSession(principalId);
  if (existing.pending.some((item) => item.sourceId === sourceId)) {
    return { ok: false, reason: "already-pending" };
  }
  if (existing.pending.length >= MAX_PENDING) {
    return { ok: false, reason: "capacity" };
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

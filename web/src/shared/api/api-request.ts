export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface ErrorEnvelope {
  readonly code?: string;
  readonly details?: unknown;
}

/**
 * Read the stable, secret-free `error.code` / `error.details` envelope once.
 * The response is cloned so the caller keeps its own body stream.
 */
export async function readErrorEnvelope(
  response: Response,
): Promise<ErrorEnvelope> {
  try {
    const body = (await response.clone().json()) as { error?: ErrorEnvelope };
    return body?.error ?? {};
  } catch {
    return {};
  }
}

// The browser uses same-origin session cookies; no credential belongs in these headers.
export function operationsHeaders(): Record<string, string> {
  return { Accept: "application/json" };
}

export function operationsMutationHeaders(): Record<string, string> {
  return {
    ...operationsHeaders(),
    "Content-Type": "application/json",
  };
}

const SAFE_IDENTIFIER = /^[A-Za-z0-9._:-]{1,256}$/;

export function isSafeIdentifier(value: string): boolean {
  return SAFE_IDENTIFIER.test(value);
}

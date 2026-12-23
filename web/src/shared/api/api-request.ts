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

export function operationsHeaders(
  token: string | null,
): Record<string, string> {
  void token;
  const headers: Record<string, string> = { Accept: "application/json" };
  return headers;
}

export function operationsMutationHeaders(
  token: string | null,
): Record<string, string> {
  return {
    ...operationsHeaders(token),
    "Content-Type": "application/json",
  };
}

const SAFE_IDENTIFIER = /^[A-Za-z0-9._:-]{1,256}$/;

export function isSafeIdentifier(value: string): boolean {
  return SAFE_IDENTIFIER.test(value);
}

import { operationsMutationHeaders, type FetchLike } from "./api-request";

/**
 * Bounded mutation outcome. Every mutation in this journey returns the exact
 * status and the backend `error.code` so the page can render a truthful
 * recovery action; nothing is retried automatically.
 */
export type OrganizeMutationResult<T> =
  | { readonly ok: true; readonly status: number; readonly model: T }
  | { readonly ok: false; readonly status: number; readonly code: string };

async function readErrorCode(response: Response): Promise<string> {
  try {
    const body = (await response.clone().json()) as {
      error?: { code?: unknown };
    };
    const code = body?.error?.code;
    return typeof code === "string" && code.length > 0
      ? code
      : "request_rejected";
  } catch {
    return "request_rejected";
  }
}

export async function submitOrganizeMutation<T>(
  _sessionIdentity: string | null,
  url: string,
  body: Record<string, unknown>,
  normalize: (payload: unknown) => T,
  fetchImpl: FetchLike,
): Promise<OrganizeMutationResult<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: operationsMutationHeaders(),
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, code: "transport_unavailable" };
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      code: await readErrorCode(response),
    };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
  try {
    return { ok: true, status: response.status, model: normalize(payload) };
  } catch {
    return { ok: false, status: response.status, code: "malformed_response" };
  }
}

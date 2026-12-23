import { OperationsApiError } from "./api-errors";

export type OperationsReadErrorCategory =
  | "unauthorized"
  | "forbidden"
  | "unavailable"
  | "rejected"
  | "malformed"
  | "not_found"
  /** A cursor-bound page whose boundary definition left the population. */
  | "stale_page";

export interface OperationsFailure {
  readonly kind: OperationsReadErrorCategory;
  readonly title: string;
  readonly nextAction: string;
  /**
   * The backend's own bounded error code when it names a recoverable read
   * condition this client must not flatten. `stale_page` is the only current
   * value: the page cursor's boundary definition left the submitted
   * population, so the submitted cursor is unusable but the same filters are
   * still readable.
   */
  readonly code?: "stale_page";
}

export type OperationsRead<T> =
  | { readonly ok: true; readonly model: T }
  | { readonly ok: false; readonly failure: OperationsFailure };

const OPERATIONS_FAILURES: Readonly<
  Record<OperationsReadErrorCategory, OperationsFailure>
> = {
  unauthorized: {
    kind: "unauthorized",
    title: "Not authorized",
    nextAction: "Enter a valid API principal token to continue.",
  },
  forbidden: {
    kind: "forbidden",
    title: "Forbidden",
    nextAction:
      "The connected API principal does not have permission to view Operations.",
  },
  unavailable: {
    kind: "unavailable",
    title: "Operations unavailable",
    nextAction: "Reload the current Active runtime and retry the same read.",
  },
  rejected: {
    kind: "rejected",
    title: "Request rejected",
    nextAction:
      "The submitted filter or page cursor is not valid for this collection. Reset the filters and reload.",
  },
  malformed: {
    kind: "malformed",
    title: "Response could not be understood",
    nextAction: "Reload and retry the same read.",
  },
  stale_page: {
    kind: "rejected",
    title: "This page is no longer readable",
    nextAction:
      "The rows this page started at changed; read the current list again with the same filters. No work, Draft or grant was created.",
    code: "stale_page",
  },
  not_found: {
    kind: "not_found",
    title: "Record not found",
    nextAction: "Return to the Operations list.",
  },
};

export function operationsFailure(
  kind: OperationsReadErrorCategory,
): OperationsFailure {
  return OPERATIONS_FAILURES[kind];
}

export async function parseOperationsReadResponse<T>(
  response: Response,
  normalize: (payload: unknown) => T,
): Promise<OperationsRead<T>> {
  if (response.status === 401) {
    throw new OperationsApiError("unauthorized");
  }
  if (response.status === 403) {
    throw new OperationsApiError("forbidden");
  }
  if (response.status === 404) {
    return { ok: false, failure: operationsFailure("not_found") };
  }
  if (response.status >= 500) {
    return { ok: false, failure: operationsFailure("unavailable") };
  }
  if (!response.ok) {
    return { ok: false, failure: operationsFailure("rejected") };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new OperationsApiError("malformed");
  }
  try {
    return { ok: true, model: normalize(payload) };
  } catch {
    throw new OperationsApiError("malformed");
  }
}

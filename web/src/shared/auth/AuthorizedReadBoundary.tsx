import type { ReactNode } from "react";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiReadError } from "../api/api-errors";
import { useAuthToken, useRejected } from "../api/auth-context";
import { authStore } from "../api/auth-store";
import { AuthStateBanner, UnavailableBanner } from "./AuthStateBanner";

/** The read-only query state a feature route feeds into the boundary. */
export interface AuthorizedReadQuery<T> {
  readonly data: T | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly isFetching: boolean;
  readonly refetch: () => Promise<unknown>;
}

/** Feature-content view handed to children once no auth/read boundary applies. */
export interface AuthorizedReadView<T> {
  readonly data: T | undefined;
  readonly isPending: boolean;
  readonly isFetching: boolean;
  readonly refresh: () => void;
}

export interface AuthorizedReadBoundaryProps<T> {
  readonly query: AuthorizedReadQuery<T>;
  /**
   * Feature-specific heading for a non-auth read failure. Defaults to the
   * generic "Service unavailable"; Dashboard overrides with its own label.
   */
  readonly unavailableTitle?: string;
  readonly renderUnavailable?: (
    retry: () => void,
    retrying: boolean,
  ) => ReactNode;
  readonly children: (view: AuthorizedReadView<T>) => ReactNode;
}

/**
 * Shared 401 authority recovery for one authenticated read query.
 *
 * A backend 401 clears only the rejected in-memory principal first, so the
 * failing read is disabled before any cache clearing, and then removes the
 * authenticated Query cache once the rejected principal is gone. No read is
 * replayed automatically; a fresh credential continues from the preserved
 * route. The route boundary and feature-owned sub-reads (such as the
 * remaining-scope preparation read in the operations landing) both call this
 * hook, so one rejected principal follows the same authority transition
 * everywhere instead of the feature copying the recovery itself.
 */
export function useAuthorizedReadAuthorityRecovery<T>(
  query: AuthorizedReadQuery<T>,
): void {
  const token = useAuthToken();
  const rejected = useRejected();
  const queryClient = useQueryClient();

  // A backend 401 rejects the in-memory principal. Clear only the rejected
  // authority here so the read query is disabled before any cache clearing:
  // otherwise clearing the cache while the observer is still enabled would
  // synchronously replay the rejected request.
  useEffect(() => {
    if (!query.isError) {
      return;
    }
    if (!(query.error instanceof ApiReadError)) {
      return;
    }
    if (query.error.category !== "unauthorized") {
      return;
    }
    if (authStore.getToken() !== null) {
      authStore.clearRejectedAuthority();
    }
  }, [query.isError, query.error]);

  // Once the rejected principal is gone (and the read query disabled), remove
  // the authenticated Query cache. The intended route is preserved so explicit
  // re-entry can continue there; no automatic replay occurs.
  useEffect(() => {
    if (token === null && rejected) {
      queryClient.clear();
    }
  }, [token, rejected, queryClient]);
}

/**
 * Explicit entry into the same rejected-authority transition for an
 * authenticated API mutation that answered 401.
 *
 * A mutation cannot feed the read-query recovery hook its error, so this hook
 * applies the identical two-phase lifecycle: clear the rejected in-memory
 * principal first (which disables every enabled authenticated read), then
 * clear the authenticated Query cache once no query can replay. The operator
 * decides after re-signing in whether an unconfirmed write is issued again.
 */
export function useRejectedAuthorityEntry(): () => void {
  const token = useAuthToken();
  const rejected = useRejected();
  const queryClient = useQueryClient();
  const pending = useRef(false);
  const [attempt, rerender] = useReducer((value: number) => value + 1, 0);

  useEffect(() => {
    if (!pending.current) return;
    if (authStore.getToken() !== null) {
      authStore.clearRejectedAuthority();
      return;
    }
    if (rejected) {
      queryClient.clear();
      pending.current = false;
    }
  }, [attempt, token, rejected, queryClient]);

  return useCallback(() => {
    pending.current = true;
    rerender();
  }, []);
}

/**
 * Feature-independent route/read lifecycle boundary for one authenticated,
 * read-only API query.
 *
 * It owns the whole connection/permission/cache-clearing contract once so a
 * later API-backed feature never duplicates it:
 *
 * - No token: renders the shared not-connected boundary.
 * - A backend 401: clears the rejected in-memory principal and the
 *   authenticated Query cache (no automatic replay) and presents the shared
 *   unauthorized boundary until a fresh credential is explicitly entered.
 * - A backend 403: keeps the authenticated identity and renders the shared
 *   forbidden boundary.
 * - Any other rejected/unavailable/malformed read result: renders an explicit
 *   bounded retry that repeats only the same read-only query.
 *
 * Feature content (loading/empty/success) is delegated to `children` only when
 * none of the auth/read boundaries apply.
 */
export function AuthorizedReadBoundary<T>({
  query,
  unavailableTitle = "Service unavailable",
  renderUnavailable,
  children,
}: AuthorizedReadBoundaryProps<T>) {
  const token = useAuthToken();
  const rejected = useRejected();

  const queryRef = useRef(query);
  useEffect(() => {
    queryRef.current = query;
  });
  const retryInFlightRef = useRef<Promise<unknown> | null>(null);
  const retryRead = useCallback(() => {
    if (retryInFlightRef.current !== null) return;
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(queryRef.current.refetch());
    } catch {
      return;
    }
    retryInFlightRef.current = pending;
    void pending
      .catch(() => undefined)
      .then(() => {
        if (retryInFlightRef.current === pending) {
          retryInFlightRef.current = null;
        }
      });
  }, []);
  // The authority/cache transition on a rejected 401 is the shared recovery;
  // this boundary only decides which bounded banner renders afterwards.
  useAuthorizedReadAuthorityRecovery(query);

  if (token === null) {
    if (rejected) {
      return (
        <AuthStateBanner
          variant="unauthorized"
          title="Not authorized"
          message="The Web session was rejected. Sign in again to continue."
        />
      );
    }
    return (
      <AuthStateBanner
        variant="not-connected"
        title="Not connected"
        message="Sign in with a MediaFlow account to view this area."
      />
    );
  }

  if (query.isError) {
    const category =
      query.error instanceof ApiReadError ? query.error.category : null;
    if (category === "forbidden") {
      // The principal is still authenticated; only its permission is missing.
      // No access is granted and no silent fallback occurs.
      return (
        <AuthStateBanner
          variant="forbidden"
          title="Forbidden"
          message="The signed-in account does not have permission to view this area."
        />
      );
    }
    if (category === "unauthorized") {
      // Momentary frame before the effect above clears the rejected authority.
      return (
        <AuthStateBanner
          variant="unauthorized"
          title="Not authorized"
          message="The Web session was rejected. Sign in again to continue."
        />
      );
    }
    if (renderUnavailable !== undefined && category !== "rejected") {
      // The retry callback only runs from rendered controls, never during render.
      // eslint-disable-next-line react-hooks/refs
      return renderUnavailable(() => retryRead(), query.isFetching);
    }
    const description =
      query.error instanceof ApiReadError
        ? query.error.message
        : "The requested data could not be loaded right now. This is a read-only query; retrying repeats only that same request.";
    return (
      <UnavailableBanner
        title={unavailableTitle}
        description={description}
        onRetry={retryRead}
        retrying={query.isFetching}
      />
    );
  }

  // The shared refresh callback only runs from rendered controls, never during render.
  // eslint-disable-next-line react-hooks/refs
  return children({
    data: query.data,
    isPending: query.isPending,
    isFetching: query.isFetching,
    refresh: retryRead,
  });
}

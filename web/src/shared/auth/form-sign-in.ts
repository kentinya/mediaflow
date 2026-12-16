import { useCallback, useContext, useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { QueryClientContext } from "@tanstack/react-query";
import { useRejected } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import type { DestinationPath } from "../../shared/navigation/destination-model";

export interface NotificationSignInDestination {
  readonly path: DestinationPath;
  readonly search?: string;
}

/**
 * Leave a command's 401 for the one formal sign-in flow.
 *
 * A form returns to its own current route. A list command names the plain
 * list it must re-enter, so the administrator re-selects the exact delivery
 * instead of resuming a command that already answered 401. The hook reads the
 * optional router context without requiring one, so bounded card reads remain
 * independently testable.
 */
export function useNotificationFormSignIn(
  destination?: NotificationSignInDestination,
) {
  const router = useRouter({ warn: false });
  const queryClient = useContext(QueryClientContext);
  const rejected = useRejected();
  const reject = useCallback(() => {
    authStore.clearRejectedAuthority();
    if (authStore.getToken() === null) queryClient?.clear();
  }, [queryClient]);
  useEffect(() => {
    if (
      rejected &&
      authStore.hasExplicitIntendedContinuation() &&
      router !== undefined &&
      router.state.location.pathname !== "/"
    ) {
      void router.navigate({ to: "/", replace: true, ignoreBlocker: true });
    }
  }, [rejected, router]);

  return useCallback(() => {
    const current = router?.state.location;
    authStore.setExplicitIntendedContinuation(
      destination?.path ??
        ((current?.pathname ?? window.location.pathname) as DestinationPath),
      destination?.search ?? current?.searchStr ?? window.location.search ?? "",
    );
    reject();
    // The rejecting command's card may unmount as soon as its auth generation
    // changes, so the formal sign-in jump cannot wait for an effect in that
    // component. The root entry still consumes the one recorded notice and
    // safe continuation.
    if (router !== undefined && router.state.location.pathname !== "/") {
      void router.navigate({ to: "/", replace: true, ignoreBlocker: true });
    }
  }, [destination?.path, destination?.search, reject, router]);
}

/**
 * Shared expired-session exit for card openings and explicit commands.
 * Records the one formal-login notice, keeps only the current list's safe
 * continuation and leaves through the root sign-in page.
 */
export function useExpiredSignIn(destination?: NotificationSignInDestination) {
  const leave = useNotificationFormSignIn(destination);
  return useCallback(
    (options?: {
      readonly title?: string;
      readonly message?: string;
      readonly nextAction?: string;
    }) => {
      authStore.setEntryNotice({
        kind: "warning",
        title: options?.title ?? "登录已过期",
        message: options?.message ?? "本次未执行。",
        nextAction: options?.nextAction ?? "请重新登录后从所属清单重新选择。",
      });
      leave();
    },
    [leave],
  );
}

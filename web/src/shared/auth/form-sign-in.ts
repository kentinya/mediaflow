import { useEffect } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useRejected } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import { useRejectedAuthorityEntry } from "../../shared/auth/AuthorizedReadBoundary";
import type { DestinationPath } from "../../shared/navigation/destination-model";

export interface NotificationSignInDestination {
  readonly path: DestinationPath;
  readonly search?: string;
}

/**
 * Leave a Notification command's 401 for the one formal sign-in flow.
 *
 * A form returns to its own current route. A list command names the plain
 * list it must re-enter, so the administrator re-selects the exact delivery
 * instead of resuming a command that already answered 401.
 */
export function useNotificationFormSignIn(
  destination?: NotificationSignInDestination,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const reject = useRejectedAuthorityEntry();
  const rejected = useRejected();

  // A rejected form command leaves for the formal sign-in entry. The intended
  // route is already recorded, so the same principal can deliberately return
  // and continue from the retained input.
  useEffect(() => {
    if (rejected) {
      void navigate({ to: "/", replace: true, ignoreBlocker: true });
    }
  }, [navigate, rejected]);

  return () => {
    authStore.setExplicitIntendedContinuation(
      destination?.path ?? (location.pathname as DestinationPath),
      destination?.search ?? location.searchStr ?? "",
    );
    reject();
  };
}

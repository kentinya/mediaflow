import { useEffect, useState } from "react";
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
  const [returningToSignIn, setReturningToSignIn] = useState(false);

  useEffect(() => {
    if (returningToSignIn && rejected) {
      void navigate({ to: "/", replace: true, ignoreBlocker: true });
    }
  }, [navigate, rejected, returningToSignIn]);

  return () => {
    authStore.setIntendedPath(
      destination?.path ?? (location.pathname as DestinationPath),
    );
    const search = destination?.search ?? location.searchStr ?? "";
    authStore.setIntendedSearch(search);
    setReturningToSignIn(true);
    reject();
  };
}

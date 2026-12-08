import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useRejected } from "../../shared/api/auth-context";
import { authStore } from "../../shared/api/auth-store";
import { useRejectedAuthorityEntry } from "../../shared/auth/AuthorizedReadBoundary";
import type { DestinationPath } from "../../shared/navigation/destination-model";

export function useNotificationFormSignIn() {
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
    authStore.setIntendedPath(location.pathname as DestinationPath);
    setReturningToSignIn(true);
    reject();
  };
}

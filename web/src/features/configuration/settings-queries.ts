import { queryOptions } from "@tanstack/react-query";
import { fetchAutomationSettings } from "../../shared/api/automation-settings-api";
import { fetchApiTokens } from "../../shared/api/api-tokens-api";
import {
  fetchConfigurationStatus,
  type ConfigurationStatus,
} from "../../shared/api/configuration-api";

export const configurationStatusKey = ["configuration-status"] as const;
export const engineSettingsKey = [
  "operations",
  "automation-engine-settings",
] as const;

export function configurationStatusOptions(token: string | null) {
  return queryOptions({
    queryKey: configurationStatusKey,
    queryFn: () => fetchConfigurationStatus(token),
    enabled: token !== null,
    retry: false,
    retryOnMount: false,
    staleTime: 5_000,
  });
}

export function engineSettingsOptions(token: string | null) {
  return queryOptions({
    queryKey: engineSettingsKey,
    queryFn: () => fetchAutomationSettings(token),
    enabled: token !== null,
    retry: false,
    retryOnMount: false,
    staleTime: 5_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Re-read the runtime's actual adoption reports while Settings is open.
    refetchInterval: 5_000,
  });
}

export function apiTokensOptions(enabled: boolean) {
  return queryOptions({
    queryKey: ["api-tokens"],
    queryFn: () => fetchApiTokens(),
    enabled,
  });
}

export function configurationActiveUnavailable(
  data: ConfigurationStatus | undefined,
) {
  return (
    Boolean(data?.unavailableReason) ||
    data?.health === "UNAVAILABLE" ||
    data?.recoveryRequired === true
  );
}

export function configurationRevisionId(
  record: Record<string, unknown> | null | undefined,
) {
  const value = record?.revisionId;
  const id =
    typeof value === "string" || typeof value === "number" ? String(value) : "";
  return id === "" || id === "-" ? null : id;
}

export function hasHealthyConfiguration(data: ConfigurationStatus | undefined) {
  return (
    configurationRevisionId(data?.active) !== null &&
    !configurationActiveUnavailable(data)
  );
}

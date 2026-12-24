import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import {
  PROVIDER_ROOT_LABEL,
  type StorageLocation,
} from "../../entities/storage/storage-management";
import type { CardOpeningViewPhase } from "../../shared/ui/CardOpening";

/**
 * Label one stored provider root for operator-facing text.
 *
 * OpenList resolves both an empty root and a stored `/` to the same service
 * root, so both are shown as the same provider root instead of repeating a `/`
 * that reads like a subdirectory. A genuinely empty root of any remote provider
 * is its provider root too; every other stored root keeps its own characters.
 * Local roots are execution-environment paths and are shown as stored.
 */
function storedRootLabel(type: string, rootPath: string): string {
  if (rootPath === "") return PROVIDER_ROOT_LABEL;
  if (type === "openlist" && rootPath === "/") return PROVIDER_ROOT_LABEL;
  return rootPath;
}

/**
 * Label one stored root without its connection details.
 *
 * Local roots are execution-environment paths and are never empty, so they are
 * shown as stored. A provider root shows the explicit provider-root label
 * instead of an empty cell or a misleading `/`.
 */
export function rootPathLabel(type: string, rootPath: string): string {
  if (type === "local") {
    return rootPath === "" ? "/" : rootPath;
  }
  return storedRootLabel(type, rootPath);
}

export function locationLabel(type: string, location: StorageLocation): string {
  if (location.kind === "local") {
    return location.rootPath === "" ? "/" : location.rootPath;
  }
  const parts: string[] = [];
  if (location.endpoint) parts.push(location.endpoint);
  if (location.host) {
    parts.push(
      location.share ? `${location.host}/${location.share}` : location.host,
    );
  }
  if (location.bucket) parts.push(location.bucket);
  const rootLabel = storedRootLabel(type, location.rootPath);
  if (parts.length === 0) {
    return rootLabel;
  }
  return `${parts.join(" · ")} / ${rootLabel}`;
}

export function StorageStateBadge({ enabled }: { readonly enabled: boolean }) {
  return enabled ? (
    <span className="mf-storage-state mf-storage-state-enabled">
      <span className="mf-storage-state-dot" aria-hidden="true" /> 已启用
    </span>
  ) : (
    <span className="mf-storage-state mf-storage-state-disabled">
      <span className="mf-storage-state-dot" aria-hidden="true" /> 已停用
    </span>
  );
}

export function StorageOperationProblem({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="mf-storage-operation-problem">
      <section
        className="mf-storage-save-layer mf-storage-operation-notice is-error"
        role="alert"
        aria-label={label}
      >
        {children}
      </section>
    </div>
  );
}

export function useStorageOpeningFocus(
  layerRef: RefObject<HTMLDivElement | null>,
  phase: CardOpeningViewPhase | "ready" | "reading",
) {
  useLayoutEffect(() => {
    const layer = layerRef.current;
    // On entry, or when a focused control is removed at handoff, land on
    // Close. A control that survives the handoff keeps the operator's focus.
    if (layer !== null && !layer.contains(document.activeElement)) {
      layer
        .querySelector<HTMLButtonElement>(".mf-modal-close")
        ?.focus({ preventScroll: true });
    }
  }, [layerRef, phase]);
}

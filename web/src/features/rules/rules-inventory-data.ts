/**
 * Paginated Rules inventories for the five workspace tabs.
 *
 * Each tab keeps its own read range, position and state for this visit. Reads
 * are on demand: entry, switching to an unread or behind tab, explicit retry,
 * post-command read-back and an observed newer Active. A cross-version batch
 * never mixes pages: the browsed range is rebuilt from the first batch and
 * replaced only after one version is complete.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import {
  fetchRecognitionConfiguration,
  fetchRecognitionConfigurations,
} from "../../shared/api/recognition-configuration-api";
import { fetchRulesInventory } from "../../shared/api/rules-workspace-api";
import { isFreshSidebarRead } from "../../shared/navigation/sidebar-entry-read";
import { ApiReadError } from "../../shared/api/api-errors";
import { authStore } from "../../shared/api/auth-store";
import type { RecognitionConfigurationRow } from "../../entities/rules/recognition-configuration";
import {
  type RuleInventoryItem,
  type RulesPolicyFamily,
  type RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import type { RulesConfirmedEvidence } from "./rules-card-session";
import {
  INVENTORY_HIGHLIGHT_MS,
  captureRowRemoval,
  focusAvailableEntry,
  locateInventoryRow,
  rowHighlightClass,
} from "../../shared/ui/inventory-row-feedback";
import { useInventoryReadback } from "../../shared/ui/inventory-readback";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import {
  beginUserScrollIntent,
  captureScrollAnchor,
  isDocumentScrollKeyboardEvent,
  isFocusNavigationKeyboardEvent,
  scheduleScrollAnchorRestore,
  userScrollHasMoved,
  userScrollIsActive,
  type ScrollAnchor,
  type UserScrollIntentState,
} from "../../shared/navigation/scroll-anchor";

export const RULES_PAGE_LIMIT = 100;

export type RulesSection = "recognition" | RulesPolicyFamily;

export interface RulesActive {
  readonly version: number;
  readonly sequence: number;
}

export interface RulesPlacement {
  readonly id: string;
  readonly action: "add" | "copy" | "edit";
  readonly sourceId: string | null;
  readonly active: RulesActive;
  readonly sourceVisible: boolean;
}

interface RulesReturnSnapshot {
  readonly section: RulesSection;
  readonly tabs: Readonly<Partial<Record<RulesSection, RulesTabView>>>;
  readonly observed: RulesActive | null;
  readonly scrollY: number;
  readonly anchor: ScrollAnchor | null;
}

const returnSnapshots = new Map<string, RulesReturnSnapshot>();
registerPrincipalSessionDataCleaner(() => returnSnapshots.clear());

const RULES_SECTIONS: readonly RulesSection[] = [
  "recognition",
  "metadataPolicies",
  "namingPolicies",
  "classificationPolicies",
  "organizePolicies",
];

function rulesReturnKey(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
): string | null {
  if (token === null || historyEntryKey === null) return null;
  return `${token}|${generation}|${historyEntryKey}`;
}

interface BaseTab {
  readonly active: RulesActive | null;
  readonly phase: "idle" | "loading" | "ready" | "error";
  readonly error: unknown;
  readonly retrying: boolean;
  readonly hasMore: boolean;
  readonly nextAfter: string | null;
  readonly loadedPages: number;
  readonly loadingMore: boolean;
  readonly tailError: boolean;
  readonly rebuilding: boolean;
  readonly rebuildError: boolean;
  readonly placement: RulesPlacement | null;
  readonly highlightedId: string | null;
}

export interface PolicyTabView extends BaseTab {
  readonly kind: "policy";
  readonly rows: readonly RuleInventoryItem[];
  readonly model: RulesWorkspaceModel | null;
}

export interface RecognitionTabView extends BaseTab {
  readonly kind: "recognition";
  readonly rows: readonly RecognitionConfigurationRow[];
  readonly canManage: boolean | null;
}

export type RulesTabView = PolicyTabView | RecognitionTabView;

export interface RulesReadbackResult {
  readonly section: RulesSection;
  readonly active: RulesActive;
  readonly rows: readonly (RuleInventoryItem | RecognitionConfigurationRow)[];
  readonly model: RulesWorkspaceModel | null;
  readonly canManage: boolean | null;
  readonly hasMore: boolean;
  readonly nextAfter: string | null;
  readonly loadedPages: number;
  readonly target: RulesReadbackTarget;
  readonly placement: RulesPlacement | null;
  readonly found: boolean;
  /** The read row still matches the values this command submitted. */
  readonly matched: boolean;
  readonly removalMotion: (() => void) | null;
  readonly removalRows: readonly string[];
}

export interface RulesReadbackTarget {
  readonly section: RulesSection;
  readonly id: string;
  readonly action:
    "create" | "edit" | "copy" | "enable" | "disable" | "remove" | "refresh";
  readonly sourceId?: string | null;
  readonly published?: RulesActive | null;
  readonly expected?: RulesConfirmedEvidence;
}

class RulesCatalogError extends ApiReadError {
  constructor(
    category: ConstructorParameters<typeof ApiReadError>[0],
    readonly status = 0,
    readonly code = "",
  ) {
    super(category);
  }
}

function readError(error: unknown): ApiReadError {
  if (error instanceof ApiReadError) return error;
  return new RulesCatalogError("unavailable");
}

function activeOf(value: {
  readonly version: number;
  readonly sequence: number;
}): RulesActive {
  return { version: value.version, sequence: value.sequence };
}

function sameActive(left: RulesActive, right: RulesActive): boolean {
  return left.version === right.version && left.sequence === right.sequence;
}

function olderActive(left: RulesActive, right: RulesActive): boolean {
  return (
    left.version < right.version ||
    (left.version === right.version && left.sequence < right.sequence)
  );
}

function dedupeRows<T extends { readonly id: string }>(
  rows: readonly T[],
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    result.push(row);
  }
  return result;
}

function sortRows<T extends { readonly id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
}

function rowMatchesEvidence(
  row: RuleInventoryItem | RecognitionConfigurationRow,
  expected: RulesConfirmedEvidence | undefined,
): boolean {
  if (expected === undefined) return true;
  if (expected.name !== undefined) {
    const name = (row.name ?? "").trimEnd();
    if (name !== expected.name.trimEnd()) return false;
  }
  if (expected.enabled !== undefined && row.enabled !== expected.enabled) {
    return false;
  }
  return true;
}

export function orderRulesRows<T extends { readonly id: string }>(
  rows: readonly T[],
  placement: RulesPlacement | null,
): T[] {
  const base = sortRows(rows);
  if (placement === null) return base;
  const target = base.find((row) => row.id === placement.id);
  if (target === undefined) return base;
  const rest = base.filter((row) => row !== target);
  if (placement.action === "add") return [target, ...rest];
  if (placement.action === "copy" && placement.sourceVisible) {
    const sourceIndex = rest.findIndex((row) => row.id === placement.sourceId);
    if (sourceIndex >= 0) {
      return [
        ...rest.slice(0, sourceIndex + 1),
        target,
        ...rest.slice(sourceIndex + 1),
      ];
    }
  }
  return base;
}

function rowElementFor(section: RulesSection, id: string): HTMLElement | null {
  const entries = document.querySelectorAll<HTMLElement>(
    "[data-rules-list-entry]",
  );
  for (const entry of entries) {
    const value = entry.dataset.rulesListEntry;
    if (value === undefined) continue;
    if (section === "recognition" && value === `view:${id}`) {
      const row = entry.closest<HTMLElement>("li, tr");
      if (row !== null) return row;
    }
    if (section !== "recognition" && value === `edit:${id}`) {
      const row = entry.closest<HTMLElement>("li, tr");
      if (row !== null) return row;
    }
  }
  return null;
}

function rowIdFor(row: Element): string | null {
  const edit = row.querySelector<HTMLElement>("[data-edit-entry]");
  if (edit?.dataset.editEntry !== undefined) return edit.dataset.editEntry;
  const entries = row.querySelectorAll<HTMLElement>("[data-rules-list-entry]");
  for (const entry of entries) {
    const value = entry.dataset.rulesListEntry ?? "";
    for (const prefix of ["view:", "edit:", "copy:", "toggle:", "remove:"]) {
      if (value.startsWith(prefix)) return value.slice(prefix.length);
    }
  }
  return null;
}

function captureRemovalInfo(
  section: RulesSection,
  id: string,
): { motion: (() => void) | null; neighbors: string[] } {
  const row = rowElementFor(section, id);
  if (row === null) return { motion: null, neighbors: [] };
  const parent = row.parentElement;
  const rows = parent === null ? [] : Array.from(parent.children);
  const index = rows.indexOf(row);
  const neighbors =
    index < 0
      ? []
      : [rows[index + 1], rows[index - 1]]
          .filter((node): node is Element => node !== undefined)
          .map((node) => rowIdFor(node))
          .filter((value): value is string => value !== null);
  return { motion: captureRowRemoval(row), neighbors };
}

export function rulesRowEntrySelector(
  section: RulesSection,
  id: string,
): string {
  return section === "recognition" ? `view:${id}` : `edit:${id}`;
}

async function readRecognitionFirst(ownerToken: string | null) {
  const response = await fetchRecognitionConfigurations(ownerToken, {
    limit: RULES_PAGE_LIMIT,
  });
  if (!response.ok) {
    throw new RulesCatalogError(
      response.status === 401
        ? "unauthorized"
        : response.status === 403
          ? "forbidden"
          : "unavailable",
      response.status,
      response.code,
    );
  }
  const model = response.model;
  return {
    active: activeOf(model.active),
    rows: dedupeRows(model.items),
    canManage: model.canManage === true,
    hasMore: model.hasMore === true,
    nextAfter: model.nextAfter ?? null,
  };
}

export function rulesSidebarReadOptions(token: string | null, id: string) {
  return queryOptions({
    queryKey: ["rules.recognition-sidebar", token, id] as const,
    queryFn: () => readRecognitionFirst(token),
    retry: false,
  });
}

export function useRulesCatalog(
  token: string | null,
  section: RulesSection,
  generation: number,
  historyEntryKey: string | null = null,
  preparedId: string | null = null,
): {
  readonly tabs: Readonly<Record<RulesSection, RulesTabView>>;
  readonly prepareSection: (section: RulesSection) => void;
  readonly retryMain: (section: RulesSection) => void;
  readonly continueSection: (section: RulesSection) => void;
  readonly retryTail: (section: RulesSection) => void;
  readonly retryRebuild: (section: RulesSection) => void;
  readonly beginReadback: (target: RulesReadbackTarget) => void;
  readonly exitCompleteReadback: () => void;
  readonly retryReadback: () => void;
  readonly resetReadback: () => void;
  readonly readback: {
    readonly phase: "idle" | "reading" | "done" | "failed";
    readonly exitComplete: boolean;
    readonly showWaiting: boolean;
    readonly blockInteractions: boolean;
  };
  readonly highlightClass: (
    section: RulesSection,
    id: string,
  ) => string | undefined;
  readonly rowHighlighted: (section: RulesSection, id: string) => string | null;
} {
  const queryClient = useQueryClient();
  const emptyTab = <T extends RulesSection>(kind: T): RulesTabView =>
    kind === "recognition"
      ? {
          kind: "recognition",
          active: null,
          phase: "idle",
          error: null,
          retrying: false,
          hasMore: false,
          nextAfter: null,
          loadedPages: 0,
          loadingMore: false,
          tailError: false,
          rebuilding: false,
          rebuildError: false,
          placement: null,
          highlightedId: null,
          rows: [],
          canManage: null,
        }
      : {
          kind: "policy",
          active: null,
          phase: "idle",
          error: null,
          retrying: false,
          hasMore: false,
          nextAfter: null,
          loadedPages: 0,
          loadingMore: false,
          tailError: false,
          rebuilding: false,
          rebuildError: false,
          placement: null,
          highlightedId: null,
          rows: [],
          model: null,
        };
  const restoredPendingRef = useRef<{
    readonly pending: Set<RulesSection>;
    readonly scrollY: number;
    readonly anchor: ScrollAnchor | null;
  } | null>(null);
  const [tabs, setTabs] = useState<Record<RulesSection, RulesTabView>>(() => {
    const empty = {
      recognition: emptyTab("recognition") as RecognitionTabView,
      metadataPolicies: emptyTab("metadataPolicies") as PolicyTabView,
      namingPolicies: emptyTab("namingPolicies") as PolicyTabView,
      classificationPolicies: emptyTab(
        "classificationPolicies",
      ) as PolicyTabView,
      organizePolicies: emptyTab("organizePolicies") as PolicyTabView,
    };
    const key = rulesReturnKey(token, generation, historyEntryKey);
    const saved = key === null ? undefined : returnSnapshots.get(key);
    if (saved === undefined || saved.section !== section) {
      if (section === "recognition" && preparedId !== null) {
        const prepared = queryClient.getQueryState(
          rulesSidebarReadOptions(token, preparedId).queryKey,
        );
        if (isFreshSidebarRead(prepared) && prepared?.status === "success") {
          empty.recognition = {
            ...empty.recognition,
            ...prepared.data,
            phase: "ready",
            loadedPages: 1,
          };
        } else if (
          isFreshSidebarRead(prepared) &&
          prepared?.status === "error"
        ) {
          empty.recognition = {
            ...empty.recognition,
            phase: "error",
            error: readError(prepared.error),
          };
        }
      }
      return empty;
    }
    const hydrated: Record<RulesSection, RulesTabView> = { ...empty };
    const pending = new Set<RulesSection>();
    for (const family of RULES_SECTIONS) {
      const tab = saved.tabs[family];
      if (tab === undefined || tab.phase !== "ready") continue;
      hydrated[family] = {
        ...tab,
        error: null,
        retrying: false,
        loadingMore: false,
        tailError: false,
        rebuilding: false,
        rebuildError: false,
        highlightedId: null,
      } as RulesTabView;
      pending.add(family);
    }
    if (pending.size > 0) {
      restoredPendingRef.current = {
        pending,
        scrollY: saved.scrollY,
        anchor: saved.anchor,
      };
    }
    return hydrated;
  });
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  });
  const initialObserved =
    restoredPendingRef.current === null
      ? tabs.recognition.active
      : ((): RulesActive | null => {
          const key = rulesReturnKey(token, generation, historyEntryKey);
          const saved = key === null ? undefined : returnSnapshots.get(key);
          return saved?.observed ?? null;
        })();
  const [observed, setObserved] = useState<RulesActive | null>(initialObserved);
  const observedRef = useRef<RulesActive | null>(initialObserved);
  const mountedRef = useRef(true);
  const tokenRef = useRef(token);
  const generationRef = useRef(generation);
  const sectionRef = useRef(section);
  const historyEntryKeyRef = useRef(historyEntryKey);
  const scrollYRef = useRef(typeof window === "undefined" ? 0 : window.scrollY);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const scrollRestoreCancelRef = useRef<(() => void) | null>(null);
  const returnAnchorRef = useRef<{
    readonly anchor: ScrollAnchor;
    readonly section: RulesSection;
    readonly pathname: string;
  } | null>(
    restoredPendingRef.current === null
      ? null
      : {
          anchor: restoredPendingRef.current.anchor ?? {
            id: "",
            top: 0,
            scrollY: restoredPendingRef.current.scrollY,
          },
          section,
          pathname:
            typeof window === "undefined" ? "" : window.location.pathname,
        },
  );
  const pendingAnchorApplyRef = useRef(restoredPendingRef.current !== null);
  const awaitingRebuildRef = useRef(restoredPendingRef.current !== null);
  const userScrollIntentRef = useRef<UserScrollIntentState | null>(null);
  const restoringAnchorRef = useRef(false);
  const restoreTimerRef = useRef<number | null>(null);
  const [anchorTick, setAnchorTick] = useState(0);
  const refreshingSectionsRef = useRef(new Set<RulesSection>());
  const runRef = useRef<Record<RulesSection, number>>({
    recognition: 0,
    metadataPolicies: 0,
    namingPolicies: 0,
    classificationPolicies: 0,
    organizePolicies: 0,
  });
  const pendingTargetRef = useRef<RulesReadbackTarget | null>(null);
  const pendingCaptureRef = useRef<{
    readonly motion: (() => void) | null;
    readonly neighbors: readonly string[];
  }>({ motion: null, neighbors: [] });
  const readbackOwnerRef = useRef(0);
  const appliedResultRef = useRef<RulesReadbackResult | null>(null);
  const pendingReadbackFocusRef = useRef<{
    readonly owner: number;
    readonly token: string | null;
    readonly generation: number;
    readonly section: RulesSection;
    readonly result: RulesReadbackResult;
  } | null>(null);
  const readbackFocusFrameRef = useRef<number | null>(null);

  const cancelReadbackFocus = useCallback(() => {
    pendingReadbackFocusRef.current = null;
    if (readbackFocusFrameRef.current !== null) {
      window.cancelAnimationFrame(readbackFocusFrameRef.current);
      readbackFocusFrameRef.current = null;
    }
  }, []);

  const focusPendingReadbackResult = useCallback(
    function focusPendingReadbackResult() {
      readbackFocusFrameRef.current = null;
      const pending = pendingReadbackFocusRef.current;
      if (pending === null) return;
      if (
        !mountedRef.current ||
        tokenRef.current !== pending.token ||
        generationRef.current !== pending.generation ||
        sectionRef.current !== pending.section ||
        readbackOwnerRef.current !== pending.owner ||
        (typeof window !== "undefined" &&
          (window.location.pathname !== "/rules" ||
            document.querySelector("[role='dialog'], [role='alertdialog']") !==
              null))
      ) {
        pendingReadbackFocusRef.current = null;
        return;
      }
      const { result } = pending;
      const target = result.target;
      const sectionTarget = result.section;
      if (target.action === "remove") {
        if (rowElementFor(sectionTarget, target.id) !== null) {
          readbackFocusFrameRef.current = window.requestAnimationFrame(
            focusPendingReadbackResult,
          );
          return;
        }
        result.removalMotion?.();
        const nextEntries = result.removalRows.flatMap((id) => {
          const row = rowElementFor(sectionTarget, id);
          if (row === null) return [];
          const entry = row.querySelector<HTMLElement>(
            sectionTarget === "recognition"
              ? "[data-rules-list-entry^='view:']"
              : "[data-rules-list-entry^='edit:']",
          );
          return entry === null ? [] : [entry];
        });
        const focused = focusAvailableEntry(nextEntries);
        if (focused === null) {
          const add =
            document.querySelector<HTMLElement>(
              sectionTarget === "recognition"
                ? ".mf-rules-add"
                : "[data-rules-list-entry='add'], [data-rules-list-entry='add:empty']",
            ) ?? document.getElementById("rules-family-title");
          add?.focus({ preventScroll: true });
        }
        pendingReadbackFocusRef.current = null;
        return;
      }
      if (!result.found) {
        (
          document.querySelector<HTMLElement>(".mf-rules-add") ??
          document.getElementById("rules-family-title")
        )?.focus({ preventScroll: true });
        pendingReadbackFocusRef.current = null;
        return;
      }
      const row = rowElementFor(sectionTarget, target.id);
      if (row === null) {
        readbackFocusFrameRef.current = window.requestAnimationFrame(
          focusPendingReadbackResult,
        );
        return;
      }
      const entry =
        row.querySelector<HTMLElement>(
          sectionTarget === "recognition"
            ? "[data-rules-list-entry^='view:']"
            : "[data-rules-list-entry^='edit:']",
        ) ??
        row.querySelector<HTMLElement>(
          "button:not(:disabled), [data-rules-list-entry]",
        );
      locateInventoryRow(row, entry);
      pendingReadbackFocusRef.current = null;
    },
    [],
  );

  const updateTab = useCallback(
    <T extends RulesTabView>(
      target: RulesSection,
      update: (previous: T) => T,
    ) => {
      setTabs((previous) => {
        const current = previous[target] as T;
        const next = update(current);
        if (next === current) return previous;
        const resolved = { ...previous, [target]: next };
        tabsRef.current = resolved;
        return resolved;
      });
    },
    [],
  );

  const rememberActive = useCallback((active: RulesActive) => {
    const current = observedRef.current;
    if (current === null || olderActive(current, active)) {
      observedRef.current = active;
      setObserved(active);
    }
  }, []);

  const owns = useCallback(
    (ownerToken: string | null, ownerGeneration: number) =>
      mountedRef.current &&
      tokenRef.current === ownerToken &&
      generationRef.current === ownerGeneration &&
      authStore.getToken() === ownerToken &&
      authStore.getGeneration() === ownerGeneration,
    [],
  );

  useEffect(() => {
    if (historyEntryKey === null) return;
    sectionRef.current = section;
    historyEntryKeyRef.current = historyEntryKey;
  });

  useLayoutEffect(() => {
    if (sectionRef.current === section) return;
    sectionRef.current = section;
    cancelReadbackFocus();
  }, [cancelReadbackFocus, section]);

  const captureAnchor = useCallback(() => {
    if (
      typeof document === "undefined" ||
      window.location.pathname !== "/rules"
    ) {
      return null;
    }
    scrollYRef.current = window.scrollY;
    const anchor = captureScrollAnchor(
      "[data-rule-row]",
      (element) => element.dataset.ruleRow ?? null,
    );
    if (anchor !== null) {
      scrollAnchorRef.current = anchor;
    }
    return anchor;
  }, []);

  const applyReturnAnchor = useCallback(() => {
    const saved = returnAnchorRef.current;
    if (saved === null || saved.section !== section) return;
    const target = saved.anchor;
    if (
      typeof window === "undefined" ||
      typeof window.scrollTo !== "function" ||
      (target.id === "" && target.scrollY <= 0)
    ) {
      return;
    }
    scrollRestoreCancelRef.current?.();
    restoringAnchorRef.current = true;
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
    }
    restoreTimerRef.current = window.setTimeout(() => {
      restoringAnchorRef.current = false;
      restoreTimerRef.current = null;
    }, 220);
    scrollRestoreCancelRef.current = scheduleScrollAnchorRestore(
      target,
      (id) => rowElementFor(section, id),
      { isUserScrollActive: () => userScrollIsActive(userScrollIntentRef) },
    );
  }, [section]);

  useEffect(() => {
    captureAnchor();
  });

  useEffect(() => {
    return () => {
      scrollRestoreCancelRef.current?.();
      scrollRestoreCancelRef.current = null;
      if (restoreTimerRef.current !== null) {
        window.clearTimeout(restoreTimerRef.current);
        restoreTimerRef.current = null;
      }
      restoringAnchorRef.current = false;
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const runs = runRef.current;
    const readbackOwner = readbackOwnerRef;
    const refreshing = refreshingSectionsRef.current;
    const persist = () => {
      const key = rulesReturnKey(
        tokenRef.current,
        generationRef.current,
        historyEntryKeyRef.current,
      );
      if (key === null) return;
      const savedTabs: Partial<Record<RulesSection, RulesTabView>> = {};
      for (const family of RULES_SECTIONS) {
        const tab = tabsRef.current[family];
        if (tab.phase !== "ready") continue;
        savedTabs[family] = {
          ...tab,
          retrying: false,
          loadingMore: false,
          tailError: false,
          rebuilding: false,
          rebuildError: false,
          highlightedId: null,
        } as RulesTabView;
      }
      if (Object.keys(savedTabs).length === 0) return;
      returnSnapshots.set(key, {
        section: sectionRef.current,
        tabs: savedTabs,
        observed: observedRef.current,
        scrollY: scrollYRef.current,
        anchor: scrollAnchorRef.current,
      });
    };
    const onScroll = () => {
      const anchor = captureAnchor();
      if (
        anchor !== null &&
        userScrollHasMoved(userScrollIntentRef, window.scrollY)
      ) {
        scrollRestoreCancelRef.current?.();
        scrollRestoreCancelRef.current = null;
        const saved = returnAnchorRef.current;
        if (saved !== null) returnAnchorRef.current = { ...saved, anchor };
      }
    };
    const updateUserScrollAnchor = () => {
      const anchor = captureAnchor();
      const saved = returnAnchorRef.current;
      if (anchor !== null && saved !== null) {
        returnAnchorRef.current = { ...saved, anchor };
      }
    };
    const markUserScrollGesture = () => {
      beginUserScrollIntent(userScrollIntentRef);
      updateUserScrollAnchor();
    };
    const markKeyScrollIntent = () => {
      beginUserScrollIntent(userScrollIntentRef);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isDocumentScrollKeyboardEvent(event) ||
        isFocusNavigationKeyboardEvent(event)
      ) {
        markKeyScrollIntent();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", markUserScrollGesture, { passive: true });
    window.addEventListener("touchmove", markUserScrollGesture, {
      passive: true,
    });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", markUserScrollGesture);
      window.removeEventListener("touchmove", markUserScrollGesture);
      window.removeEventListener("keydown", onKeyDown);
      persist();
      mountedRef.current = false;
      for (const key of Object.keys(runs) as RulesSection[]) {
        runs[key] += 1;
      }
      readbackOwner.current += 1;
      cancelReadbackFocus();
      refreshing.clear();
    };
  }, [cancelReadbackFocus, captureAnchor]);

  useLayoutEffect(() => {
    if (!pendingAnchorApplyRef.current) return undefined;
    if (token === null) return undefined;
    if (tabsRef.current[section].phase !== "ready") return undefined;
    pendingAnchorApplyRef.current = false;
    applyReturnAnchor();
    if (!awaitingRebuildRef.current) returnAnchorRef.current = null;
    return undefined;
  }, [anchorTick, applyReturnAnchor, section, tabs, token]);

  useEffect(() => {
    if (tokenRef.current === token && generationRef.current === generation) {
      return;
    }
    tokenRef.current = token;
    generationRef.current = generation;
    observedRef.current = null;
    setObserved(null);
    pendingTargetRef.current = null;
    readbackOwnerRef.current += 1;
    cancelReadbackFocus();
    for (const key of Object.keys(runRef.current) as RulesSection[]) {
      runRef.current[key] += 1;
    }
    restoredPendingRef.current = null;
    returnAnchorRef.current = null;
    pendingAnchorApplyRef.current = false;
    awaitingRebuildRef.current = false;
    userScrollIntentRef.current = null;
    restoringAnchorRef.current = false;
    if (restoreTimerRef.current !== null) {
      window.clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = null;
    }
    refreshingSectionsRef.current.clear();
    tabsRef.current = {
      recognition: emptyTab("recognition") as RecognitionTabView,
      metadataPolicies: emptyTab("metadataPolicies") as PolicyTabView,
      namingPolicies: emptyTab("namingPolicies") as PolicyTabView,
      classificationPolicies: emptyTab(
        "classificationPolicies",
      ) as PolicyTabView,
      organizePolicies: emptyTab("organizePolicies") as PolicyTabView,
    };
    setTabs(tabsRef.current);
  }, [cancelReadbackFocus, token, generation]);

  const readPolicyFirst = useCallback(
    async (
      ownerToken: string | null,
      family: RulesPolicyFamily,
    ): Promise<{
      readonly active: RulesActive | null;
      readonly rows: RuleInventoryItem[];
      readonly model: RulesWorkspaceModel;
      readonly hasMore: boolean;
      readonly nextAfter: string | null;
    }> => {
      const model = await fetchRulesInventory(ownerToken, {
        family,
        limit: RULES_PAGE_LIMIT,
      });
      return {
        active: model.active === null ? null : activeOf(model.active),
        rows: model.available ? dedupeRows(model.sections[family]) : [],
        model,
        hasMore: model.hasMore === true,
        nextAfter: model.nextAfter ?? null,
      };
    },
    [],
  );

  const readPolicyAfter = useCallback(
    async (
      ownerToken: string | null,
      family: RulesPolicyFamily,
      after: string,
    ) => {
      const model = await fetchRulesInventory(ownerToken, {
        family,
        limit: RULES_PAGE_LIMIT,
        after,
      });
      if (!model.available || model.active === null) {
        throw new RulesCatalogError("unavailable");
      }
      return {
        active: activeOf(model.active),
        rows: dedupeRows(model.sections[family]),
        model,
        hasMore: model.hasMore === true,
        nextAfter: model.nextAfter ?? null,
      };
    },
    [],
  );

  const readRecognitionAfter = useCallback(
    async (ownerToken: string | null, after: string) => {
      const response = await fetchRecognitionConfigurations(ownerToken, {
        limit: RULES_PAGE_LIMIT,
        after,
      });
      if (!response.ok) {
        throw new RulesCatalogError(
          response.status === 401
            ? "unauthorized"
            : response.status === 403
              ? "forbidden"
              : "unavailable",
          response.status,
          response.code,
        );
      }
      const model = response.model;
      return {
        active: activeOf(model.active),
        rows: dedupeRows(model.items),
        canManage: model.canManage === true,
        hasMore: model.hasMore === true,
        nextAfter: model.nextAfter ?? null,
      };
    },
    [],
  );

  const readExactRow = useCallback(
    async (
      ownerToken: string | null,
      targetSection: RulesSection,
      id: string,
    ): Promise<{
      readonly active: RulesActive;
      readonly row: RuleInventoryItem | RecognitionConfigurationRow | null;
    } | null> => {
      if (targetSection === "recognition") {
        const response = await fetchRecognitionConfiguration(ownerToken, id);
        if (!response.ok) {
          if (response.status === 404) return null;
          throw new RulesCatalogError(
            response.status === 401
              ? "unauthorized"
              : response.status === 403
                ? "forbidden"
                : "unavailable",
            response.status,
            response.code,
          );
        }
        const { active, object } = response.model;
        return {
          active: activeOf(active),
          row: {
            id: object.id,
            name: object.name,
            enabled: object.enabled,
          },
        };
      }
      const model = await fetchRulesInventory(ownerToken, {
        family: targetSection,
        id,
      });
      if (!model.available || model.active === null) {
        throw new RulesCatalogError("unavailable");
      }
      return {
        active: activeOf(model.active),
        row: model.sections[targetSection][0] ?? null,
      };
    },
    [],
  );

  const loadInitial = useCallback(
    async (
      targetSection: RulesSection,
      ownerToken: string | null,
      ownerGeneration: number,
      retry = false,
    ) => {
      const run = ++runRef.current[targetSection];
      const owner = readbackOwnerRef.current;
      const isCurrent = () =>
        runRef.current[targetSection] === run &&
        owns(ownerToken, ownerGeneration);
      if (!retry) {
        updateTab<RulesTabView>(targetSection, (previous) => ({
          ...previous,
          phase: "loading",
          error: null,
          retrying: false,
        }));
      } else {
        updateTab<RulesTabView>(targetSection, (previous) => ({
          ...previous,
          retrying: true,
        }));
      }
      try {
        const page =
          targetSection === "recognition"
            ? await readRecognitionFirst(ownerToken)
            : await readPolicyFirst(ownerToken, targetSection);
        if (!isCurrent() || readbackOwnerRef.current !== owner) {
          return;
        }
        const currentObserved = observedRef.current;
        if (
          page.active !== null &&
          currentObserved !== null &&
          olderActive(page.active, currentObserved)
        ) {
          throw new RulesCatalogError("unavailable");
        }
        if (page.active !== null) rememberActive(page.active);
        updateTab<RulesTabView>(
          targetSection,
          (previous) =>
            ({
              ...previous,
              active: page.active,
              phase: "ready",
              error: null,
              retrying: false,
              rows: page.rows,
              model: "model" in page ? page.model : null,
              canManage: "canManage" in page ? page.canManage : null,
              hasMore: page.hasMore,
              nextAfter: page.nextAfter,
              loadedPages: 1,
              loadingMore: false,
              tailError: false,
              rebuilding: false,
              rebuildError: false,
              placement: null,
              highlightedId: null,
            }) as unknown as RulesTabView,
        );
      } catch (error) {
        if (!isCurrent() || readbackOwnerRef.current !== owner) {
          return;
        }
        updateTab<RulesTabView>(targetSection, (previous) => ({
          ...previous,
          phase: "error",
          error: readError(error),
          retrying: false,
        }));
      } finally {
        if (isCurrent() && readbackOwnerRef.current !== owner) {
          updateTab<RulesTabView>(targetSection, (previous) => ({
            ...previous,
            phase: retry ? previous.phase : "idle",
            retrying: false,
          }));
        }
      }
    },
    [owns, readPolicyFirst, rememberActive, updateTab],
  );

  const rebuildSection = useCallback(
    async (
      targetSection: RulesSection,
      ownerToken: string | null,
      ownerGeneration: number,
      targetPages: number,
      target?: RulesReadbackTarget | null,
      applyToTab = true,
      silent = false,
    ): Promise<RulesReadbackResult> => {
      const run = ++runRef.current[targetSection];
      const owner = readbackOwnerRef.current;
      if (applyToTab && !silent) {
        updateTab<RulesTabView>(targetSection, (previous) => ({
          ...previous,
          rebuilding: previous.phase === "ready",
          rebuildError: false,
          tailError: false,
        }));
      }
      let requiredPages = Math.max(1, targetPages);
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const first =
          targetSection === "recognition"
            ? await readRecognitionFirst(ownerToken)
            : await readPolicyFirst(ownerToken, targetSection);
        if (
          runRef.current[targetSection] !== run ||
          !owns(ownerToken, ownerGeneration) ||
          (applyToTab && readbackOwnerRef.current !== owner)
        ) {
          throw new RulesCatalogError("unavailable");
        }
        if (first.active === null) {
          if (
            targetSection !== "recognition" &&
            "model" in first &&
            first.model !== null &&
            first.model.available === false
          ) {
            if (applyToTab) {
              updateTab<RulesTabView>(
                targetSection,
                (previous) =>
                  ({
                    ...previous,
                    active: null,
                    phase: "ready",
                    error: null,
                    retrying: false,
                    rows: [],
                    model: first.model,
                    canManage: null,
                    hasMore: false,
                    nextAfter: null,
                    loadedPages: 1,
                    loadingMore: false,
                    tailError: false,
                    rebuilding: false,
                    rebuildError: false,
                    placement: null,
                    highlightedId: null,
                  }) as unknown as RulesTabView,
              );
            }
            return {
              section: targetSection,
              active: { version: 0, sequence: 0 },
              rows: [],
              model: first.model,
              canManage: null,
              hasMore: false,
              nextAfter: null,
              loadedPages: 1,
              target: target ?? {
                section: targetSection,
                id: "",
                action: "refresh",
              },
              placement: null,
              found: false,
              matched: false,
              removalMotion: null,
              removalRows: [],
            };
          }
          throw new RulesCatalogError("unavailable");
        }
        const batchActive = first.active;
        // A single Active read behind an already observed newer one is a stale
        // read; read again rather than mixing it into the visit.
        const globalObserved = observedRef.current;
        if (
          globalObserved !== null &&
          olderActive(batchActive, globalObserved)
        ) {
          continue;
        }
        let rows = [...first.rows];
        let hasMore = first.hasMore;
        let nextAfter = first.nextAfter;
        let pages = 1;
        let model = "model" in first ? first.model : null;
        let canManage = "canManage" in first ? first.canManage : null;
        try {
          while (hasMore && nextAfter !== null && pages < requiredPages) {
            const next =
              targetSection === "recognition"
                ? await readRecognitionAfter(ownerToken, nextAfter)
                : await readPolicyAfter(ownerToken, targetSection, nextAfter);
            if (
              runRef.current[targetSection] !== run ||
              !owns(ownerToken, ownerGeneration) ||
              (applyToTab && readbackOwnerRef.current !== owner)
            ) {
              throw new RulesCatalogError("unavailable");
            }
            if (!sameActive(next.active, batchActive)) {
              if (olderActive(batchActive, next.active)) {
                requiredPages = Math.max(requiredPages, pages + 1);
                throw new VersionRestart(next.active);
              }
              requiredPages = Math.max(requiredPages, pages + 1);
              throw new VersionRestart(batchActive);
            }
            rows = dedupeRows([...rows, ...next.rows]);
            hasMore = next.hasMore;
            nextAfter = next.nextAfter;
            pages += 1;
            if ("model" in next && next.model !== null) model = next.model;
            if ("canManage" in next) canManage = next.canManage;
          }
        } catch (error) {
          if (error instanceof VersionRestart) {
            continue;
          }
          throw error;
        }
        let supplement: RuleInventoryItem | RecognitionConfigurationRow | null =
          null;
        if (
          target !== undefined &&
          target !== null &&
          (target.action === "create" || target.action === "copy") &&
          !rows.some((row) => row.id === target.id)
        ) {
          const exact = await readExactRow(
            ownerToken,
            targetSection,
            target.id,
          );
          if (exact !== null) {
            if (!sameActive(exact.active, batchActive)) {
              if (olderActive(batchActive, exact.active)) {
                throw new VersionRestart(exact.active);
              }
              throw new VersionRestart(batchActive);
            }
            if (exact.row !== null) supplement = exact.row;
          }
        }
        let sourceVisible = false;
        let placement: RulesPlacement | null = null;
        const previousPlacement = tabsRef.current[targetSection].placement;
        if (
          target !== undefined &&
          target !== null &&
          target.action === "copy"
        ) {
          const sourceId = target.sourceId ?? null;
          if (sourceId === null) {
            sourceVisible = false;
          } else if (rows.some((row) => row.id === sourceId)) {
            sourceVisible = true;
          } else if (hasMore) {
            const source = await readExactRow(
              ownerToken,
              targetSection,
              sourceId,
            );
            if (source !== null) {
              if (!sameActive(source.active, batchActive)) {
                throw new VersionRestart(
                  olderActive(batchActive, source.active)
                    ? source.active
                    : batchActive,
                );
              }
              sourceVisible = source.row !== null;
            }
          }
          placement = {
            id: target.id,
            action: "copy",
            sourceId,
            active: batchActive,
            sourceVisible,
          };
        } else if (
          target !== undefined &&
          target !== null &&
          target.action === "create"
        ) {
          placement = {
            id: target.id,
            action: "add",
            sourceId: null,
            active: batchActive,
            sourceVisible: false,
          };
        } else if (
          target !== undefined &&
          target !== null &&
          target.action === "refresh"
        ) {
          placement = null;
        } else if (
          target !== undefined &&
          target !== null &&
          (target.action === "edit" ||
            target.action === "enable" ||
            target.action === "disable")
        ) {
          if (
            previousPlacement !== null &&
            previousPlacement.id === target.id &&
            previousPlacement.action === "copy"
          ) {
            placement = {
              ...previousPlacement,
              active: batchActive,
              sourceVisible:
                previousPlacement.sourceId !== null &&
                rows.some((row) => row.id === previousPlacement.sourceId),
            };
          } else {
            placement = {
              id: target.id,
              action: "edit",
              sourceId: null,
              active: batchActive,
              sourceVisible: false,
            };
          }
        }
        const allRows =
          supplement === null ? rows : dedupeRows([...rows, supplement]);
        const targetRow =
          target === undefined || target === null
            ? null
            : (allRows.find((row) => row.id === target.id) ?? null);
        const matched =
          targetRow !== null && rowMatchesEvidence(targetRow, target?.expected);
        const found = targetRow !== null;
        if (target?.action === "remove" && found) placement = null;
        if (
          placement !== null &&
          target !== undefined &&
          target !== null &&
          placement.id === target.id &&
          !matched
        ) {
          placement = null;
        }
        if (applyToTab) {
          updateTab<RulesTabView>(
            targetSection,
            (previous) =>
              ({
                ...previous,
                active: batchActive,
                phase: "ready",
                error: null,
                retrying: false,
                rows: allRows,
                model,
                canManage,
                hasMore,
                nextAfter,
                loadedPages: pages,
                loadingMore: false,
                tailError: false,
                rebuilding: false,
                rebuildError: false,
                placement:
                  target === undefined || target === null
                    ? previous.active !== null &&
                      !sameActive(previous.active, batchActive)
                      ? null
                      : previous.placement
                    : previous.placement,
                highlightedId:
                  previous.highlightedId === target?.id
                    ? null
                    : previous.highlightedId,
              }) as unknown as RulesTabView,
          );
          rememberActive(batchActive);
          if (
            awaitingRebuildRef.current &&
            returnAnchorRef.current?.section === targetSection
          ) {
            awaitingRebuildRef.current = false;
            pendingAnchorApplyRef.current = true;
            setAnchorTick((value) => value + 1);
          }
        }
        return {
          section: targetSection,
          active: batchActive,
          rows: allRows,
          model,
          canManage,
          hasMore,
          nextAfter,
          loadedPages: pages,
          target: target ?? {
            section: targetSection,
            id: "",
            action: "edit",
          },
          placement,
          found,
          matched:
            target === undefined || target === null
              ? false
              : target.action === "remove" || target.action === "refresh"
                ? false
                : matched,
          removalMotion: pendingCaptureRef.current.motion,
          removalRows: pendingCaptureRef.current.neighbors,
        };
      }
      throw new RulesCatalogError("unavailable");
    },
    [
      owns,
      readExactRow,
      readPolicyAfter,
      readPolicyFirst,
      readRecognitionAfter,
      rememberActive,
      updateTab,
    ],
  );

  const refreshRestoredSection = useCallback(
    async (
      targetSection: RulesSection,
      ownerToken: string | null,
      ownerGeneration: number,
      targetPages: number,
      retry = false,
    ) => {
      const runBefore = runRef.current[targetSection];
      const ownerBefore = readbackOwnerRef.current;
      refreshingSectionsRef.current.add(targetSection);
      if (retry) {
        updateTab<RulesTabView>(targetSection, (previous) => ({
          ...previous,
          retrying: true,
        }));
      }
      try {
        await rebuildSection(
          targetSection,
          ownerToken,
          ownerGeneration,
          Math.max(1, targetPages),
          null,
          true,
          true,
        );
      } catch (error) {
        if (
          mountedRef.current &&
          owns(ownerToken, ownerGeneration) &&
          runRef.current[targetSection] === runBefore + 1 &&
          readbackOwnerRef.current === ownerBefore
        ) {
          updateTab<RulesTabView>(targetSection, (previous) => ({
            ...previous,
            phase: "error",
            error: readError(error),
            retrying: false,
            loadingMore: false,
            tailError: false,
            rebuilding: false,
            rebuildError: false,
            highlightedId: null,
          }));
        }
      } finally {
        refreshingSectionsRef.current.delete(targetSection);
      }
    },
    [owns, rebuildSection, updateTab],
  );

  const readForReadback =
    useCallback(async (): Promise<RulesReadbackResult> => {
      const target = pendingTargetRef.current;
      if (target === null) throw new RulesCatalogError("unavailable");
      const current = tabsRef.current[target.section];
      const ownerToken = tokenRef.current;
      const ownerGeneration = generationRef.current;
      return rebuildSection(
        target.section,
        ownerToken,
        ownerGeneration,
        Math.max(1, current.loadedPages),
        target,
        false,
      );
    }, [rebuildSection]);

  const readback = useInventoryReadback<RulesReadbackResult>({
    scopeKey: `${token ?? ""}|${generation}|${section}`,
    read: readForReadback,
    accept: () => true,
  });

  const stableStartReadback = readback.start;
  const stableExitCompleteReadback = readback.exitCompleteMark;
  const stableRetryReadback = readback.retry;
  const stableResetReadback = readback.reset;

  const applyReadbackResult = useCallback(
    (result: RulesReadbackResult, recovered: boolean) => {
      if (appliedResultRef.current === result) return;
      appliedResultRef.current = result;
      cancelReadbackFocus();
      pendingReadbackFocusRef.current = {
        owner: readbackOwnerRef.current,
        token: tokenRef.current,
        generation: generationRef.current,
        section: result.section,
        result,
      };
      updateTab<RulesTabView>(
        result.section,
        (previous) =>
          ({
            ...previous,
            active: result.active,
            phase: "ready",
            error: null,
            retrying: false,
            rows: result.rows,
            model: result.model,
            canManage: result.canManage,
            hasMore: result.hasMore,
            nextAfter: result.nextAfter,
            loadedPages: result.loadedPages,
            loadingMore: false,
            tailError: false,
            rebuilding: false,
            rebuildError: false,
            placement: recovered ? null : result.placement,
            highlightedId:
              recovered ||
              result.target.action === "remove" ||
              result.target.action === "refresh" ||
              !result.found ||
              !result.matched
                ? null
                : result.target.id,
          }) as unknown as RulesTabView,
      );
      rememberActive(result.active);
      readbackFocusFrameRef.current = window.requestAnimationFrame(
        focusPendingReadbackResult,
      );
    },
    [
      cancelReadbackFocus,
      focusPendingReadbackResult,
      rememberActive,
      updateTab,
    ],
  );

  useEffect(() => {
    if (
      readback.phase !== "done" ||
      !readback.exitComplete ||
      readback.result === null
    ) {
      return;
    }
    applyReadbackResult(readback.result, readback.recovered);
  }, [
    applyReadbackResult,
    readback.exitComplete,
    readback.phase,
    readback.recovered,
    readback.result,
  ]);

  useEffect(() => {
    if (readback.phase === "failed" || readback.phase === "idle") {
      if (readback.phase === "failed") {
        const target = pendingTargetRef.current;
        if (target !== null) {
          updateTab<RulesTabView>(
            target.section,
            (previous) =>
              ({
                ...previous,
                highlightedId: null,
                placement:
                  previous.placement?.id === target.id
                    ? null
                    : previous.placement,
              }) as RulesTabView,
          );
        }
      }
    }
  }, [readback.phase, updateTab]);

  useEffect(() => {
    const highlightedSections = (Object.keys(tabs) as RulesSection[]).filter(
      (key) => tabs[key].highlightedId !== null,
    );
    if (highlightedSections.length === 0) return undefined;
    const timer = window.setTimeout(() => {
      for (const key of highlightedSections) {
        updateTab<RulesTabView>(
          key,
          (previous) =>
            ({
              ...previous,
              highlightedId: null,
            }) as RulesTabView,
        );
      }
    }, INVENTORY_HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [tabs, updateTab]);

  const continueSection = useCallback(
    async (targetSection: RulesSection) => {
      const tab = tabsRef.current[targetSection];
      if (
        tab.phase !== "ready" ||
        !tab.hasMore ||
        tab.nextAfter === null ||
        tab.loadingMore ||
        tab.rebuilding ||
        tab.rebuildError ||
        refreshingSectionsRef.current.has(targetSection)
      ) {
        return;
      }
      const ownerToken = tokenRef.current;
      const ownerGeneration = generationRef.current;
      const run = runRef.current[targetSection];
      updateTab<RulesTabView>(targetSection, (previous) => ({
        ...previous,
        loadingMore: true,
        tailError: false,
      }));
      try {
        const page =
          targetSection === "recognition"
            ? await readRecognitionAfter(ownerToken, tab.nextAfter)
            : await readPolicyAfter(ownerToken, targetSection, tab.nextAfter);
        if (
          runRef.current[targetSection] !== run ||
          !owns(ownerToken, ownerGeneration) ||
          tokenRef.current === null
        ) {
          return;
        }
        if (tab.active !== null && !sameActive(page.active, tab.active)) {
          updateTab<RulesTabView>(targetSection, (previous) => ({
            ...previous,
            loadingMore: false,
          }));
          if (olderActive(tab.active, page.active)) {
            rememberActive(page.active);
          }
          void rebuildSection(
            targetSection,
            ownerToken,
            ownerGeneration,
            Math.max(1, tab.loadedPages),
          ).catch(() => {
            updateTab<RulesTabView>(targetSection, (previous) => ({
              ...previous,
              rebuilding: false,
              rebuildError: true,
            }));
          });
          return;
        }
        updateTab<RulesTabView>(targetSection, (previous) => {
          const merged = dedupeRows([...previous.rows, ...page.rows]);
          return {
            ...previous,
            rows: merged,
            ...(previous.kind === "policy"
              ? {
                  model: "model" in page ? page.model : previous.model,
                }
              : {
                  canManage:
                    "canManage" in page ? page.canManage : previous.canManage,
                }),
            hasMore: page.hasMore,
            nextAfter: page.nextAfter,
            loadedPages: previous.loadedPages + 1,
            loadingMore: false,
            tailError: false,
            highlightedId: null,
          } as unknown as RulesTabView;
        });
      } catch {
        if (
          runRef.current[targetSection] !== run ||
          !owns(ownerToken, ownerGeneration)
        ) {
          return;
        }
        updateTab<RulesTabView>(targetSection, (previous) => ({
          ...previous,
          loadingMore: false,
          tailError: true,
        }));
      }
    },
    [
      owns,
      readPolicyAfter,
      readRecognitionAfter,
      rebuildSection,
      rememberActive,
      updateTab,
    ],
  );

  const retryTail = useCallback(
    (targetSection: RulesSection) => {
      updateTab<RulesTabView>(targetSection, (previous) => ({
        ...previous,
        tailError: false,
      }));
      void continueSection(targetSection);
    },
    [continueSection, updateTab],
  );

  const retryRebuild = useCallback(
    (targetSection: RulesSection) => {
      const tab = tabsRef.current[targetSection];
      updateTab<RulesTabView>(targetSection, (previous) => ({
        ...previous,
        rebuildError: false,
      }));
      void rebuildSection(
        targetSection,
        tokenRef.current,
        generationRef.current,
        Math.max(1, tab.loadedPages),
      ).catch(() => {
        updateTab<RulesTabView>(targetSection, (previous) => ({
          ...previous,
          rebuilding: false,
          rebuildError: true,
        }));
      });
    },
    [rebuildSection, updateTab],
  );

  const prepareSection = useCallback(
    (targetSection: RulesSection) => {
      const ownerToken = tokenRef.current;
      if (
        ownerToken !== null &&
        tabsRef.current[targetSection].phase === "idle"
      ) {
        void loadInitial(targetSection, ownerToken, generationRef.current);
      }
    },
    [loadInitial],
  );

  const retryMain = useCallback(
    (targetSection: RulesSection) => {
      const tab = tabsRef.current[targetSection];
      if (tab.retrying) return;
      if (tab.phase === "error" && tab.loadedPages > 0) {
        void refreshRestoredSection(
          targetSection,
          tokenRef.current,
          generationRef.current,
          Math.max(1, tab.loadedPages),
          true,
        );
        return;
      }
      void loadInitial(
        targetSection,
        tokenRef.current,
        generationRef.current,
        true,
      );
    },
    [loadInitial, refreshRestoredSection],
  );

  // On-demand entry: read an unread tab or rebuild one already behind the
  // newer Active observed in this visit.
  useEffect(() => {
    if (token === null) return;
    const tab = tabsRef.current[section];
    if (tab.phase === "idle") {
      void loadInitial(section, token, generation);
      return;
    }
    const restored = restoredPendingRef.current;
    if (
      restored !== null &&
      restored.pending.has(section) &&
      tab.phase === "ready"
    ) {
      restored.pending.delete(section);
      void refreshRestoredSection(
        section,
        token,
        generation,
        Math.max(1, tab.loadedPages),
      );
      return;
    }
    if (
      tab.phase === "ready" &&
      tab.active !== null &&
      observed !== null &&
      olderActive(tab.active, observed) &&
      !tab.rebuilding &&
      !tab.rebuildError &&
      !refreshingSectionsRef.current.has(section)
    ) {
      void rebuildSection(
        section,
        token,
        generation,
        Math.max(1, tab.loadedPages),
      ).catch(() => {
        updateTab<RulesTabView>(section, (previous) => ({
          ...previous,
          rebuilding: false,
          rebuildError: true,
        }));
      });
    }
  }, [
    generation,
    loadInitial,
    observed,
    rebuildSection,
    refreshRestoredSection,
    section,
    token,
    updateTab,
  ]);

  const beginReadback = useCallback(
    (target: RulesReadbackTarget) => {
      cancelReadbackFocus();
      pendingTargetRef.current = target;
      pendingCaptureRef.current =
        target.action === "remove"
          ? captureRemovalInfo(target.section, target.id)
          : { motion: null, neighbors: [] };
      readbackOwnerRef.current += 1;
      stableStartReadback();
    },
    [cancelReadbackFocus, stableStartReadback],
  );

  const exitCompleteReadback = useCallback(() => {
    stableExitCompleteReadback();
  }, [stableExitCompleteReadback]);

  const retryReadback = useCallback(() => {
    cancelReadbackFocus();
    stableRetryReadback();
  }, [cancelReadbackFocus, stableRetryReadback]);

  const resetReadback = useCallback(() => {
    cancelReadbackFocus();
    readbackOwnerRef.current += 1;
    pendingTargetRef.current = null;
    stableResetReadback();
  }, [cancelReadbackFocus, stableResetReadback]);

  const tabsMemo = useMemo(() => tabs, [tabs]);
  return {
    tabs: tabsMemo,
    prepareSection,
    retryMain,
    continueSection: (target) => void continueSection(target),
    retryTail,
    retryRebuild,
    beginReadback,
    exitCompleteReadback,
    retryReadback,
    resetReadback,
    readback: {
      phase: readback.phase,
      exitComplete: readback.exitComplete,
      showWaiting: readback.showWaiting,
      blockInteractions: readback.blockInteractions,
    },
    highlightClass: (targetSection, id) =>
      rowHighlightClass(undefined, tabs[targetSection].highlightedId === id),
    rowHighlighted: (targetSection, id) =>
      tabs[targetSection].highlightedId === id ? "true" : null,
  };
}

class VersionRestart extends Error {
  constructor(readonly active: RulesActive) {
    super("rules inventory version changed");
  }
}

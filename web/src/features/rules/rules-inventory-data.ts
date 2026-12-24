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
  useRef,
  useState,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { isFreshSidebarRead } from "../../shared/navigation/sidebar-entry-read";
import { authStore } from "../../shared/api/auth-store";
import { useRulesReadbackFocus } from "./rules-inventory-focus";
import {
  olderActive,
  readError,
  RULES_SECTIONS,
  type PolicyTabView,
  type RecognitionTabView,
  type RulesActive,
  type RulesCatalogScope,
  type RulesReadbackTarget,
  type RulesSection,
  type RulesTabs,
  type RulesTabView,
  type UpdateRulesTab,
} from "./rules-inventory-model";
import { rulesSidebarReadOptions } from "./rules-inventory-requests";
import {
  useRulesCatalogEntry,
  useRulesCatalogLoading,
} from "./use-rules-catalog-loading";
import { useRulesCatalogReadback } from "./use-rules-catalog-readback";
import {
  readRulesReturnSnapshot,
  useRulesScrollRestoration,
  type RestoredRulesRange,
} from "./use-rules-scroll-restoration";

export { rulesRowEntrySelector } from "./rules-inventory-focus";
export { orderRulesRows, RULES_PAGE_LIMIT } from "./rules-inventory-model";
export type {
  PolicyTabView,
  RecognitionTabView,
  RulesActive,
  RulesPlacement,
  RulesReadbackResult,
  RulesReadbackTarget,
  RulesSection,
  RulesTabView,
} from "./rules-inventory-model";
export { rulesSidebarReadOptions } from "./rules-inventory-requests";

const emptyTab = (kind: RulesSection): RulesTabView =>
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

function emptyRulesTabs() {
  return {
    recognition: emptyTab("recognition") as RecognitionTabView,
    metadataPolicies: emptyTab("metadataPolicies") as PolicyTabView,
    namingPolicies: emptyTab("namingPolicies") as PolicyTabView,
    classificationPolicies: emptyTab("classificationPolicies") as PolicyTabView,
    organizePolicies: emptyTab("organizePolicies") as PolicyTabView,
  };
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

  const [initial] = useState<{
    readonly tabs: RulesTabs;
    readonly observed: RulesActive | null;
    readonly restored: RestoredRulesRange | null;
  }>(() => {
    const empty = emptyRulesTabs();
    const saved = readRulesReturnSnapshot(token, generation, historyEntryKey);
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
      return {
        tabs: empty,
        observed: empty.recognition.active,
        restored: null,
      };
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
    const restored =
      pending.size > 0
        ? { pending, scrollY: saved.scrollY, anchor: saved.anchor }
        : null;
    return {
      tabs: hydrated,
      observed:
        restored === null ? hydrated.recognition.active : saved.observed,
      restored,
    };
  });
  const restoredPendingRef = useRef(initial.restored);
  const [tabs, setTabs] = useState(initial.tabs);
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  });

  const [observed, setObserved] = useState(initial.observed);
  const observedRef = useRef(initial.observed);
  const mountedRef = useRef(true);
  const tokenRef = useRef(token);
  const generationRef = useRef(generation);
  const sectionRef = useRef(section);
  const historyEntryKeyRef = useRef(historyEntryKey);
  const refreshingSectionsRef = useRef(new Set<RulesSection>());
  const runRef = useRef<Record<RulesSection, number>>({
    recognition: 0,
    metadataPolicies: 0,
    namingPolicies: 0,
    classificationPolicies: 0,
    organizePolicies: 0,
  });
  const pendingTargetRef = useRef<RulesReadbackTarget | null>(null);
  const readbackOwnerRef = useRef(0);

  const scope: RulesCatalogScope = {
    mountedRef,
    tokenRef,
    generationRef,
    readbackOwnerRef,
  };
  const { cancelReadbackFocus, focusReadbackResult } = useRulesReadbackFocus(
    scope,
    sectionRef,
  );

  const updateTab: UpdateRulesTab = useCallback(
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

  const { restoreAfterRebuild, resetScrollRestoration } =
    useRulesScrollRestoration({
      scope,
      token,
      section,
      sectionRef,
      historyEntryKeyRef,
      tabs,
      tabsRef,
      observedRef,
      restored: initial.restored,
    });

  useEffect(() => {
    mountedRef.current = true;
    const runs = runRef.current;
    const refreshing = refreshingSectionsRef.current;
    return () => {
      mountedRef.current = false;
      for (const key of RULES_SECTIONS) runs[key] += 1;
      readbackOwnerRef.current += 1;
      cancelReadbackFocus();
      refreshing.clear();
    };
  }, [cancelReadbackFocus]);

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

    resetScrollRestoration();
    refreshingSectionsRef.current.clear();
    tabsRef.current = emptyRulesTabs();
    setTabs(tabsRef.current);
  }, [cancelReadbackFocus, token, generation, resetScrollRestoration]);

  const loading = useRulesCatalogLoading({
    scope,
    tabsRef,
    observedRef,
    runRef,
    refreshingSectionsRef,
    owns,
    rememberActive,
    updateTab,
    restoreAfterRebuild,
  });
  const readback = useRulesCatalogReadback({
    scope,
    scopeKey: `${token ?? ""}|${generation}|${section}`,
    tabs,
    tabsRef,
    rebuildSection: loading.rebuildSection,
    rememberActive,
    updateTab,
    pendingTargetRef,
    cancelReadbackFocus,
    focusReadbackResult,
  });
  useRulesCatalogEntry({
    token,
    section,
    generation,
    observed,
    tabsRef,
    restoredPendingRef,
    refreshingSectionsRef,
    updateTab,
    loading,
  });

  return {
    tabs,
    prepareSection: loading.prepareSection,
    retryMain: loading.retryMain,
    continueSection: (target) => void loading.continueSection(target),
    retryTail: loading.retryTail,
    retryRebuild: loading.retryRebuild,
    ...readback,
  };
}

import { useCallback, useEffect, useRef, type RefObject } from "react";
import {
  INVENTORY_HIGHLIGHT_MS,
  rowHighlightClass,
} from "../../shared/ui/inventory-row-feedback";
import { useInventoryReadback } from "../../shared/ui/inventory-readback";
import { captureRemovalInfo } from "./rules-inventory-focus";
import {
  RulesCatalogError,
  type RulesActive,
  type RulesCatalogScope,
  type RulesReadbackResult,
  type RulesReadbackTarget,
  type RulesSection,
  type RulesTabs,
  type RulesTabView,
  type UpdateRulesTab,
} from "./rules-inventory-model";
import type { RebuildRulesSection } from "./use-rules-catalog-loading";

interface RulesCatalogReadbackOptions {
  readonly scope: RulesCatalogScope;
  readonly scopeKey: string;
  readonly tabs: RulesTabs;
  readonly tabsRef: RefObject<RulesTabs>;
  readonly rebuildSection: RebuildRulesSection;
  readonly rememberActive: (active: RulesActive) => void;
  readonly updateTab: UpdateRulesTab;
  readonly pendingTargetRef: RefObject<RulesReadbackTarget | null>;
  readonly cancelReadbackFocus: () => void;
  readonly focusReadbackResult: (result: RulesReadbackResult) => void;
}

export function useRulesCatalogReadback({
  scope: { tokenRef, generationRef, readbackOwnerRef },
  scopeKey,
  tabs,
  tabsRef,
  rebuildSection,
  rememberActive,
  updateTab,
  pendingTargetRef,
  cancelReadbackFocus,
  focusReadbackResult,
}: RulesCatalogReadbackOptions) {
  const pendingCaptureRef = useRef<{
    readonly motion: (() => void) | null;
    readonly neighbors: readonly string[];
  }>({ motion: null, neighbors: [] });
  const appliedResultRef = useRef<RulesReadbackResult | null>(null);
  const readForReadback =
    useCallback(async (): Promise<RulesReadbackResult> => {
      const target = pendingTargetRef.current;
      if (target === null) throw new RulesCatalogError("unavailable");
      const capture = pendingCaptureRef.current;
      const current = tabsRef.current[target.section];
      const ownerToken = tokenRef.current;
      const ownerGeneration = generationRef.current;
      const result = await rebuildSection(
        target.section,
        ownerToken,
        ownerGeneration,
        Math.max(1, current.loadedPages),
        target,
        false,
      );
      return {
        ...result,
        removalMotion:
          result.model?.available === false ? null : capture.motion,
        removalRows: result.model?.available === false ? [] : capture.neighbors,
      };
    }, [generationRef, pendingTargetRef, rebuildSection, tabsRef, tokenRef]);

  const readback = useInventoryReadback<RulesReadbackResult>({
    scopeKey,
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
      focusReadbackResult(result);
    },
    [focusReadbackResult, rememberActive, updateTab],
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
  }, [pendingTargetRef, readback.phase, updateTab]);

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
    [
      cancelReadbackFocus,
      pendingTargetRef,
      readbackOwnerRef,
      stableStartReadback,
    ],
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
  }, [
    cancelReadbackFocus,
    pendingTargetRef,
    readbackOwnerRef,
    stableResetReadback,
  ]);

  return {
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
    highlightClass: (targetSection: RulesSection, id: string) =>
      rowHighlightClass(undefined, tabs[targetSection].highlightedId === id),
    rowHighlighted: (targetSection: RulesSection, id: string) =>
      tabs[targetSection].highlightedId === id ? "true" : null,
  };
}

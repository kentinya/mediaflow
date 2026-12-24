import { useCallback, useEffect, type RefObject } from "react";
import {
  dedupeRows,
  olderActive,
  readError,
  rowMatchesEvidence,
  RulesCatalogError,
  sameActive,
  VersionRestart,
  type RulesActive,
  type RulesCatalogScope,
  type RulesPlacement,
  type RulesReadbackResult,
  type RulesReadbackTarget,
  type RulesSection,
  type RulesTabs,
  type RulesTabView,
  type UpdateRulesTab,
} from "./rules-inventory-model";
import {
  readExactRow,
  readPolicyAfter,
  readPolicyFirst,
  readRecognitionAfter,
  readRecognitionFirst,
} from "./rules-inventory-requests";
import type { RestoredRulesRange } from "./use-rules-scroll-restoration";
import type { RecognitionConfigurationRow } from "../../entities/rules/recognition-configuration";
import type { RuleInventoryItem } from "../../entities/rules/rules-workspace";

type RulesRangeResult = Omit<
  RulesReadbackResult,
  "removalMotion" | "removalRows"
>;

interface RulesCatalogLoadingOptions {
  readonly scope: RulesCatalogScope;
  readonly tabsRef: RefObject<RulesTabs>;
  readonly observedRef: RefObject<RulesActive | null>;
  readonly runRef: RefObject<Record<RulesSection, number>>;
  readonly refreshingSectionsRef: RefObject<Set<RulesSection>>;
  readonly owns: (
    ownerToken: string | null,
    ownerGeneration: number,
  ) => boolean;
  readonly rememberActive: (active: RulesActive) => void;
  readonly updateTab: UpdateRulesTab;
  readonly restoreAfterRebuild: (section: RulesSection) => void;
}

export function useRulesCatalogLoading({
  scope: { mountedRef, tokenRef, generationRef, readbackOwnerRef },
  tabsRef,
  observedRef,
  runRef,
  refreshingSectionsRef,
  owns,
  rememberActive,
  updateTab,
  restoreAfterRebuild,
}: RulesCatalogLoadingOptions) {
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
    [observedRef, owns, readbackOwnerRef, rememberActive, runRef, updateTab],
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
    ): Promise<RulesRangeResult> => {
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
          restoreAfterRebuild(targetSection);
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
        };
      }
      throw new RulesCatalogError("unavailable");
    },
    [
      owns,
      observedRef,
      readbackOwnerRef,
      restoreAfterRebuild,
      runRef,
      tabsRef,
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
    [
      mountedRef,
      owns,
      readbackOwnerRef,
      rebuildSection,
      refreshingSectionsRef,
      runRef,
      updateTab,
    ],
  );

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
      generationRef,
      refreshingSectionsRef,
      runRef,
      tabsRef,
      tokenRef,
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
    [generationRef, rebuildSection, tabsRef, tokenRef, updateTab],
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
    [generationRef, loadInitial, tabsRef, tokenRef],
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
    [generationRef, loadInitial, refreshRestoredSection, tabsRef, tokenRef],
  );

  return {
    loadInitial,
    rebuildSection,
    refreshRestoredSection,
    continueSection,
    prepareSection,
    retryMain,
    retryTail,
    retryRebuild,
  };
}

interface RulesCatalogEntryOptions {
  readonly token: string | null;
  readonly section: RulesSection;
  readonly generation: number;
  readonly observed: RulesActive | null;
  readonly tabsRef: RefObject<RulesTabs>;
  readonly restoredPendingRef: RefObject<RestoredRulesRange | null>;
  readonly refreshingSectionsRef: RefObject<Set<RulesSection>>;
  readonly updateTab: UpdateRulesTab;
  readonly loading: ReturnType<typeof useRulesCatalogLoading>;
}

export function useRulesCatalogEntry({
  token,
  section,
  generation,
  observed,
  tabsRef,
  restoredPendingRef,
  refreshingSectionsRef,
  updateTab,
  loading: { loadInitial, rebuildSection, refreshRestoredSection },
}: RulesCatalogEntryOptions) {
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
    refreshingSectionsRef,
    restoredPendingRef,
    section,
    tabsRef,
    token,
    updateTab,
  ]);
}

export type RebuildRulesSection = ReturnType<
  typeof useRulesCatalogLoading
>["rebuildSection"];

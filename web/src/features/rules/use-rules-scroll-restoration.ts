import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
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
import { rowElementFor } from "./rules-inventory-focus";
import {
  RULES_SECTIONS,
  type RulesActive,
  type RulesCatalogScope,
  type RulesSection,
  type RulesTabs,
  type RulesTabView,
} from "./rules-inventory-model";

interface RulesReturnSnapshot {
  readonly section: RulesSection;
  readonly tabs: Readonly<Partial<Record<RulesSection, RulesTabView>>>;
  readonly observed: RulesActive | null;
  readonly scrollY: number;
  readonly anchor: ScrollAnchor | null;
}

const returnSnapshots = new Map<string, RulesReturnSnapshot>();
registerPrincipalSessionDataCleaner(() => returnSnapshots.clear());

function rulesReturnKey(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
): string | null {
  if (token === null || historyEntryKey === null) return null;
  return `${token}|${generation}|${historyEntryKey}`;
}

export function readRulesReturnSnapshot(
  token: string | null,
  generation: number,
  historyEntryKey: string | null,
) {
  const key = rulesReturnKey(token, generation, historyEntryKey);
  return key === null ? undefined : returnSnapshots.get(key);
}

export interface RestoredRulesRange {
  readonly pending: Set<RulesSection>;
  readonly scrollY: number;
  readonly anchor: ScrollAnchor | null;
}

interface RulesScrollOptions {
  readonly scope: RulesCatalogScope;
  readonly token: string | null;
  readonly section: RulesSection;
  readonly sectionRef: RefObject<RulesSection>;
  readonly historyEntryKeyRef: RefObject<string | null>;
  readonly tabs: RulesTabs;
  readonly tabsRef: RefObject<RulesTabs>;
  readonly observedRef: RefObject<RulesActive | null>;
  readonly restored: RestoredRulesRange | null;
}

export function useRulesScrollRestoration({
  scope: { tokenRef, generationRef },
  token,
  section,
  sectionRef,
  historyEntryKeyRef,
  tabs,
  tabsRef,
  observedRef,
  restored,
}: RulesScrollOptions) {
  const scrollYRef = useRef(typeof window === "undefined" ? 0 : window.scrollY);
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null);
  const scrollRestoreCancelRef = useRef<(() => void) | null>(null);
  const returnAnchorRef = useRef<{
    readonly anchor: ScrollAnchor;
    readonly section: RulesSection;
  } | null>(
    restored === null
      ? null
      : {
          anchor: restored.anchor ?? {
            id: "",
            top: 0,
            scrollY: restored.scrollY,
          },
          section,
        },
  );
  const pendingAnchorApplyRef = useRef(restored !== null);
  const awaitingRebuildRef = useRef(restored !== null);
  const userScrollIntentRef = useRef<UserScrollIntentState | null>(null);
  const [anchorTick, setAnchorTick] = useState(0);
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
    };
  }, []);

  useEffect(() => {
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
    };
  }, [
    captureAnchor,
    generationRef,
    historyEntryKeyRef,
    observedRef,
    sectionRef,
    tabsRef,
    tokenRef,
  ]);

  useLayoutEffect(() => {
    if (!pendingAnchorApplyRef.current) return undefined;
    if (token === null) return undefined;
    if (tabsRef.current[section].phase !== "ready") return undefined;
    pendingAnchorApplyRef.current = false;
    applyReturnAnchor();
    if (!awaitingRebuildRef.current) returnAnchorRef.current = null;
    return undefined;
  }, [anchorTick, applyReturnAnchor, section, tabs, tabsRef, token]);

  const restoreAfterRebuild = useCallback((targetSection: RulesSection) => {
    if (
      awaitingRebuildRef.current &&
      returnAnchorRef.current?.section === targetSection
    ) {
      awaitingRebuildRef.current = false;
      pendingAnchorApplyRef.current = true;
      setAnchorTick((value) => value + 1);
    }
  }, []);

  const resetScrollRestoration = useCallback(() => {
    returnAnchorRef.current = null;
    pendingAnchorApplyRef.current = false;
    awaitingRebuildRef.current = false;
    userScrollIntentRef.current = null;
  }, []);

  return { restoreAfterRebuild, resetScrollRestoration };
}

import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  AUTOMATION_RETURN_KEY,
  automationReturnSearch,
  readAutomationReturnContext,
} from "../../../shared/navigation/automation-return";
import { useWorkspaceSwitchIntent } from "../../../shared/ui/use-workspace-tab-switch";
import { AUTOMATION_TABS, type AutomationTab } from "./AutomationInventory";

function tabFromSearch(value: unknown): AutomationTab {
  return typeof value === "string" &&
    (AUTOMATION_TABS as readonly string[]).includes(value)
    ? (value as AutomationTab)
    : "definitions";
}

/** One route search value that only ever carries a safe, bounded string. */
function searchText(
  searchParams: Record<string, unknown>,
  key: string,
): string {
  const value = searchParams[key];
  return typeof value === "string" ? value : "";
}

/** The list search keys a create dialog may preserve on open/close. */
const LIST_SEARCH_KEYS = ["tab", "sort"] as const;

/**
 * Values that describe the ordinary list even when they are written into the
 * URL. The create link publishes them explicitly while the operator may have
 * arrived from a URL that omitted them, so both forms must identify the same
 * list for scroll restoration.
 */
const DEFAULT_LIST_SEARCH: Readonly<Record<string, string>> = {
  tab: "definitions",
  sort: "id",
  dir: "next",
};

function listSearchKey(searchParams: Record<string, unknown>): string {
  return JSON.stringify(
    Object.entries(listSearchForClose(searchParams))
      .filter(([key, value]) => DEFAULT_LIST_SEARCH[key] !== value)
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function listSearchForClose(
  searchParams: Record<string, unknown>,
): Record<string, string> {
  const definitions = tabFromSearch(searchParams.tab) === "definitions";
  const search: Record<string, string> = {};
  for (const key of LIST_SEARCH_KEYS) {
    if (definitions && key === "sort") continue;
    const value = searchParams[key];
    if (typeof value === "string" && value !== "") search[key] = value;
  }
  return search;
}

export function useAutomationWorkspaceLocation(token: string | null) {
  const navigate = useNavigate();
  const location = useLocation();
  // Use the same location snapshot for the tab and its pending switch.
  const searchParams: Record<string, unknown> = location.search;
  const listKey = listSearchKey(searchParams);
  const tab = tabFromSearch(searchText(searchParams, "tab"));
  const {
    pending: requestedTab,
    requestTarget,
    cancel: cancelSwitch,
    isCurrentLocation,
  } = useWorkspaceSwitchIntent<AutomationTab>(token !== null);
  const pendingTab = requestedTab === tab ? null : requestedTab;
  const returnToList = useRef<{
    readonly key: string;
    readonly search: Record<string, string>;
  } | null>(null);
  // A Task Center record round trip returns here with the exact `执行记录` list
  // state it left. The marker is consumed once and dropped, so the URL stays
  // the single source of truth and a later reconnect restores the same view.
  useEffect(() => {
    const context = readAutomationReturnContext(searchParams);
    if (context === null) {
      return;
    }
    void navigate({
      to: "/operations/automation",
      search: automationReturnSearch(context),
      replace: true,
    });
    // Restore only on the transition into a context-bearing URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams[AUTOMATION_RETURN_KEY]]);
  function submitSearch(values: Record<string, string>, replace = true) {
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      if (value !== "") {
        next[key] = value;
      }
    }
    void navigate({
      to: "/operations/automation",
      search: Object.keys(next).length > 0 ? next : undefined,
      replace,
    });
  }

  function definitionState(overrides: Record<string, string> = {}) {
    return {
      tab: "definitions",
      ...overrides,
    };
  }

  function rememberListReturn() {
    returnToList.current = {
      key: listKey,
      search: listSearchForClose(searchParams),
    };
  }

  function navigateBackToList() {
    const context = returnToList.current;
    const search =
      context?.key === listKey
        ? context.search
        : listSearchForClose(searchParams);
    returnToList.current = null;
    return navigate({
      to: "/operations/automation",
      search: Object.keys(search).length > 0 ? search : undefined,
      replace: true,
      resetScroll: false,
    });
  }

  function closeDefinitionForm(localListCard: boolean) {
    const context = returnToList.current;
    const targetSearch =
      context?.key === listKey
        ? context.search
        : listSearchForClose(searchParams);
    const currentSearch =
      tab === "records" ? listSearchForClose(searchParams) : searchParams;
    const currentKeys = Object.entries(currentSearch)
      .filter(([, value]) => typeof value === "string" && value !== "")
      .map(([key, value]) => [key, value as string] as const)
      .sort(([left], [right]) => left.localeCompare(right));
    const targetKeys = Object.entries(targetSearch).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    const sameSearch =
      currentKeys.length === targetKeys.length &&
      currentKeys.every(
        ([key, value], index) =>
          targetKeys[index]?.[0] === key && targetKeys[index]?.[1] === value,
      );
    returnToList.current = null;
    if (
      location.pathname !== "/operations/automation" ||
      (localListCard && !sameSearch)
    ) {
      void navigateBackToList();
    }
  }
  return {
    tab,
    pendingTab,
    listKey,
    location,
    navigate,
    requestTarget,
    cancelSwitch,
    isCurrentLocation,
    submitSearch,
    definitionState,
    rememberListReturn,
    closeDefinitionForm,
    navigateBackToList,
  };
}

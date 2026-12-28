/**
 * V2 Automation workspace — reference-aligned inventory.
 *
 * Two sibling tabs share one shell: `任务列表` (the bounded definition
 * inventory) and `执行记录` (read-only admitted-run records). Runtime settings
 * live in the separate System Settings route; a `tab` value outside the two
 * closed tabs is the ordinary list fallback, never a redirect or hidden page.
 * Every number and row
 * comes from a backend read; nothing is filtered, aggregated or authorized in
 * the browser.
 *
 * The route search selects the tab. Both lists read their authorized
 * population in bounded batches; continuation cursors stay off the URL.
 *
 * Reading never creates a Draft, a Job, a Task, a grant or a Storage/Provider
 * effect, and no record row offers a recovery command: after a durable formal
 * organizing Task exists, Task Center owns execution recovery.
 */

import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Outlet } from "@tanstack/react-router";
import {
  useAuthGeneration,
  useAuthToken,
} from "../../../shared/api/auth-context";
import { useNotificationFormSignIn } from "../../../shared/auth/form-sign-in";
import { useWorkspaceSwitchWait } from "../../../shared/ui/use-workspace-tab-switch";
import { WorkspaceReadRegion } from "../../../shared/ui/workspace-read-region";
import { ScrollRegion } from "../../../shared/ui/scroll-area";
import {
  AUTOMATION_TABS,
  AUTOMATION_TAB_LABELS,
  type AutomationTab,
} from "./AutomationInventory";
import { AutomationDefinitionsTab } from "./AutomationDefinitionsTab";
import { AutomationRemovalDialog } from "./AutomationRemovalDialog";
import { AutomationRunOnceConfirmDialog } from "./AutomationRunOnceConfirmDialog";
import { AutomationWorkspaceHeader } from "./AutomationWorkspaceHeader";
import { useAutomationDefinitionForms } from "./use-automation-definition-forms";
import { useAutomationWorkspaceLocation } from "./use-automation-workspace-location";
import { AutomationReadbackNotice } from "./AutomationReadbackNotice";
import {
  AutomationSuccessToast,
  useAutomationWorkspaceFeedback,
} from "./AutomationSuccessToast";
import { usePrincipalIdentity } from "../principal-identity-query";
import { useAutomationCopyAuthority } from "./use-automation-copy-authority";
import { useAutomationDefinitionReadback } from "./use-automation-definition-readback";
import { useAutomationDefinitions } from "./use-automation-definitions";
import { useAutomationListRemoval } from "./use-automation-list-removal";
import { useAutomationListRunOnce } from "./use-automation-list-run-once";
import { useAutomationRecordsTab } from "./use-automation-records-tab";
import type { AutomationLatestRunModel } from "../../../entities/operations/automation";

// Direct lifecycle URLs forward their card to the persistent list.
export function AutomationWorkspaceRoute() {
  return (
    <>
      <AutomationListPage />
      <Outlet />
    </>
  );
}

export function AutomationListPage({
  createDialogOpen = false,
  editDefinitionId,
}: {
  readonly createDialogOpen?: boolean;
  /** The saved definition whose shared edit card is open over this list. */
  readonly editDefinitionId?: string;
}) {
  const token = useAuthToken();
  const authGeneration = useAuthGeneration();
  const workspace = useAutomationWorkspaceLocation(token);
  const {
    tab,
    pendingTab,
    listKey,
    navigate,
    requestTarget,
    cancelSwitch,
    isCurrentLocation,
    submitSearch,
  } = workspace;
  const definitions = useAutomationDefinitions({
    token,
    authGeneration,
    tab,
    listKey,
    location: workspace.location,
  });
  const {
    listQuery,
    displayedListQuery,
    definitionsQueryKey,
    definitionsReadSettled,
    definitionsInitialReadFailed,
    definitionRefreshFailure,
    definitionRefreshRunning,
    definitionRebuilding,
    definitionRebuildFailed,
    headerFailure,
    retryDefinitionRefresh,
    restoreDefinitionAnchor,
    anchorTick,
  } = definitions;

  const copySourceReadbackRef = useRef<string | null>(null);
  const principalIdentity = usePrincipalIdentity();
  const principalId = principalIdentity.resolved
    ? principalIdentity.principalId
    : null;
  const returnToSignIn = useNotificationFormSignIn({
    path: "/operations/automation",
  });
  const feedback = useAutomationWorkspaceFeedback();
  const {
    successToast,
    closeToast,
    showFeedback,
    showLifecycleFeedback,
    showSaveFeedback,
  } = feedback;
  const readback = useAutomationDefinitionReadback({
    token,
    authGeneration,
    definitions: { listQuery, definitionsQueryKey },
    copySourceReadbackRef,
    showSaveFeedback,
  });
  const {
    startListReadEarly,
    startAutomationReadback,
    completedAction,
    listReadbackVisible,
    listReadbackFailed,
    listReadbackBlocking,
    displayDefinitionItems,
    focusSavedRow,
    savedRowFocusRequest,
    refreshDefinitionRead,
  } = readback;
  const {
    abandonRunOnce,
    requestRunOnce,
    focusAfterRunOnceReadback,
    runOnceCardKey,
    runOnceCardProps,
  } = useAutomationListRunOnce({
    token,
    principalId,
    tab,
    listQuery,
    startListReadEarly,
    refreshDefinitionRead,
    startRunOnceReadback: () => startAutomationReadback({ kind: "runonce" }),
    showFeedback,
    showLifecycleFeedback,
    returnToSignIn,
  });

  const {
    removalHold,
    removalCardProps,
    removalCardKey,
    abandonRemoval,
    requestRemoval,
    focusAfterRemovalReadback,
  } = useAutomationListRemoval({
    token,
    tab,
    listData: displayedListQuery.data,
    startListReadEarly,
    startAutomationReadback,
    showLifecycleFeedback,
  });
  const viewListQuery =
    removalHold === null
      ? displayedListQuery
      : { ...displayedListQuery, data: removalHold };
  const appliedActionRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (
      completedAction === null ||
      appliedActionRef.current === completedAction.sequence
    )
      return;
    appliedActionRef.current = completedAction.sequence;
    if (completedAction.kind === "runonce") {
      focusAfterRunOnceReadback();
    } else {
      focusAfterRemovalReadback();
    }
  }, [completedAction, focusAfterRemovalReadback, focusAfterRunOnceReadback]);

  const forms = useAutomationDefinitionForms({
    token,
    authGeneration,
    principalId,
    createDialogOpen,
    editDefinitionId,
    workspace,
    feedback,
    readback,
    copySourceReadbackRef,
    abandonRunOnce,
    abandonRemoval,
  });
  const { abandonOpening } = forms;
  const copyAuthority = useAutomationCopyAuthority(token);
  const records = useAutomationRecordsTab({
    token,
    tab,
    pendingTab,
    listKey,
    cancelSwitch,
  });
  const tabReadPending =
    pendingTab === "records"
      ? records.pendingSwitch
      : pendingTab === "definitions" && !definitionsReadSettled;
  const showTabWait = useWorkspaceSwitchWait(
    tabReadPending ? pendingTab : null,
  );
  useEffect(() => {
    if (pendingTab === null || tabReadPending || !isCurrentLocation()) return;
    void navigate({
      to: "/operations/automation",
      search: { tab: pendingTab },
      replace: true,
    });
  }, [navigate, pendingTab, tabReadPending, isCurrentLocation]);

  function selectedTab(next: AutomationTab) {
    if (next === pendingTab) return;
    abandonOpening();
    if (next === tab && pendingTab !== null) return;
    const needsRead =
      next === "records" ? records.needsRead : !definitionsReadSettled;
    if (next !== tab && needsRead && token !== null) {
      requestTarget(next);
      return;
    }
    submitSearch({ tab: next });
  }

  const definitionsPage =
    viewListQuery.data?.ok === true ? viewListQuery.data.model : null;
  useLayoutEffect(() => {
    restoreDefinitionAnchor(definitionsPage);
  }, [anchorTick, definitionsPage, restoreDefinitionAnchor]);
  const displayedDefinitionItems = useMemo(
    () => displayDefinitionItems(definitionsPage),
    [definitionsPage, displayDefinitionItems],
  );
  useEffect(
    () => focusSavedRow(),
    [displayedDefinitionItems, focusSavedRow, savedRowFocusRequest],
  );
  const definitionsLookupFailed =
    tab === "definitions"
      ? definitionRefreshFailure ||
        definitionsInitialReadFailed ||
        (listReadbackVisible && listReadbackFailed)
      : headerFailure !== null;
  const retryHeaderRead = () => {
    if (definitionRefreshFailure) {
      retryDefinitionRefresh();
      return;
    }
    refreshDefinitionRead();
  };
  const headerRefreshing = listQuery.isFetching || definitionRefreshRunning;
  // The latest admitted run per definition, merged from all durable evidence.
  const latestRuns = (definitionsPage?.latestAdmittedRuns ?? {}) as Readonly<
    Record<string, AutomationLatestRunModel>
  >;

  return (
    <div
      className="mf-dashboard mf-automation-workspace"
      onClickCapture={
        listReadbackBlocking
          ? (event) => {
              event.preventDefault();
              event.stopPropagation();
            }
          : undefined
      }
      onKeyDownCapture={
        listReadbackBlocking
          ? (event) => {
              if (
                event.key === "Enter" ||
                event.key === " " ||
                event.key === "Spacebar"
              ) {
                event.preventDefault();
                event.stopPropagation();
              }
            }
          : undefined
      }
    >
      <div className="mf-automation-create-background">
        <AutomationWorkspaceHeader
          tab={tab}
          definitionsPage={definitionsPage}
          definitionsReadSettled={definitionsReadSettled}
          definitionsLookupFailed={definitionsLookupFailed}
          headerFailure={headerFailure}
          headerRefreshing={headerRefreshing}
          onCreate={forms.openCreateDialog}
          onRetryHeader={retryHeaderRead}
          onOpenDefinitions={() => selectedTab("definitions")}
        />
        <ScrollRegion
          className="mf-run-tabs mf-view-tabs"
          axis="x"
          role="navigation"
          label="自动化分区"
        >
          {AUTOMATION_TABS.map((value) => (
            <button
              key={value}
              type="button"
              aria-current={tab === value ? "page" : undefined}
              aria-label={AUTOMATION_TAB_LABELS[value]}
              className="mf-workspace-tab-target"
              data-tab-requested={pendingTab === value ? "" : undefined}
              onClick={() => selectedTab(value)}
            >
              {AUTOMATION_TAB_LABELS[value]}
            </button>
          ))}
        </ScrollRegion>

        <WorkspaceReadRegion
          tabWaiting={showTabWait}
          pending={
            tab === "records"
              ? records.inlinePending
              : viewListQuery.data === undefined &&
                !viewListQuery.isError &&
                !listReadbackVisible &&
                !definitionRefreshFailure
          }
          scope={
            tab === "records"
              ? records.waitScope
              : `automation-definitions|${authGeneration}`
          }
          title={
            tab === "records" ? "正在读取执行记录" : "正在读取自动化任务清单"
          }
          description={
            tab === "records"
              ? "正在读取已受理的自动化执行记录。"
              : "读取当前已发布的自动化任务定义。"
          }
        >
          {tab === "definitions" && (
            <AutomationDefinitionsTab
              definitions={definitions}
              viewListQuery={viewListQuery}
              readback={readback}
              listKey={listKey}
              displayedDefinitionItems={displayedDefinitionItems}
              latestRuns={latestRuns}
              copyAvailable={copyAuthority.available}
              copyUnavailableReason={copyAuthority.unavailableReason}
              onReadFirstPage={() =>
                submitSearch(workspace.definitionState(), true)
              }
              onEdit={forms.openEditDialog}
              onCopy={(definition) =>
                forms.openCopyDialog(definition.document.id)
              }
              onRemove={(definition, entry) => {
                requestRemoval(definition, entry, () => {
                  abandonOpening();
                  if (forms.hasCreateOrEdit)
                    void workspace.navigateBackToList();
                });
              }}
              onRunOnce={(definition) =>
                requestRunOnce(definition, () => {
                  abandonOpening();
                  if (forms.hasCreateOrEdit)
                    void workspace.navigateBackToList();
                })
              }
            />
          )}
          {tab === "records" && records.content}
        </WorkspaceReadRegion>
      </div>

      {forms.cards}
      {removalCardProps !== null && (
        <AutomationRemovalDialog key={removalCardKey} {...removalCardProps} />
      )}
      {runOnceCardProps !== null && (
        <AutomationRunOnceConfirmDialog
          key={runOnceCardKey}
          {...runOnceCardProps}
        />
      )}
      {definitionRebuildFailed && (
        <AutomationReadbackNotice
          title="清单读取失败"
          message="当前任务清单重建失败，已读内容仍保留；请重新读取当前清单。"
          retryLabel="重新读取"
          refreshing={definitionRebuilding}
          onRetry={definitions.retryDefinitionRebuild}
        />
      )}
      {readback.notice}
      {records.notice}
      {successToast !== null && (
        <AutomationSuccessToast
          key={successToast.sequence}
          toast={successToast}
          onClose={closeToast}
        />
      )}
    </div>
  );
}

import { useCallback, useEffect, useState, type RefObject } from "react";
import type { AutomationDefinitionDocumentModel } from "../../../entities/operations/automation";
import { takeDirectCard } from "../../../shared/navigation/direct-card";
import { AutomationCreateDialog } from "./AutomationCreateDialog";
import { AutomationEditDialog } from "./AutomationEditDialog";
import { AutomationCopyDialog } from "./AutomationCopyDialog";
import type { useAutomationWorkspaceFeedback } from "./AutomationSuccessToast";
import {
  readPendingAutomationPublication,
  writePendingAutomationPublication,
} from "./automation-publication-session";
import { clearCopyIntent, readCopySession } from "./automation-copy-session";
import type {
  useAutomationDefinitionReadback,
  ReadBackDefinition,
} from "./use-automation-definition-readback";
import type { useAutomationWorkspaceLocation } from "./use-automation-workspace-location";

interface SaveHandoffMeta {
  readonly matchedMessage?: string;
}

export function useAutomationDefinitionForms({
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
}: {
  readonly token: string | null;
  readonly authGeneration: number;
  readonly principalId: string | null;
  readonly createDialogOpen: boolean;
  readonly editDefinitionId: string | undefined;
  readonly workspace: ReturnType<typeof useAutomationWorkspaceLocation>;
  readonly feedback: ReturnType<typeof useAutomationWorkspaceFeedback>;
  readonly readback: ReturnType<typeof useAutomationDefinitionReadback>;
  readonly copySourceReadbackRef: RefObject<string | null>;
  readonly abandonRunOnce: () => void;
  readonly abandonRemoval: () => void;
}) {
  const { cancelSwitch, location, rememberListReturn, closeDefinitionForm } =
    workspace;
  const { onReceiptPending, showFeedback, showLifecycleFeedback } = feedback;
  const {
    refreshDefinitionRead,
    markDefinitionReadBack,
    handleSaveConfirmed,
    onSaveTimeoutRead,
    onSaveTimedOut,
  } = readback;
  const [copySourceId, setCopySourceId] = useState<string | null>(null);
  const [localCreateOpen, setLocalCreateOpen] = useState(false);
  const [localEditId, setLocalEditId] = useState<string | undefined>(undefined);
  const createOpen = createDialogOpen || localCreateOpen;
  const editOpenId = editDefinitionId ?? localEditId;
  const editDialogOpen = typeof editOpenId === "string" && editOpenId !== "";
  const abandonOpening = useCallback(() => {
    cancelSwitch();
    setLocalCreateOpen(false);
    setLocalEditId(undefined);
    abandonRunOnce();
    setCopySourceId(null);
    abandonRemoval();
  }, [abandonRemoval, abandonRunOnce, cancelSwitch]);

  /* eslint-disable react-hooks/set-state-in-effect -- A one-shot direct URL handoff opens the requested session card once after navigation. */
  useEffect(() => {
    if (location.pathname !== "/operations/automation" || token === null)
      return;
    const payload = takeDirectCard("automation");
    if (payload === null || typeof payload !== "object") return;
    const value = payload as {
      readonly kind?: string;
      readonly definitionId?: string;
      readonly sourceId?: string;
      readonly owner?: string;
    };
    if (value.owner !== undefined && value.owner !== token) return;
    if (value.kind === "new") {
      abandonOpening();
      setLocalCreateOpen(true);
      return;
    }
    if (
      value.kind === "edit" &&
      typeof value.definitionId === "string" &&
      value.definitionId.length > 0
    ) {
      abandonOpening();
      setLocalEditId(value.definitionId);
      return;
    }
    if (
      value.kind === "copy" &&
      typeof value.sourceId === "string" &&
      value.sourceId.length > 0
    ) {
      copySourceReadbackRef.current = value.sourceId;
      abandonOpening();
      setCopySourceId(value.sourceId);
    }
  }, [abandonOpening, copySourceReadbackRef, location.pathname, token]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // A reopen reads only current state. Submission identities from an earlier
  // page are released here; no removal or Run once is read back, replayed or
  // allowed to occupy the next explicit action. Saves keep their own retained
  // commands and the Copy cleanup accepted with them.
  useEffect(() => {
    if (principalId === null || token === null) return;
    for (const scope of ["create", "definition"] as const) {
      if (readPendingAutomationPublication(principalId, scope) !== null)
        writePendingAutomationPublication(principalId, scope, null);
    }
    for (const intent of readCopySession(principalId).pending) {
      clearCopyIntent(principalId, intent.sourceId);
    }
  }, [principalId, token, authGeneration]);

  function openCreateDialog() {
    if (createOpen) return;
    abandonOpening();
    if (readPendingAutomationPublication(principalId, "create") !== null) {
      onReceiptPending();
      return;
    }
    rememberListReturn();
    setLocalEditId(undefined);
    setLocalCreateOpen(true);
  }

  function openEditDialog(definitionId: string) {
    if (editOpenId === definitionId) return;
    abandonOpening();
    if (readPendingAutomationPublication(principalId, "definition") !== null) {
      onReceiptPending();
      return;
    }
    setLocalEditId(definitionId);
  }

  function openCopyDialog(sourceId: string) {
    if (copySourceId === sourceId) return;
    abandonOpening();
    if (createOpen || editDialogOpen) {
      setLocalCreateOpen(false);
      setLocalEditId(undefined);
    }
    if (
      readCopySession(principalId).pending.some(
        (item) => item.sourceId === sourceId,
      )
    ) {
      onReceiptPending();
      return;
    }
    copySourceReadbackRef.current = sourceId;
    setCopySourceId(sourceId);
  }
  function handleCopied(definition: ReadBackDefinition | null) {
    const sourceId = copySourceReadbackRef.current;
    setCopySourceId(null);
    if (definition === null) {
      refreshDefinitionRead();
    } else {
      markDefinitionReadBack(definition, "copy", undefined, sourceId);
    }
  }
  function closeCreateOrEdit() {
    setLocalCreateOpen(false);
    setLocalEditId(undefined);
    closeDefinitionForm(createOpen || typeof editOpenId === "string");
  }

  async function handleCreated(
    definition: AutomationDefinitionDocumentModel | null,
  ) {
    closeCreateOrEdit();
    if (definition === null) refreshDefinitionRead();
    else markDefinitionReadBack(definition, "create");
  }
  async function handleSaved(
    definition: AutomationDefinitionDocumentModel,
    meta?: SaveHandoffMeta,
  ) {
    closeCreateOrEdit();
    markDefinitionReadBack(definition, "edit", meta?.matchedMessage);
  }

  const cards = (
    <>
      {createOpen && (
        <AutomationCreateDialog
          key={token ?? "no-session"}
          onReceiptPending={onReceiptPending}
          onTimeoutRead={onSaveTimeoutRead}
          onTimeout={onSaveTimedOut}
          onFeedback={showFeedback}
          onSaveConfirmed={handleSaveConfirmed}
          onClose={closeCreateOrEdit}
          onCreated={handleCreated}
        />
      )}
      {editDialogOpen && editOpenId !== undefined && (
        <AutomationEditDialog
          key={`${token ?? "no-session"}:${editOpenId}`}
          definitionId={editOpenId}
          onReceiptPending={onReceiptPending}
          onTimeoutRead={onSaveTimeoutRead}
          onTimeout={onSaveTimedOut}
          onFeedback={showFeedback}
          onSubjectRemoved={() =>
            showLifecycleFeedback(
              "未保存：要编辑的任务已被移除。",
              "error",
              true,
            )
          }
          onSaveConfirmed={handleSaveConfirmed}
          onClose={closeCreateOrEdit}
          onSaved={handleSaved}
        />
      )}
      {copySourceId !== null && (
        <AutomationCopyDialog
          key={`${token ?? "no-session"}:${copySourceId}`}
          sourceId={copySourceId}
          onReceiptPending={onReceiptPending}
          onTimeoutRead={onSaveTimeoutRead}
          onTimeout={onSaveTimedOut}
          onFeedback={showFeedback}
          onSubjectRemoved={() =>
            showLifecycleFeedback("未保存：复制源已被移除。", "error", true)
          }
          onSaveConfirmed={handleSaveConfirmed}
          onClose={() => setCopySourceId(null)}
          onCopied={handleCopied}
        />
      )}
    </>
  );
  return {
    abandonOpening,
    hasCreateOrEdit: createOpen || editDialogOpen,
    openCreateDialog,
    openEditDialog,
    openCopyDialog,
    cards,
  };
}

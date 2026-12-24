import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { SystemStorage } from "../../entities/library/system-status";
import {
  editMediaLibrary,
  fetchMediaLibraryEdit,
  saveMediaLibrary,
  type SaveMediaLibraryOptions,
} from "../../shared/api/library-configuration-api";
import { useModalCardExit } from "../../shared/ui/modal-card";
import { AddMediaLibraryDrawer } from "./MediaLibraryConfigCard";
import type { LibrarySaveRecoveryView } from "./library-save-recovery";
import { MEDIA_LIBRARY_LIST_QUERY_KEY } from "./media-library-query";
import {
  describeMediaLibrary,
  mediaLibraryCandidateMatches,
  mediaLibrarySaveFailure,
  mediaLibrarySaveKey,
  type PendingMediaLibrarySave,
} from "./media-library-save";
import { SYSTEM_STATUS_QUERY_KEY } from "./system-status-query";

export function useMediaLibraryEditor({
  token,
  eligibleStorages,
  cancelDirectorySwitch,
  refreshAuthority,
  onPublished,
}: {
  readonly token: string | null;
  readonly eligibleStorages: readonly SystemStorage[];
  readonly cancelDirectorySwitch: () => void;
  readonly refreshAuthority: () => void;
  readonly onPublished: (libraryId: string, bindingChanged: boolean) => void;
}) {
  const queryClient = useQueryClient();
  // This card opens only from the page’s Add and Edit actions.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerInvokerId, setDrawerInvokerId] = useState<string | null>(null);
  const editDrawerInvokerRef = useRef<HTMLElement | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [editTargetId, setEditTargetId] = useState<string | null>(null);
  const [editReading, setEditReading] = useState(false);
  const [editReadError, setEditReadError] = useState<string | null>(null);
  // Fences a late explicit-Edit read after the card was closed or a different
  // intent started: a resolved projection can never reopen it or replace a
  // newer one.
  const editRequestRef = useRef(0);
  const drawerExit = useModalCardExit();
  const [editInitial, setEditInitial] = useState<
    SaveMediaLibraryOptions | undefined
  >();
  const [editStorages, setEditStorages] = useState<
    readonly SystemStorage[] | undefined
  >();
  const [editExpected, setEditExpected] = useState<
    | {
        readonly expectedRevisionId: string;
        readonly expectedVersion: number;
        readonly expectedDigest: string;
      }
    | undefined
  >();
  // Saves whose publication still needs an explicit read, keyed by their exact
  // entry (one Add slot, one per Edit).  An unconfirmed publication survives
  // closing the card, so reopening the same entry resumes the verification
  // instead of losing the submitted candidate, and an unrelated Save never
  // drops it.  A definite conflict is cleared on close because reopening an
  // Edit already reads the exact current projection.
  const [saveRecoveries, setSaveRecoveries] = useState<
    ReadonlyMap<string, PendingMediaLibrarySave>
  >(() => new Map());
  const saveRecoveriesRef =
    useRef<ReadonlyMap<string, PendingMediaLibrarySave>>(saveRecoveries);
  const [verifyReading, setVerifyReading] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifiedNotice, setVerifiedNotice] = useState<string | null>(null);
  const [verified, setVerified] = useState<"published" | "unavailable" | null>(
    null,
  );
  // Fences a verification read that outlives its card/context.
  const verifyRequestRef = useRef(0);
  // The exact binding the operator's Edit form started from, so a published
  // binding change returns to the correct root even after a verification read.
  const editBaselineRef = useRef<{
    readonly storageId: string;
    readonly rootPath: string;
  } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Add drawer open/close keep operator focus recoverable: the invoking control
  // is remembered on open and refocused on close, and a fresh open never
  // carries a prior save error or the disabled-save handoff notice forward.
  const updateSaveRecovery = (
    editing: boolean,
    libraryId: string,
    next: PendingMediaLibrarySave | null,
  ) => {
    const key = mediaLibrarySaveKey(editing, libraryId);
    const current = saveRecoveriesRef.current;
    if ((current.get(key) ?? null) === next) return;
    const map = new Map(current);
    if (next === null) map.delete(key);
    else map.set(key, next);
    saveRecoveriesRef.current = map;
    setSaveRecoveries(map);
  };

  const resetRecoveryPresentation = () => {
    verifyRequestRef.current += 1;
    setVerifyReading(false);
    setVerifyError(null);
    setVerifiedNotice(null);
    setVerified(null);
  };

  const openDrawer = (invokerId: string) => {
    cancelDirectorySwitch();
    editRequestRef.current += 1;
    resetRecoveryPresentation();
    setDrawerInvokerId(invokerId);
    setSaveError(null);
    setSaveNotice(null);
    setEditTargetId(null);
    setEditReading(false);
    setEditReadError(null);
    setEditStorages(undefined);
    setEditExpected(undefined);
    editBaselineRef.current = null;
    // An unconfirmed Add resumes its exact submitted candidate; reopening the
    // Add entry never presents a blank form as if nothing was pending.
    const retained = saveRecoveriesRef.current.get("add") ?? null;
    setEditInitial(retained?.candidate);
    setDrawerOpen(true);
  };
  /** Immediate close: clears intent and returns focus to the invoking control. */
  const closeDrawer = () => {
    editRequestRef.current += 1;
    resetRecoveryPresentation();
    setSaveError(null);
    setEditTargetId(null);
    setEditReading(false);
    setEditReadError(null);
    setEditInitial(undefined);
    setEditStorages(undefined);
    setEditExpected(undefined);
    editBaselineRef.current = null;
    setDrawerOpen(false);
    // An unconfirmed Save stays retained for its verification; a definite
    // conflict is re-read by the next explicit Edit.
    const closingRecovery =
      editTargetId === null
        ? (saveRecoveriesRef.current.get("add") ?? null)
        : (saveRecoveriesRef.current.get(`edit:${editTargetId}`) ?? null);
    if (closingRecovery?.mode === "conflict") {
      updateSaveRecovery(editTargetId !== null, editTargetId ?? "", null);
    }
    if (drawerInvokerId !== null) {
      document.getElementById(drawerInvokerId)?.focus();
    } else {
      editDrawerInvokerRef.current?.focus();
    }
    editDrawerInvokerRef.current = null;
  };
  /** Every close gesture plays the shared card exit before unmounting. */
  const beginDrawerClose = () => drawerExit.beginClose(closeDrawer);
  const applyPublishedLibraryState = (
    model: {
      readonly id: string;
      readonly name: string;
      readonly enabled: boolean;
    },
    candidate: SaveMediaLibraryOptions,
    baseline: {
      readonly storageId: string;
      readonly rootPath: string;
    } | null,
  ) => {
    const bindingChanged =
      baseline !== null &&
      (baseline.storageId !== candidate.storageId ||
        baseline.rootPath !== candidate.rootPath);
    onPublished(model.enabled ? model.id : "", bindingChanged);
    setSaveNotice(
      model.enabled
        ? null
        : `媒体库“${model.name}”已保存，但当前为停用状态：不会出现在媒体库列表中，也无法浏览其中的文件；Storage 中的文件未被改动。可在配置页面启用后再来浏览。`,
    );
    void queryClient.invalidateQueries({
      queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
    });
    void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
  };

  // Page-local Save publishes an Active successor. The result
  // is never auto-retried: an unknown transport outcome leaves the candidate
  // unconfirmed, and only an explicit verification read decides the next step.
  const saveMediaLibraryMutation = useMutation({
    mutationFn: (input: SaveMediaLibraryOptions) =>
      editTargetId !== null &&
      editExpected !== undefined &&
      editTargetId === input.mediaLibraryId
        ? editMediaLibrary(token, { ...input, ...editExpected })
        : saveMediaLibrary(token, input),
    retry: false,
    onSuccess: (result, candidate) => {
      if (!result.ok) {
        const failure = mediaLibrarySaveFailure(
          result.code,
          result.details,
          result.status,
        );
        if (failure.outcome === "definite") {
          setSaveError(failure.message);
        } else {
          setSaveError(null);
          updateSaveRecovery(editTargetId !== null, candidate.mediaLibraryId, {
            mode: failure.outcome,
            message: failure.message,
            candidate,
            editing: editTargetId !== null,
            baseline: editBaselineRef.current,
            storages:
              editTargetId === null ? eligibleStorages : (editStorages ?? []),
          });
        }
        if (failure.refreshAuthoritativeState) {
          void queryClient.invalidateQueries({
            queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
          });
          void queryClient.invalidateQueries({
            queryKey: SYSTEM_STATUS_QUERY_KEY,
          });
        }
        return;
      }
      setSaveError(null);
      const wasEditing = editTargetId !== null;
      updateSaveRecovery(wasEditing, result.model.id, null);
      const editInvoker = editDrawerInvokerRef.current;
      applyPublishedLibraryState(
        result.model,
        candidate,
        editBaselineRef.current,
      );
      // A successful Save also returns through the shared exit; a disabled
      // library focuses the existing enable entry after the card is gone.
      drawerExit.beginClose(() => {
        closeDrawer();
        if (!wasEditing) return;
        requestAnimationFrame(() => {
          if (result.model.enabled && editInvoker?.isConnected) return;
          document.getElementById("mf-media-library-enable-handoff")?.focus();
        });
      });
    },
    onError: (_error, candidate) => {
      setSaveError(null);
      updateSaveRecovery(editTargetId !== null, candidate.mediaLibraryId, {
        mode: "unknown",
        message:
          "响应没有送达或无法解读，候选媒体库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
        candidate,
        editing: editTargetId !== null,
        baseline: editBaselineRef.current,
        storages:
          editTargetId === null ? eligibleStorages : (editStorages ?? []),
      });
      void queryClient.invalidateQueries({
        queryKey: MEDIA_LIBRARY_LIST_QUERY_KEY,
      });
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
    },
  });

  // Explicit verification of one Save: read the same exact Active projection an
  // Edit uses, then state only what that read proves.  It never resends Save,
  // never replaces the retained candidate and never asserts that "current value
  // is equal" proves the original command's history.
  const verifySaveRecovery = async () => {
    const recovery =
      editTargetId === null
        ? (saveRecoveriesRef.current.get("add") ?? null)
        : (saveRecoveriesRef.current.get(`edit:${editTargetId}`) ?? null);
    if (recovery === null || verifyReading) return;
    const requestId = ++verifyRequestRef.current;
    const key = mediaLibrarySaveKey(
      recovery.editing,
      recovery.candidate.mediaLibraryId,
    );
    setVerifyReading(true);
    setVerifyError(null);
    const result = await fetchMediaLibraryEdit(
      token,
      recovery.candidate.mediaLibraryId,
    );
    if (verifyRequestRef.current !== requestId) return;
    if (saveRecoveriesRef.current.get(key) !== recovery) return;
    setVerifyReading(false);
    if (!result.ok) {
      if (result.code === "media_library_not_found") {
        updateSaveRecovery(
          recovery.editing,
          recovery.candidate.mediaLibraryId,
          null,
        );
        if (recovery.editing) {
          setVerifiedNotice(
            "已核对：该媒体库不在当前 Active 中；你的输入已保留。请关闭卡片并刷新媒体库列表。",
          );
          setVerified("unavailable");
          return;
        }
        setVerifiedNotice(
          "已核对：当前 Active 中没有该媒体库 ID。你的输入已保留，可明确再次保存。",
        );
        return;
      }
      setVerifyError(
        "无法核对当前配置：读取未成功，本次保存结果仍未确认。你的输入和待核对状态已保留，请稍后再次核对。",
      );
      return;
    }
    const current = result.model.library;
    if (mediaLibraryCandidateMatches(recovery.candidate, current)) {
      updateSaveRecovery(
        recovery.editing,
        recovery.candidate.mediaLibraryId,
        null,
      );
      setVerifiedNotice(
        `已核对：当前 Active 中的媒体库已是本次提交的配置（${describeMediaLibrary(current, result.model.storages)}）。${recovery.mode === "unknown" ? "原请求结果仍未确认。" : ""}当前配置无需再次保存；关闭卡片即可继续。`,
      );
      setVerified("published");
      applyPublishedLibraryState(
        {
          id: current.mediaLibraryId,
          name: current.name,
          enabled: current.enabled,
        },
        recovery.candidate,
        recovery.baseline,
      );
      return;
    }
    updateSaveRecovery(
      recovery.editing,
      recovery.candidate.mediaLibraryId,
      null,
    );
    setVerifiedNotice(
      `已核对当前 Active：${describeMediaLibrary(current, result.model.storages)}。它与本次提交不同；你的输入已保留。如要继续，请明确保存：它会以刚核对到的 Active 版本为基准。`,
    );
    if (recovery.editing) {
      setEditExpected({
        expectedRevisionId: result.model.activeRevisionId,
        expectedVersion: result.model.activeVersion,
        expectedDigest: result.model.activeDigest,
      });
    }
  };

  const openMediaLibraryEdit = async (id: string) => {
    cancelDirectorySwitch();
    const requestId = ++editRequestRef.current;
    editDrawerInvokerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setDrawerInvokerId(null);
    resetRecoveryPresentation();
    setSaveError(null);
    setSaveNotice(null);
    setEditTargetId(id);
    setEditReadError(null);
    setEditInitial(undefined);
    setEditStorages(undefined);
    setEditExpected(undefined);
    editBaselineRef.current = null;
    setDrawerOpen(true);
    const retained = saveRecoveriesRef.current.get(`edit:${id}`) ?? null;
    if (retained !== null) {
      // Resume the retained submission itself: the exact candidate and its
      // Storage options reappear, no projection read re-seeds the form and no
      // Save is resent.
      setEditReading(false);
      setEditInitial(retained.candidate);
      setEditStorages(retained.storages);
      editBaselineRef.current = retained.baseline;
      return;
    }
    setEditReading(true);
    const result = await fetchMediaLibraryEdit(token, id);
    if (editRequestRef.current !== requestId) return;
    setEditReading(false);
    if (!result.ok) {
      setEditReadError(
        result.code === "transport_unavailable"
          ? "无法读取媒体库编辑信息，结果未知且未自动重试。没有提交任何更改。请重新读取；若仍失败，请检查连接并刷新 Active 状态。"
          : "无法读取媒体库编辑信息，未执行任何更改。请重新读取；若仍失败，请刷新 Active 状态、确认权限和媒体库状态。",
      );
      return;
    }
    if (
      !result.model.storages.some(
        (storage) => storage.id === result.model.library.storageId,
      )
    ) {
      setEditReadError(
        "当前 Active 媒体库绑定的 Storage 无法在编辑表单中表示，未执行任何更改。请刷新或修复 Active 配置后重新读取。",
      );
      return;
    }
    setEditInitial(result.model.library);
    setEditStorages(result.model.storages);
    editBaselineRef.current = {
      storageId: result.model.library.storageId,
      rootPath: result.model.library.rootPath,
    };
    setEditExpected({
      expectedRevisionId: result.model.activeRevisionId,
      expectedVersion: result.model.activeVersion,
      expectedDigest: result.model.activeDigest,
    });
  };

  // Only the Save that belongs to this card's exact target is presented; an
  // unconfirmed Save for another library stays retained without blocking this
  // entry.
  const cardSaveRecovery =
    editTargetId === null
      ? (saveRecoveries.get("add") ?? null)
      : (saveRecoveries.get(`edit:${editTargetId}`) ?? null);
  const cardRecovery: LibrarySaveRecoveryView | null =
    cardSaveRecovery === null
      ? null
      : { mode: cardSaveRecovery.mode, message: cardSaveRecovery.message };

  const editorDialog = drawerOpen ? (
    <AddMediaLibraryDrawer
      key={editTargetId ?? "new"}
      open
      storages={editTargetId === null ? eligibleStorages : (editStorages ?? [])}
      onClose={beginDrawerClose}
      onClosed={closeDrawer}
      onSave={(candidate) => {
        setSaveError(null);
        resetRecoveryPresentation();
        saveMediaLibraryMutation.mutate(candidate);
      }}
      saving={saveMediaLibraryMutation.isPending}
      saveError={saveError}
      initial={editInitial}
      editing={editTargetId !== null}
      closing={drawerExit.closing}
      reading={editReading}
      readError={editReadError}
      onRetryRead={
        editTargetId === null
          ? undefined
          : () => void openMediaLibraryEdit(editTargetId)
      }
      onRefreshAuthority={refreshAuthority}
      recovery={cardRecovery}
      verifying={verifyReading}
      verifyError={verifyError}
      onVerify={() => void verifySaveRecovery()}
      verified={verified}
      verifiedNotice={verifiedNotice}
    />
  ) : null;
  return {
    openDrawer,
    openMediaLibraryEdit,
    saveNotice,
    dismissSaveNotice: () => setSaveNotice(null),
    editorDialog,
  };
}

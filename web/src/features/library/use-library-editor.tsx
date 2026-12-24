import { useRef, useState, type ComponentType } from "react";
import {
  useMutation,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { SystemStorage } from "../../entities/library/system-status";
import type {
  ApiMutationFailureDetails,
  ApiMutationResult,
} from "../../shared/api/api-mutation";
import {
  editMediaLibrary,
  editResourceLibrary,
  fetchMediaLibraryEdit,
  fetchResourceLibraryEdit,
  saveMediaLibrary,
  saveResourceLibrary,
  type LibraryEditProjection,
  type SaveMediaLibraryOptions,
  type SaveResourceLibraryOptions,
} from "../../shared/api/library-configuration-api";
import { useModalCardExit } from "../../shared/ui/modal-card";
import {
  AddMediaLibraryDrawer,
  AddResourceLibraryDrawer,
  type LibraryConfigCardProps,
} from "./LibraryConfigCard";
import type {
  LibrarySaveOutcome,
  LibrarySaveRecoveryView,
} from "./library-save-recovery";
import { MEDIA_LIBRARY_LIST_QUERY_KEY } from "./media-library-query";
import {
  describeMediaLibrary,
  mediaLibraryCandidateMatches,
  mediaLibrarySaveFailure,
} from "./media-library-save";
import {
  describeResourceLibrary,
  resourceLibraryCandidateMatches,
  resourceLibrarySaveFailure,
} from "./resource-library-save";
import { STORAGE_FILES_QUERY_KEY } from "./storage-files-query";
import { SYSTEM_STATUS_QUERY_KEY } from "./system-status-query";

interface LibraryBinding {
  readonly storageId: string;
  readonly rootPath: string;
}

interface LibraryValues {
  readonly storageId: string;
  readonly name: string;
  readonly enabled: boolean;
}

interface PublishedLibrary {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
}

interface ExpectedRevision {
  readonly expectedRevisionId: string;
  readonly expectedVersion: number;
  readonly expectedDigest: string;
}

interface PendingLibrarySave<Candidate> extends LibrarySaveRecoveryView {
  readonly candidate: Candidate;
  readonly editing: boolean;
  /** The binding the Edit form started from; null for an Add. */
  readonly baseline: LibraryBinding | null;
  readonly storages: readonly SystemStorage[];
}

interface LibraryEditorOptions {
  readonly token: string | null;
  readonly eligibleStorages: readonly SystemStorage[];
  readonly cancelDirectorySwitch: () => void;
  readonly refreshAuthority: () => void;
  readonly onPublished: (libraryId: string, bindingChanged: boolean) => void;
}

interface LibraryEditorAdapter<Candidate> {
  readonly kind: "media" | "resource";
  readonly label: string;
  readonly browseLabel: string;
  readonly queryKeys: readonly QueryKey[];
  readonly Drawer: ComponentType<LibraryConfigCardProps<Candidate>>;
  readonly id: (candidate: Candidate) => string;
  readonly rootPath: (candidate: Candidate) => string;
  readonly fetchEdit: (
    token: string | null,
    id: string,
  ) => Promise<ApiMutationResult<LibraryEditProjection<Candidate>>>;
  readonly save: (
    token: string | null,
    candidate: Candidate,
  ) => Promise<ApiMutationResult<PublishedLibrary>>;
  readonly edit: (
    token: string | null,
    candidate: Candidate & ExpectedRevision,
  ) => Promise<ApiMutationResult<PublishedLibrary>>;
  readonly saveFailure: (
    code: string,
    details?: ApiMutationFailureDetails,
    status?: number,
  ) => {
    readonly message: string;
    readonly refreshAuthoritativeState: boolean;
    readonly outcome: LibrarySaveOutcome;
  };
  readonly matches: (candidate: Candidate, current: Candidate) => boolean;
  readonly describe: (
    library: Candidate,
    storages: readonly SystemStorage[],
  ) => string;
}

const mediaLibraryEditor: LibraryEditorAdapter<SaveMediaLibraryOptions> = {
  kind: "media",
  label: "媒体库",
  browseLabel: "媒体库",
  queryKeys: [MEDIA_LIBRARY_LIST_QUERY_KEY, SYSTEM_STATUS_QUERY_KEY],
  Drawer: AddMediaLibraryDrawer,
  id: (library) => library.mediaLibraryId,
  rootPath: (library) => library.rootPath,
  fetchEdit: fetchMediaLibraryEdit,
  save: saveMediaLibrary,
  edit: editMediaLibrary,
  saveFailure: mediaLibrarySaveFailure,
  matches: mediaLibraryCandidateMatches,
  describe: describeMediaLibrary,
};

const resourceLibraryEditor: LibraryEditorAdapter<SaveResourceLibraryOptions> =
  {
    kind: "resource",
    label: "资源库",
    browseLabel: "文件",
    queryKeys: [SYSTEM_STATUS_QUERY_KEY, [STORAGE_FILES_QUERY_KEY]],
    Drawer: AddResourceLibraryDrawer,
    id: (library) => library.resourceLibraryId,
    rootPath: (library) => library.storagePath,
    fetchEdit: fetchResourceLibraryEdit,
    save: saveResourceLibrary,
    edit: editResourceLibrary,
    saveFailure: resourceLibrarySaveFailure,
    matches: resourceLibraryCandidateMatches,
    describe: describeResourceLibrary,
  };

export function useMediaLibraryEditor(options: LibraryEditorOptions) {
  return useLibraryEditor(options, mediaLibraryEditor);
}

export function useResourceLibraryEditor(options: LibraryEditorOptions) {
  return useLibraryEditor(options, resourceLibraryEditor);
}

function useLibraryEditor<Candidate extends LibraryValues>(
  {
    token,
    eligibleStorages,
    cancelDirectorySwitch,
    refreshAuthority,
    onPublished,
  }: LibraryEditorOptions,
  adapter: LibraryEditorAdapter<Candidate>,
) {
  const { kind, label, browseLabel, Drawer } = adapter;
  const queryClient = useQueryClient();
  // Only an explicit Add or Edit opens the card.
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
  const [editInitial, setEditInitial] = useState<Candidate>();
  const [editStorages, setEditStorages] = useState<
    readonly SystemStorage[] | undefined
  >();
  const [editExpected, setEditExpected] = useState<ExpectedRevision>();
  // Saves whose publication still needs an explicit read, keyed by their exact
  // entry (one Add slot, one per Edit).  An unconfirmed publication survives
  // closing the card, so reopening the same entry resumes the verification
  // instead of losing the submitted candidate, and an unrelated Save never
  // drops it.  A definite conflict is cleared on close because reopening an
  // Edit already reads the exact current projection.
  const [saveRecoveries, setSaveRecoveries] = useState<
    ReadonlyMap<string | null, PendingLibrarySave<Candidate>>
  >(() => new Map());
  const saveRecoveriesRef =
    useRef<ReadonlyMap<string | null, PendingLibrarySave<Candidate>>>(
      saveRecoveries,
    );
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
  const editBaselineRef = useRef<LibraryBinding | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Add drawer open/close keep operator focus recoverable: the invoking control
  // is remembered on open and refocused on close, and a fresh open never
  // carries a prior save error or the disabled-save handoff notice forward.
  const updateSaveRecovery = (
    libraryId: string | null,
    next: PendingLibrarySave<Candidate> | null,
  ) => {
    const current = saveRecoveriesRef.current;
    if ((current.get(libraryId) ?? null) === next) return;
    const map = new Map(current);
    if (next === null) map.delete(libraryId);
    else map.set(libraryId, next);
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
    const retained = saveRecoveriesRef.current.get(null) ?? null;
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
    if (saveRecoveriesRef.current.get(editTargetId)?.mode === "conflict") {
      updateSaveRecovery(editTargetId, null);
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
  const invalidateLibraryReads = () => {
    for (const queryKey of adapter.queryKeys) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  const applyPublishedLibraryState = (
    model: PublishedLibrary,
    candidate: Candidate,
    baseline: LibraryBinding | null,
  ) => {
    const bindingChanged =
      baseline !== null &&
      (baseline.storageId !== candidate.storageId ||
        baseline.rootPath !== adapter.rootPath(candidate));
    onPublished(model.enabled ? model.id : "", bindingChanged);
    setSaveNotice(
      model.enabled
        ? null
        : `${label}“${model.name}”已保存，但当前为停用状态：不会出现在${browseLabel}列表中，也无法浏览其中的文件；Storage 中的文件未被改动。可在配置页面启用后再来浏览。`,
    );
    invalidateLibraryReads();
  };

  const retainSaveForVerification = (
    candidate: Candidate,
    mode: LibrarySaveRecoveryView["mode"],
    message: string,
  ) => {
    const editing = editTargetId !== null;
    setSaveError(null);
    updateSaveRecovery(editing ? adapter.id(candidate) : null, {
      mode,
      message,
      candidate,
      editing,
      baseline: editBaselineRef.current,
      storages: editing ? (editStorages ?? []) : eligibleStorages,
    });
  };

  // Page-local Save publishes an Active successor. The result
  // is never auto-retried: an unknown transport outcome leaves the candidate
  // unconfirmed, and only an explicit verification read decides the next step.
  const saveMutation = useMutation({
    mutationFn: (input: Candidate) =>
      editTargetId !== null &&
      editExpected !== undefined &&
      editTargetId === adapter.id(input)
        ? adapter.edit(token, { ...input, ...editExpected })
        : adapter.save(token, input),
    retry: false,
    onSuccess: (result, candidate) => {
      if (!result.ok) {
        const failure = adapter.saveFailure(
          result.code,
          result.details,
          result.status,
        );
        if (failure.outcome === "definite") {
          setSaveError(failure.message);
        } else {
          retainSaveForVerification(
            candidate,
            failure.outcome,
            failure.message,
          );
        }
        if (failure.refreshAuthoritativeState) invalidateLibraryReads();
        return;
      }
      setSaveError(null);
      const wasEditing = editTargetId !== null;
      updateSaveRecovery(wasEditing ? result.model.id : null, null);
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
          document.getElementById(`mf-${kind}-library-enable-handoff`)?.focus();
        });
      });
    },
    onError: (_error, candidate) => {
      retainSaveForVerification(
        candidate,
        "unknown",
        adapter.saveFailure("transport_unavailable").message,
      );
      invalidateLibraryReads();
    },
  });

  // Explicit verification of one Save: read the same exact Active projection an
  // Edit uses, then state only what that read proves.  It never resends Save,
  // never replaces the retained candidate and never asserts that "current value
  // is equal" proves the original command's history.
  const verifySaveRecovery = async () => {
    const recovery = saveRecoveriesRef.current.get(editTargetId);
    if (recovery === undefined || verifyReading) return;
    const requestId = ++verifyRequestRef.current;
    const libraryId = adapter.id(recovery.candidate);
    setVerifyReading(true);
    setVerifyError(null);
    const result = await adapter.fetchEdit(token, libraryId);
    if (verifyRequestRef.current !== requestId) return;
    if (saveRecoveriesRef.current.get(editTargetId) !== recovery) return;
    setVerifyReading(false);
    if (!result.ok) {
      if (result.code === `${kind}_library_not_found`) {
        updateSaveRecovery(editTargetId, null);
        if (recovery.editing) {
          setVerifiedNotice(
            `已核对：该${label}不在当前 Active 中；你的输入已保留。请关闭卡片并刷新${label}列表。`,
          );
          setVerified("unavailable");
          return;
        }
        setVerifiedNotice(
          `已核对：当前 Active 中没有该${label} ID。你的输入已保留，可明确再次保存。`,
        );
        return;
      }
      setVerifyError(
        "无法核对当前配置：读取未成功，本次保存结果仍未确认。你的输入和待核对状态已保留，请稍后再次核对。",
      );
      return;
    }
    const current = result.model.library;
    if (adapter.matches(recovery.candidate, current)) {
      updateSaveRecovery(editTargetId, null);
      setVerifiedNotice(
        `已核对：当前 Active 中的${label}已是本次提交的配置（${adapter.describe(current, result.model.storages)}）。${recovery.mode === "unknown" ? "原请求结果仍未确认。" : ""}当前配置无需再次保存；关闭卡片即可继续。`,
      );
      setVerified("published");
      applyPublishedLibraryState(
        {
          id: adapter.id(current),
          name: current.name,
          enabled: current.enabled,
        },
        recovery.candidate,
        recovery.baseline,
      );
      return;
    }
    updateSaveRecovery(editTargetId, null);
    setVerifiedNotice(
      `已核对当前 Active：${adapter.describe(current, result.model.storages)}。它与本次提交不同；你的输入已保留。如要继续，请明确保存：它会以刚核对到的 Active 版本为基准。`,
    );
    if (recovery.editing) {
      setEditExpected({
        expectedRevisionId: result.model.activeRevisionId,
        expectedVersion: result.model.activeVersion,
        expectedDigest: result.model.activeDigest,
      });
    }
  };

  const openEdit = async (id: string) => {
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
    const retained = saveRecoveriesRef.current.get(id) ?? null;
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
    const result = await adapter.fetchEdit(token, id);
    if (editRequestRef.current !== requestId) return;
    setEditReading(false);
    if (!result.ok) {
      setEditReadError(
        result.code === "transport_unavailable"
          ? `无法读取${label}编辑信息，结果未知且未自动重试。没有提交任何更改。请重新读取；若仍失败，请检查连接并刷新 Active 状态。`
          : `无法读取${label}编辑信息，未执行任何更改。请重新读取；若仍失败，请刷新 Active 状态、确认权限和${label}状态。`,
      );
      return;
    }
    if (
      !result.model.storages.some(
        (storage) => storage.id === result.model.library.storageId,
      )
    ) {
      setEditReadError(
        `当前 Active ${label}绑定的 Storage 无法在编辑表单中表示，未执行任何更改。请刷新或修复 Active 配置后重新读取。`,
      );
      return;
    }
    setEditInitial(result.model.library);
    setEditStorages(result.model.storages);
    editBaselineRef.current = {
      storageId: result.model.library.storageId,
      rootPath: adapter.rootPath(result.model.library),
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
  const cardSaveRecovery = saveRecoveries.get(editTargetId) ?? null;
  const cardRecovery: LibrarySaveRecoveryView | null =
    cardSaveRecovery === null
      ? null
      : { mode: cardSaveRecovery.mode, message: cardSaveRecovery.message };

  const editorDialog = drawerOpen ? (
    <Drawer
      key={editTargetId ?? "new"}
      open
      storages={editTargetId === null ? eligibleStorages : (editStorages ?? [])}
      onClose={beginDrawerClose}
      onClosed={closeDrawer}
      onSave={(candidate) => {
        setSaveError(null);
        resetRecoveryPresentation();
        saveMutation.mutate(candidate);
      }}
      saving={saveMutation.isPending}
      saveError={saveError}
      initial={editInitial}
      editing={editTargetId !== null}
      closing={drawerExit.closing}
      reading={editReading}
      readError={editReadError}
      onRetryRead={
        editTargetId === null ? undefined : () => void openEdit(editTargetId)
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
    openEdit,
    saveNotice,
    dismissSaveNotice: () => setSaveNotice(null),
    editorDialog,
  };
}

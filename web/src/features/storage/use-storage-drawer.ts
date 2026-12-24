import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import type {
  StorageFieldValue,
  StorageFormModel,
  StorageFormValues,
  StorageSaveCandidate,
} from "../../entities/storage/storage-form";
import { ApiReadError } from "../../shared/api/api-errors";
import { authStore } from "../../shared/api/auth-store";
import { newRequestId } from "../../shared/api/request-id";
import {
  fetchStorageAuthority,
  fetchStorageEdit,
  type StorageSaveAuthority,
  type StorageSubmissionReceipt,
} from "../../shared/api/storage-configuration-api";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import type { CardOpeningViewPhase } from "../../shared/ui/CardOpening";
import { startCardOpening } from "../../shared/ui/card-opening";
import { sameFormValue } from "../../shared/ui/form-values";
import {
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
} from "../../shared/ui/modal-card";
import {
  addStorageContent,
  copyStorageContent,
  type StorageDrawerContent,
  type StorageEditCard,
  type StorageSaveNotice,
} from "./StorageEditDrawer";
import { projectionAuthority } from "./storage-configuration-authority";
import {
  readStorageDrawer,
  StorageOpeningFailure,
} from "./storage-drawer-opening";
import {
  STORAGE_FORM_TIMEOUT,
  storageSaveFailure,
  waitForStorageForm,
  type StorageCommandSignIn,
} from "./storage-form-feedback";
import type { ShowWorkspaceToast as ShowStorageToast } from "../../shared/ui/workspace-toast";
import type {
  RetainedStoragePage,
  StorageRowItem,
  useStorageInventory,
} from "./use-storage-inventory";
import type { StorageCommandReadback } from "./use-storage-inventory-readback";

type StorageDrawerIntent =
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly storageId: string }
  | { readonly kind: "copy"; readonly item: StorageRowItem };

type StorageDrawerState = {
  readonly open: boolean;
  readonly editing: boolean;
  readonly copying: boolean;
  readonly subject: StorageFormModel | null;
  readonly storageId: string | null;
  /** The exact list entry this opening was invoked from. */
  readonly invokerId: string;
  readonly requestId: number;
  readonly content: StorageDrawerContent;
  readonly originalOptions: Readonly<Record<string, StorageFieldValue>> | null;
  readonly expected: {
    readonly expectedRevisionId: string;
    readonly expectedVersion: number;
    readonly expectedDigest: string;
  } | null;
  readonly restoredValues?: StorageFormValues;
};

let formLoginRecovery: {
  principal: string;
  drawer: StorageDrawerState;
  values: StorageFormValues;
  candidate: StorageSaveCandidate;
} | null = null;
registerPrincipalSessionDataCleaner(() => {
  formLoginRecovery = null;
});

function sameStorageSubject(
  opened: StorageFormModel | null,
  fresh: StorageFormModel,
) {
  return (
    opened !== null &&
    (opened.storageDigest !== undefined && fresh.storageDigest !== undefined
      ? opened.storageDigest === fresh.storageDigest
      : sameFormValue(opened.values, fresh.values) &&
        sameFormValue(opened.unexposedOptions, fresh.unexposedOptions))
  );
}

export function useStorageDrawer(
  token: string | null,
  {
    inventory,
    captureInventoryPage,
    refetchInventory,
  }: Pick<
    ReturnType<typeof useStorageInventory>,
    "inventory" | "captureInventoryPage" | "refetchInventory"
  >,
  { beginStorageReadback, markReadbackExitComplete }: StorageCommandReadback,
  showStorageToast: ShowStorageToast,
  { returnToSignIn, expiredSignIn }: StorageCommandSignIn,
) {
  // A prepared form and the exact Active it can save against open together.
  const [drawer, setDrawer] = useState<StorageDrawerState>({
    open: false,
    editing: false,
    copying: false,
    subject: null,
    storageId: null,
    invokerId: "mf-add-storage-button",
    requestId: 0,
    content: addStorageContent("local"),
    originalOptions: null,
    expected: null,
  });
  const drawerRequestRef = useRef(0);
  // One exact opening for the Add/Edit/Copy form: the compact loading card,
  // its settled content, its failure and its timeout share this state, and a
  // late answer for a closed, left or replaced intent never rewrites it.
  const [drawerOpening, setDrawerOpening] = useState<{
    readonly sequence: number;
    readonly entryId: string;
    readonly principalId: string | null;
    readonly phase: "reading" | "loading" | "ready" | "failed" | "timeout";
    readonly shown: boolean;
    readonly timeout: boolean;
    readonly failureDetail: string | null;
    readonly missing: boolean;
  } | null>(null);
  const drawerOpeningSequenceRef = useRef(0);
  const drawerOpeningCancelRef = useRef<(() => void) | null>(null);
  const abandonDrawerPreflight = useCallback(() => {
    drawerOpeningCancelRef.current?.();
    drawerOpeningCancelRef.current = null;
    setDrawerOpening((current) => {
      // Only an opening that has not presented its form can still be
      // abandoned here. A settled form owns its own dirty/close lifecycle.
      if (current === null || current.phase !== "reading") return current;
      drawerRequestRef.current += 1;
      return null;
    });
  }, []);
  useEffect(() => abandonDrawerPreflight, [token, abandonDrawerPreflight]);
  const [savePresentation, setSavePresentation] = useState<{
    readonly retainedPage: RetainedStoragePage | null;
    readonly subjectRemoved: boolean;
  } | null>(null);
  // The pre-command list stays in place from the receipt until the card exit
  // takes over; the readback may land during that window.
  const [saveHoldPage, setSaveHoldPage] = useState<RetainedStoragePage | null>(
    null,
  );
  const saveHoldPageRef = useRef<RetainedStoragePage | null>(null);
  const confirmedSaveExit = savePresentation !== null;
  const lastCandidateRef = useRef<StorageSaveCandidate | null>(null);
  const [savingDrawer, setSavingDrawer] = useState(false);
  const [saveProgress, setSaveProgress] = useState(false);
  const saveWaiting = useRef<(() => void) | null>(null);
  const saveExitNotice = useRef<{
    generation: number;
    message: string;
    warning: boolean;
    timeout: boolean;
    afterExit?: () => void;
  } | null>(null);
  const authorityReadRef = useRef(0);
  useLayoutEffect(
    () => () => {
      saveWaiting.current?.();
      saveWaiting.current = null;
      saveExitNotice.current = null;
      authorityReadRef.current += 1;
    },
    [token],
  );
  const [saveError, setSaveError] = useState<string | StorageSaveNotice | null>(
    null,
  );
  const [authorityRefreshRequired, setAuthorityRefreshRequired] =
    useState(false);
  useEffect(() => {
    if (token === null || formLoginRecovery === null) return;
    const recovery = formLoginRecovery;
    if (token !== recovery.principal) {
      formLoginRecovery = null;
      return;
    }
    if (!inventory?.available || !inventory.canManage) return;
    formLoginRecovery = null;
    const requestId = ++drawerRequestRef.current;
    lastCandidateRef.current = recovery.candidate;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Restore the one-shot draft after the signed-in inventory resolves.
    setAuthorityRefreshRequired(true);
    setSaveError("登录已恢复。请先核对当前配置，再保存保留的输入。");
    setDrawer({
      ...recovery.drawer,
      requestId,
      restoredValues: recovery.values,
    });
    setDrawerOpening({
      sequence: ++drawerOpeningSequenceRef.current,
      entryId: recovery.drawer.invokerId,
      principalId: token,
      phase: "ready",
      shown: false,
      timeout: false,
      failureDetail: null,
      missing: false,
    });
  }, [token, inventory]);
  const saveExitPage = savePresentation?.retainedPage;
  const heldSavePage =
    (saveExitPage ?? saveHoldPage)?.principalId === token
      ? (saveExitPage ?? saveHoldPage)
      : null;

  const editExit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const drawerOpeningPhase: CardOpeningViewPhase | "ready" | "reading" =
    drawer.open ? "ready" : (drawerOpening?.phase ?? "reading");
  const drawerOpeningKind: "add" | "edit" | "copy" = drawer.open
    ? drawer.editing
      ? "edit"
      : drawer.copying
        ? "copy"
        : "add"
    : drawerOpening === null
      ? "add"
      : drawerOpening.entryId === "mf-add-storage-button"
        ? "add"
        : drawerOpening.entryId.startsWith("mf-edit-storage-")
          ? "edit"
          : "copy";

  const openDrawer = useCallback(
    (intent: StorageDrawerIntent, beforeOpen: () => void) => {
      const editing = intent.kind === "edit";
      const copying = intent.kind === "copy";
      const storageId = editing
        ? intent.storageId
        : copying
          ? intent.item.id
          : null;
      const invokerId = editing
        ? `mf-edit-storage-${storageId}`
        : copying
          ? `mf-copy-storage-${storageId}`
          : "mf-add-storage-button";
      const pending = drawerOpening;
      if (
        pending !== null &&
        pending.entryId === invokerId &&
        pending.principalId === token &&
        (pending.phase === "reading" || pending.phase === "loading")
      ) {
        // A repeated click on the same pending entry keeps one deadline.
        return;
      }
      drawerOpeningCancelRef.current?.();
      beforeOpen();
      const sequence = ++drawerOpeningSequenceRef.current;
      const requestId = ++drawerRequestRef.current;
      setDrawerOpening({
        sequence,
        entryId: invokerId,
        principalId: token,
        phase: "reading",
        shown: false,
        timeout: false,
        failureDetail: null,
        missing: false,
      });
      const current = () => drawerRequestRef.current === requestId;

      const showForm = (
        content: StorageDrawerContent,
        expected: StorageSaveAuthority,
        source: StorageFormModel | null = null,
      ) => {
        if (!current()) return;
        // The card is the live form now. Its opening record stays at `ready`
        // so the same card keeps the handoff classes until it closes.
        setDrawerOpening((opening) =>
          opening === null || opening.sequence !== sequence
            ? opening
            : { ...opening, phase: "ready" },
        );
        setSaveError(null);
        setAuthorityRefreshRequired(false);
        setDrawer({
          open: true,
          editing,
          copying,
          subject: source,
          storageId,
          invokerId,
          requestId,
          content,
          originalOptions: source?.values.options ?? null,
          expected,
        });
      };
      const opening = startCardOpening(
        (signal) => readStorageDrawer(token, storageId, editing, signal),
        () => {
          if (!current()) return;
          setDrawerOpening((state) =>
            state === null || state.sequence !== sequence
              ? state
              : { ...state, phase: "loading", shown: true },
          );
        },
        (outcome) => {
          // A close gesture increments the request, so an answer that reaches
          // its reveal after the operator asked to leave never turns this
          // compact card into a form or a later stage.
          if (!current()) return;
          if (outcome.kind === "ready") {
            const value = outcome.value;
            showForm(value.content, value.expected, value.source);
            return;
          }
          if (
            outcome.kind === "failed" &&
            outcome.error instanceof ApiReadError &&
            outcome.error.category === "unauthorized"
          ) {
            expiredSignIn({
              nextAction: "请重新登录后从存储清单重新打开。",
            });
            return;
          }
          const failure =
            outcome.kind === "failed" &&
            outcome.error instanceof StorageOpeningFailure
              ? outcome.error
              : null;
          setDrawerOpening((state) =>
            state === null || state.sequence !== sequence
              ? state
              : outcome.kind === "timeout"
                ? {
                    ...state,
                    phase: "timeout",
                    shown: true,
                    timeout: true,
                    failureDetail: null,
                    missing: false,
                  }
                : {
                    ...state,
                    phase: "failed",
                    shown: outcome.shown,
                    failureDetail: failure?.detail ?? null,
                    missing: failure?.missing === true,
                  },
          );
        },
      );
      drawerOpeningCancelRef.current = opening.cancel;
    },
    [drawerOpening, expiredSignIn, token],
  );

  const closeDrawer = useCallback(() => {
    drawerOpeningCancelRef.current?.();
    drawerOpeningCancelRef.current = null;
    saveWaiting.current?.();
    saveWaiting.current = null;
    drawerRequestRef.current += 1;
    setSavePresentation(null);
    setDrawer((current) => ({
      ...current,
      open: false,
      restoredValues: undefined,
    }));
    setDrawerOpening(null);
    saveHoldPageRef.current = null;
    setSaveHoldPage(null);
    setSavingDrawer(false);
    setSaveProgress(false);
    setSaveError(null);
    setAuthorityRefreshRequired(false);
    const notice = saveExitNotice.current;
    saveExitNotice.current = null;
    if (notice !== null && notice.generation === authStore.getGeneration()) {
      showStorageToast(notice.message, notice.warning, notice.timeout);
      notice.afterExit?.();
    }
    markReadbackExitComplete();
  }, [markReadbackExitComplete, showStorageToast]);

  const beginDrawerExit = useCallback(() => {
    drawerOpeningCancelRef.current?.();
    drawerOpeningCancelRef.current = null;
    drawerRequestRef.current += 1;
    editExit.beginClose(closeDrawer);
  }, [editExit, closeDrawer]);

  const rereadSaveAuthority = useCallback(async () => {
    const verificationId = ++authorityReadRef.current;
    const generation = authStore.getGeneration();
    const stillCurrent = () =>
      authorityReadRef.current === verificationId &&
      drawerRequestRef.current === drawer.requestId &&
      authStore.getGeneration() === generation;
    const targetId = lastCandidateRef.current?.storageId;
    const [authority, source, target] = await Promise.all([
      fetchStorageAuthority(token),
      drawer.storageId === null
        ? null
        : fetchStorageEdit(token, drawer.storageId),
      drawer.editing || !targetId ? null : fetchStorageEdit(token, targetId),
    ]);
    if (!stillCurrent()) return;
    if (!authority.ok) {
      setSaveError(
        "无法读取当前状态；请在系统设置中确认配置可用，再重新读取。",
      );
      return;
    }
    const missing = (code: string) =>
      code === "storage_not_found" || code === "not_found";
    if (source && !source.ok) {
      setSaveError(
        missing(source.code)
          ? (drawer.copying
              ? "复制源已不在当前配置中。"
              : "要编辑的存储已不在当前配置中。") + "请关闭后从清单重新选择。"
          : "无法读取当前存储，请重新读取。",
      );
      return;
    }
    if (target && !target.ok && !missing(target.code)) {
      setSaveError("无法核对该存储 ID，请重新读取。");
      return;
    }
    if (
      (source?.ok &&
        !sameFormValue(projectionAuthority(source.model), authority.model)) ||
      (target?.ok &&
        !sameFormValue(projectionAuthority(target.model), authority.model))
    ) {
      setSaveError("读取期间配置再次变化，请重新读取。");
      return;
    }
    if (
      drawer.editing &&
      source?.ok &&
      !sameStorageSubject(drawer.subject, source.model)
    ) {
      setSaveError(
        `当前存储「${source.model.values.name}」已被修改。请关闭卡片，重新打开编辑后在当前设置上处理改动。`,
      );
      return;
    }
    if (
      drawer.copying &&
      source?.ok &&
      !sameStorageSubject(drawer.subject, source.model)
    ) {
      const latest = source.model;
      setDrawer((previous) => ({
        ...previous,
        content: copyStorageContent(latest),
        subject: latest,
        expected: authority.model,
        originalOptions: latest.values.options,
        restoredValues: undefined,
      }));
    } else {
      setDrawer((previous) => ({ ...previous, expected: authority.model }));
    }
    setAuthorityRefreshRequired(false);
    if (target?.ok) {
      setSaveError("上次填写的存储 ID 已存在，请换用其他 ID 后保存。");
      return;
    }
    setSaveError(null);
    showStorageToast("已核对当前配置");
    window.requestAnimationFrame(() => {
      const saveButton = document.getElementById("mf-storage-save");
      if (saveButton instanceof HTMLButtonElement && !saveButton.disabled) {
        saveButton.focus({ preventScroll: true });
        return;
      }
      document
        .getElementById("mf-storage-name")
        ?.focus({ preventScroll: true });
    });
  }, [token, drawer, showStorageToast]);

  const dismissSaveError = useCallback(() => {
    setSaveError(null);
  }, []);

  const submitDrawer = (
    candidate: StorageSaveCandidate,
    values: StorageFormValues,
  ) => {
    const { copying, editing, expected, storageId, requestId } = drawer;
    if (
      token === null ||
      saveWaiting.current !== null ||
      saveExitNotice.current !== null ||
      authorityRefreshRequired ||
      expected === null
    )
      return;
    const submissionId = newRequestId();
    if (submissionId === null) {
      setSaveError("本次未提交，请重新打开页面后保存。");
      return;
    }
    const previousRevisionId = inventory?.active?.revisionId ?? null;
    const generation = authStore.getGeneration();
    const current = () =>
      drawerRequestRef.current === requestId &&
      authStore.getGeneration() === generation;
    const beginPublished = (
      result:
        Exclude<StorageSubmissionReceipt, { state: "UNRESOLVED" }> | "timeout",
    ) => {
      if (typeof result === "string") return;
      if (!current() || result.state !== "COMMITTED") return;
      const retained = captureInventoryPage(token);
      saveHoldPageRef.current = retained;
      setSaveHoldPage(retained);
      const label = copying ? "复制" : editing ? "保存" : "添加";
      const message = `已${label}存储「${candidate.name}」${copying || candidate.enabled ? "。" : "；保存为停用。"}`;
      beginStorageReadback(
        {
          message,
          previousRevisionId,
          action: copying ? "copy" : editing ? "edit" : "add",
          storageId: candidate.storageId,
          sourceId: copying ? storageId : null,
          candidate,
        },
        result,
      );
    };
    lastCandidateRef.current = candidate;
    setSaveError(null);
    setSavingDrawer(true);
    const operation = copying ? "copy" : editing ? "edit" : "add";
    const cancel = waitForStorageForm(
      token,
      {
        submissionId,
        operation,
        candidate,
        authority: expected,
        sourceId: copying ? storageId : null,
      },
      () => {
        if (current()) setSaveProgress(true);
      },
      (result) => {
        unsubscribe();
        if (!current()) return;
        saveWaiting.current = null;
        const present = (
          message: string,
          kind: "saved" | "timeout" | "subject-removed" = "saved",
        ) => {
          const subjectRemoved = kind === "subject-removed";
          saveExitNotice.current = {
            generation,
            message,
            warning: kind !== "saved",
            timeout: kind === "timeout",
            afterExit: subjectRemoved
              ? () => void refetchInventory()
              : undefined,
          };
          setSavePresentation({
            retainedPage: captureInventoryPage(token),
            subjectRemoved,
          });
        };
        if (result === "timeout") {
          present(STORAGE_FORM_TIMEOUT, "timeout");
          return;
        }
        if (result.state === "NOT_COMMITTED" || result.state === "MISMATCH") {
          const code =
            result.state === "MISMATCH" ? "submission_mismatch" : result.code;
          if (code === "storage_not_found" && (editing || copying)) {
            present(
              copying
                ? "未保存：复制源已被移除。"
                : "未保存：要编辑的存储已被移除。",
              "subject-removed",
            );
            return;
          }
          if (code === "storage_duplicate") {
            setSavingDrawer(false);
            setSaveProgress(false);
            setAuthorityRefreshRequired(false);
            setSaveError({
              title: "本次未保存",
              message: "此标识符已存在，请换一个。",
              field: "id",
              firstStep: true,
            });
            return;
          }
          if (code === "unauthorized") {
            formLoginRecovery = { principal: token, drawer, values, candidate };
            authStore.setEntryNotice({
              kind: "warning",
              title: "登录已过期",
              message: "本次未执行。",
              nextAction: "请重新登录后核对当前配置。",
            });
            closeDrawer();
            returnToSignIn();
            return;
          }
          setSavingDrawer(false);
          setSaveProgress(false);
          const failure = storageSaveFailure(
            code,
            {
              reason:
                result.state === "NOT_COMMITTED" ? result.reason : undefined,
              nextAction:
                result.state === "NOT_COMMITTED"
                  ? result.nextAction
                  : undefined,
            },
            copying,
          );
          setSaveError(failure);
          setAuthorityRefreshRequired(failure.refreshAuthoritativeState);
          return;
        }
        saveExitNotice.current = null;
        const retained = saveHoldPageRef.current;
        saveHoldPageRef.current = null;
        setSaveHoldPage(null);
        setSavePresentation({
          retainedPage: retained ?? captureInventoryPage(token),
          subjectRemoved: false,
        });
      },
      beginPublished,
    );
    const unsubscribe = authStore.subscribe(() => {
      if (!current()) {
        cancel();
        unsubscribe();
        saveWaiting.current = null;
      }
    });
    saveWaiting.current = () => {
      cancel();
      unsubscribe();
    };
  };

  const cardProps: ComponentProps<typeof StorageEditCard> | null =
    drawerOpening?.principalId === token
      ? {
          open: drawer.open,
          opening: {
            phase: drawerOpeningPhase,
            shown: drawerOpening.shown,
            kind: drawerOpeningKind,
            detail: drawerOpening.failureDetail,
          },
          editing: drawer.editing,
          copying: drawer.copying,
          invokerId: savePresentation?.subjectRemoved
            ? "mf-add-storage-button"
            : drawer.open
              ? drawer.invokerId
              : drawerOpening.entryId,
          copySourceName: drawer.copying
            ? drawer.subject?.values.name
            : undefined,
          content: drawer.content,
          originalOptions: drawer.originalOptions,
          saving: savingDrawer,
          saveProgress,
          restoredValues: drawer.restoredValues,
          saveError,
          authorityRefreshRequired,
          onRefreshAuthority: () => void rereadSaveAuthority(),
          onDismissSaveError: dismissSaveError,
          onClose: beginDrawerExit,
          onClosed: closeDrawer,
          closing: editExit.closing || confirmedSaveExit,
          confirmedSaveExit,
          onSave: submitDrawer,
        }
      : null;
  return {
    cardProps,
    heldSavePage,
    openingKey:
      drawerOpening === null ? null : `drawer:${drawerOpening.sequence}`,
    openingMissing:
      drawerOpening?.principalId === token &&
      drawerOpening.phase === "failed" &&
      drawerOpening.missing,
    abandonDrawerPreflight,
    openDrawer,
  };
}

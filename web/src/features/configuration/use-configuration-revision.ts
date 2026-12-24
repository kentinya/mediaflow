import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchRevision,
  fetchRevisionObjects,
  fetchSystemSettings,
} from "../../shared/api/configuration-api";
import {
  baselineValues,
  fieldChanged,
  readSettingGroups,
} from "./configuration-settings";
import {
  readRetainedSettingsSession,
  writeRetainedSettingsSession,
  type RetainedSettingsSession,
} from "./configuration-draft-session";
import {
  DETAIL_READ_FAILURE,
  SETTINGS_READ_FAILURE,
  anyUnsaved,
  asRecord,
  emptyView,
  formValues,
  numberValue,
  readFailureCopy,
  text,
  type FormMap,
  type FormState,
  type InputAuthority,
  type RevisionView,
  type StatusModel,
} from "./configuration-revision-view";
import {
  readPendingApply,
  type ConfigurationPublication,
} from "./use-configuration-publication";

export function useConfigurationRevision({
  token,
  model,
  principalId,
  authGeneration,
  publication,
}: {
  readonly token: string | null;
  readonly model: StatusModel;
  readonly principalId: string | null;
  readonly authGeneration: number;
  readonly publication: Pick<
    ConfigurationPublication,
    | "awaitingVerification"
    | "applyReceipt"
    | "busy"
    | "setAwaitingVerification"
    | "setPendingApply"
    | "setApplyReceipt"
    | "setNotice"
  >;
}) {
  const {
    awaitingVerification,
    applyReceipt,
    busy,
    setAwaitingVerification,
    setPendingApply,
    setApplyReceipt,
    setNotice,
  } = publication;
  const [chosenSelectionId, setSelectionId] = useState<string | null>(null);
  const [views, setViews] = useState<Record<string, RevisionView>>({});
  const viewsRef = useRef(views);
  const [forms, setForms] = useState<FormMap>({});
  const formsRef = useRef(forms);
  const epochRef = useRef<Record<string, number>>({});
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  // A just-published successor may become visible before the status read that
  // names it. This identity prevents an older in-flight status document from
  // temporarily selecting the superseded Active again.
  const latestPublishedRef = useRef<{
    readonly revisionId: string;
    readonly revisionVersion: number | null;
  } | null>(null);
  const [restoredSession, setRestoredSession] = useState<{
    readonly key: string;
    readonly value: RetainedSettingsSession | null;
  } | null>(null);

  const updateViews = useCallback(
    (
      updater: (
        previous: Record<string, RevisionView>,
      ) => Record<string, RevisionView>,
    ) => {
      setViews((previous) => {
        const next = updater(previous);
        viewsRef.current = next;
        return next;
      });
    },
    [],
  );

  const updateForms = useCallback((updater: (previous: FormMap) => FormMap) => {
    const next = updater(formsRef.current);
    formsRef.current = next;
    setForms(next);
  }, []);

  const bumpEpoch = useCallback((revisionId: string) => {
    epochRef.current[revisionId] = (epochRef.current[revisionId] ?? 0) + 1;
  }, []);

  useEffect(() => {
    viewsRef.current = views;
  }, [views]);
  useEffect(() => {
    formsRef.current = forms;
  }, [forms]);
  // Restore the operator's exact edit session after a real reload or a
  // same-principal reauthentication. The record is principal-scoped and carries
  // no credentials; explicit disconnect/principal change removes it through the
  // shared cleaner. A malformed/foreign record is never guessed at.
  const restoredKey = `${authGeneration}:${principalId ?? ""}`;
  if (principalId !== null && restoredSession?.key !== restoredKey) {
    const read = readRetainedSettingsSession(principalId);
    const value = read.available ? read.value : null;
    setRestoredSession({ key: restoredKey, value });
    if (value !== null) {
      setSelectionId(value.selectedRevisionId);
      setActiveGroup(value.activeGroup);
      const storedPending = readPendingApply(principalId);
      setAwaitingVerification(
        value.awaitingVerification || storedPending !== null,
      );
      setPendingApply(storedPending);
      const nextForms: Record<string, FormState> = {};
      for (const [revisionId, saved] of Object.entries(value.forms)) {
        nextForms[revisionId] = {
          values: { ...saved.values },
          initial: { ...saved.initial },
          authority: saved.authority,
        };
      }
      setForms(nextForms);
      const hasChangedInput = Object.values(nextForms).some((saved) =>
        Object.entries(saved.values).some(
          ([path, typed]) => typed !== saved.initial[path],
        ),
      );
      if (hasChangedInput) {
        setNotice({
          tone: "warning",
          title: "已恢复未保存输入",
          text: "上次未提交的输入已在本页恢复；请核对后保存或放弃，系统不会自动提交。",
        });
      }
    } else {
      // A different (or explicitly cleared) principal must not inherit the
      // previous principal's in-memory selection or inputs.
      setSelectionId(null);
      setActiveGroup(null);
      setAwaitingVerification(false);
      setPendingApply(null);
      setApplyReceipt(null);
      setForms({});
    }
  }

  const loadRevision = useCallback(
    async (revisionId: string): Promise<boolean> => {
      const epoch = epochRef.current[revisionId] ?? 0;
      updateViews((previous) => {
        const current = previous[revisionId] ?? emptyView(revisionId);
        return {
          ...previous,
          [revisionId]: {
            ...current,
            detailState: "loading",
            checksState: "loading",
            settingsState: "loading",
            readError: null,
          },
        };
      });
      const [detailResult, settingsResult, objectsResult] =
        await Promise.allSettled([
          fetchRevision(token, revisionId),
          fetchSystemSettings(token, revisionId),
          fetchRevisionObjects(token, revisionId),
        ]);
      if ((epochRef.current[revisionId] ?? 0) !== epoch) return true;
      const detail =
        detailResult.status === "fulfilled" ? detailResult.value : null;
      const settings =
        settingsResult.status === "fulfilled" ? settingsResult.value : null;
      const objectsProjection =
        objectsResult.status === "fulfilled" ? objectsResult.value : null;
      const document = detail?.document;
      const json =
        document !== null &&
        document !== undefined &&
        typeof document === "object"
          ? JSON.stringify(document, null, 2)
          : null;
      const settingsOk = settings !== null;
      const settingsDigest =
        typeof settings?.revisionDigest === "string"
          ? settings.revisionDigest
          : "";
      updateViews((previous) => {
        const current = previous[revisionId] ?? emptyView(revisionId);
        return {
          ...previous,
          [revisionId]: {
            ...current,
            detailState:
              detail === null ? "error" : json === null ? "empty" : "ready",
            settingsState: settingsOk ? "ready" : "error",
            json,
            // A failed settings read keeps the last known document only as
            // retained input context behind an explicit error; it is never
            // presented as a fresh read and cannot be saved from.
            settings: settingsOk ? settings : current.settings,
            status: settingsOk
              ? settings?.isActive === true
                ? "active"
                : text(detail?.status, current.status ?? "draft")
              : text(detail?.status, current.status ?? ""),
            revisionVersion:
              numberValue(settings?.revisionVersion) ??
              numberValue(detail?.revisionSequence) ??
              numberValue(detail?.version) ??
              current.revisionVersion,
            draftVersion:
              numberValue(settings?.draftVersion) ??
              numberValue(settings?.revisionVersion) ??
              numberValue(detail?.version) ??
              current.draftVersion,
            digest:
              settingsDigest !== ""
                ? settingsDigest
                : text(detail?.digest, current.digest ?? ""),
            ...(objectsProjection === null
              ? { checksState: "error" as const }
              : {
                  checksState: "ready" as const,
                  objects:
                    asRecord(objectsProjection.objects) ?? current.objects,
                }),
            readError: settingsOk
              ? detail === null
                ? DETAIL_READ_FAILURE
                : null
              : readFailureCopy(
                  settingsResult.status === "rejected"
                    ? settingsResult.reason
                    : null,
                  SETTINGS_READ_FAILURE,
                ),
          },
        };
      });
      return settingsOk;
    },
    [token, updateViews],
  );

  // Show the exact Active JSON by default; an unavailable or uninitialized
  // instance never borrows a stale selection or a read-only historical value.
  const selectionId =
    chosenSelectionId ?? (model.activeHealthy ? model.activeId : null);
  useEffect(() => {
    if (selectionId === null) return;
    // Entry, tab return and a reconnected session all read the current Active
    // again. A dirty form keeps its typed values because loadRevision only
    // updates the read baseline; it never replaces form input.
    void loadRevision(selectionId);
  }, [authGeneration, loadRevision, selectionId]);

  useEffect(() => {
    if (principalId === null) return;
    // Only unsaved input, an unknown write, or an outstanding Save needs to
    // survive a remount. A clean read leaves no persistent browser state.
    const hasChangedInput = Object.values(forms).some((saved) =>
      Object.entries(saved.values).some(
        ([path, typed]) => typed !== saved.initial[path],
      ),
    );
    const retain =
      awaitingVerification || busy?.kind === "save" || hasChangedInput;
    writeRetainedSettingsSession(
      principalId,
      retain
        ? {
            selectedRevisionId: selectionId,
            activeGroup,
            awaitingVerification,
            forms,
          }
        : null,
    );
  }, [
    activeGroup,
    awaitingVerification,
    busy,
    forms,
    principalId,
    selectionId,
  ]);

  const selectedView =
    selectionId === null ? null : (views[selectionId] ?? null);
  const revisionReading =
    selectionId !== null &&
    (selectedView === null ||
      selectedView.settingsState === "idle" ||
      selectedView.settingsState === "loading" ||
      selectedView.detailState === "idle" ||
      selectedView.detailState === "loading" ||
      selectedView.checksState === "idle" ||
      selectedView.checksState === "loading");

  // Follow the Active the status read actually names. A clean form adopts the
  // new snapshot; a form with typed input moves to the new Active while keeping
  // the exact input, focus target, and edit baseline that input was typed
  // against. Unedited fields then display the new effective values, and a field
  // changed by another session stays marked instead of silently overwriting
  // either value.
  useEffect(() => {
    const nextActiveId = model.activeId;
    if (nextActiveId === null || selectionId === null) return;
    if (nextActiveId === selectionId) {
      latestPublishedRef.current = null;
      return;
    }
    const currentView = viewsRef.current[selectionId];
    const currentForm = formsRef.current[selectionId];
    const currentGroups = currentView
      ? readSettingGroups(currentView.settings)
      : [];
    const currentBaseline = baselineValues(currentGroups);
    const currentValues = currentView
      ? formValues(currentForm, currentGroups, currentBaseline)
      : (currentForm?.values ?? {});
    const typed =
      currentForm !== undefined &&
      (currentGroups.length > 0
        ? currentGroups.some((group) =>
            group.fields.some((field) =>
              fieldChanged(
                field,
                currentValues[field.path] ?? "",
                currentBaseline,
              ),
            ),
          )
        : Object.entries(currentForm.values).some(
            ([path, value]) => value !== (currentForm.initial[path] ?? ""),
          ));
    const published = latestPublishedRef.current;
    if (
      published?.revisionId === selectionId &&
      (model.activeVersion === null ||
        (published.revisionVersion !== null &&
          model.activeVersion < published.revisionVersion))
    ) {
      return;
    }
    const selectedVersion = currentView?.revisionVersion ?? null;
    if (
      selectedVersion !== null &&
      model.activeVersion !== null &&
      selectedVersion > model.activeVersion
    ) {
      return;
    }
    const nextAuthority: InputAuthority = {
      kind: "active",
      revisionId: nextActiveId,
      revisionVersion: model.activeVersion,
      draftVersion: model.activeVersion,
      digest: text(model.activeRecord?.digest, "") || null,
    };
    updateForms((previous) => {
      const next: Record<string, FormState> = {};
      const existing = previous[nextActiveId];
      if (existing !== undefined) {
        next[nextActiveId] = existing;
      } else if (currentForm !== undefined && typed) {
        next[nextActiveId] = {
          // The typed values are retained byte-for-byte; untouched fields keep
          // following the baseline through their unchanged initial value.
          values: { ...currentForm.values },
          initial: { ...currentForm.initial },
          authority: nextAuthority,
        };
      }
      return next;
    });
    if (currentView !== undefined) {
      // Keep the same rendered fields until the new Active's read completes so
      // the focused input is not remounted between the two snapshots.
      updateViews((previous) => ({
        ...previous,
        [nextActiveId]: {
          ...currentView,
          revisionId: nextActiveId,
          digest: nextAuthority.digest,
          detailState: "loading",
          json: null,
        },
      }));
    }
    setSelectionId(nextActiveId);
    if (!awaitingVerification && applyReceipt === null) {
      // A refused apply already stated its own error and preserved the input;
      // following the winner must not replace that failure explanation with a
      // generic sync notice before the operator reads it.
      setNotice((current) =>
        current?.tone === "error"
          ? current
          : {
              tone: "warning",
              title: "已同步新的生效配置",
              text: typed
                ? "其他会话发布了新的生效配置；未编辑的字段已同步，正在编辑的输入、焦点和编辑基线保留，被其他会话修改的字段会单独标记。"
                : "其他会话发布了新的生效配置；当前没有未提交输入，表单已切换到最新读到的生效快照。",
            },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    awaitingVerification,
    model.activeId,
    model.activeVersion,
    applyReceipt,
    selectionId,
    updateForms,
    updateViews,
  ]);

  const groups = useMemo(
    () => readSettingGroups(selectedView?.settings ?? null),
    [selectedView?.settings],
  );
  const baseline = useMemo(() => baselineValues(groups), [groups]);
  const form = selectionId === null ? undefined : forms[selectionId];
  const values = useMemo(
    () => formValues(form, groups, baseline),
    [form, groups, baseline],
  );
  const unsavedAnywhere = useMemo(
    () => anyUnsaved(views, forms),
    [views, forms],
  );
  // A failed read must still name the exact published identity the status
  // document reported; it never invents a version.
  const selectedSequence = model.activeVersion;

  return {
    selectionId,
    selectedView,
    revisionReading,
    setSelectionId,
    activeGroup,
    setActiveGroup,
    updateViews,
    updateForms,
    formsRef,
    latestPublishedRef,
    epochRef,
    bumpEpoch,
    loadRevision,
    groups,
    baseline,
    form,
    values,
    unsavedAnywhere,
    selectedSequence,
  };
}

export type ConfigurationRevision = ReturnType<typeof useConfigurationRevision>;

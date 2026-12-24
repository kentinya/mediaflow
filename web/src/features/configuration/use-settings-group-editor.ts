import { useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  ConfigurationApiError,
  ConfigurationUnknownOutcomeError,
  saveSystemSettings,
  type ConfigurationStatus,
} from "../../shared/api/configuration-api";
import {
  backendFieldValidationMessages,
  configurationMutationFailure,
} from "./configuration-mutation-failure";
import {
  authorityOf,
  emptyView,
  formValues,
  numberValue,
  text,
  type FormState,
  type RevisionView,
  type StatusModel,
} from "./configuration-revision-view";
import {
  baselineValues,
  collectGroupEdits,
  readSettingGroups,
  type SettingField,
  type SettingGroup,
} from "./configuration-settings";
import { configurationStatusKey as QUERY_KEY } from "./settings-queries";
import {
  newApplySubmissionId,
  writePendingApply,
  type ConfigurationPublication,
  type PendingSettingsApply,
} from "./use-configuration-publication";
import type { ConfigurationRevision } from "./use-configuration-revision";

export function useSettingsGroupEditor({
  token,
  principalId,
  model,
  query,
  revision,
  publication,
}: {
  readonly token: string | null;
  readonly principalId: string | null;
  readonly model: StatusModel;
  readonly query: UseQueryResult<ConfigurationStatus>;
  readonly revision: ConfigurationRevision;
  readonly publication: ConfigurationPublication;
}) {
  const client = useQueryClient();
  const {
    selectionId,
    setSelectionId,
    selectedView,
    activeGroup,
    setActiveGroup,
    formsRef,
    updateForms,
    latestPublishedRef,
    updateViews,
    bumpEpoch,
    loadRevision,
    groups,
    baseline,
    form,
    values,
  } = revision;
  const {
    busy,
    awaitingVerification,
    setBusy,
    setNotice,
    setReadNotice,
    setPendingApply,
    setAwaitingVerification,
    setApplyReceipt,
    verifiedSubmissionRef,
    writeFailure,
  } = publication;
  const showManage = model.canManage;
  const [fieldErrors, setFieldErrors] = useState<
    Record<string, Record<string, string>>
  >({});

  // A Save keeps sibling/group input editable: the request snapshot is already
  // fixed, and the response must merge onto whatever the operator typed after
  // it started. Validation/activation/export stay locked for the short command.
  const inputsLocked = busy !== null && busy.kind !== "save";

  const settingsWritable =
    selectedView === null || selectedView.settingsState === "ready";
  const canWrite =
    showManage && !awaitingVerification && busy === null && settingsWritable;

  const effectiveGroupId =
    activeGroup !== null && groups.some((group) => group.id === activeGroup)
      ? activeGroup
      : (groups[0]?.id ?? null);
  const startGroup =
    groups.find((group) => group.id === effectiveGroupId) ?? null;

  const updateFieldInput = (field: SettingField, value: string) => {
    if (selectionId === null || selectedView === null) return;
    // Typing pins this form to the exact Active it was typed against. A status
    // read that names another Active must then move the edit session explicitly
    // instead of silently re-keying the derived selection and dropping input.
    setSelectionId(selectionId);
    updateForms((previousForms) => {
      const current: FormState = previousForms[selectionId] ?? {
        values: { ...baseline },
        initial: { ...baseline },
        authority: authorityOf(selectedView, model.activeId),
      };
      return {
        ...previousForms,
        [selectionId]: {
          ...current,
          values: { ...current.values, [field.path]: value },
        },
      };
    });
  };

  const saveGroup = async (group: SettingGroup) => {
    if (selectedView === null || selectionId === null) return;
    if (!showManage || busy !== null || awaitingVerification) return;
    if (selectedView.settingsState !== "ready") return;
    const authority =
      form?.authority ?? authorityOf(selectedView, model.activeId);
    const result = collectGroupEdits(group, values, baseline);
    if (Object.keys(result.errors).length > 0) {
      setFieldErrors((previous) => ({
        ...previous,
        [group.id]: result.errors,
      }));
      setNotice({
        tone: "warning",
        title: "输入未提交",
        text: "组内存在不合法或无法转换的值；系统没有发送改写后的值，请修正后再保存。",
      });
      return;
    }
    if (result.edits.length === 0) {
      setFieldErrors((previous) => ({ ...previous, [group.id]: {} }));
      return;
    }
    const startedValues = { ...values };
    const submittedPaths = new Set(result.edits.map((edit) => edit.fieldPath));
    const submissionId = newApplySubmissionId();
    if (submissionId === null) {
      setNotice({
        tone: "error",
        title: "无法安全标识本次应用",
        text: "当前浏览器无法生成安全的请求标识；本次没有发送写入，请更新浏览器后重试。",
      });
      return;
    }
    const body = {
      expectedActiveRevisionId: authority.revisionId,
      expectedActiveVersion: authority.revisionVersion,
      ...(authority.digest === null
        ? {}
        : { expectedActiveDigest: authority.digest }),
      submissionId,
      edits: result.edits,
    };
    const pending: PendingSettingsApply = {
      kind: "settings",
      submissionId,
      groupId: group.id,
      selectionId,
      body,
      startedValues,
      startedBaseline: { ...baseline },
      submittedPaths: [...submittedPaths],
    };
    setBusy({ kind: "save", revisionId: selectionId, groupId: group.id });
    setNotice(null);
    setReadNotice(null);
    setFieldErrors((previous) => ({ ...previous, [group.id]: {} }));
    try {
      const updated = await saveSystemSettings(token, body);
      const newRevisionId = text(updated.revisionId, selectionId);
      const newRevisionVersion = numberValue(updated.revisionVersion);
      const newDraftVersion =
        numberValue(updated.draftVersion) ?? newRevisionVersion;
      const previousGroups = groups;
      const previousBaseline = baseline;
      const currentForm = formsRef.current[selectionId];
      const currentValues = formValues(
        currentForm,
        previousGroups,
        previousBaseline,
      );
      const nextGroups = readSettingGroups(updated);
      const nextBaseline = baselineValues(nextGroups);
      const nextValues: Record<string, string> = { ...nextBaseline };
      for (const nextGroup of nextGroups) {
        for (const field of nextGroup.fields) {
          const current = currentValues[field.path];
          if (current === undefined) continue;
          const submitted = submittedPaths.has(field.path);
          if (submitted && current === startedValues[field.path]) {
            nextValues[field.path] = nextBaseline[field.path] ?? "";
            continue;
          }
          if (current !== (previousBaseline[field.path] ?? "")) {
            // Another group's unsaved input, or a keystroke that raced this
            // request, survives the published successor as still unsaved.
            nextValues[field.path] = current;
          }
        }
      }
      if (newRevisionId !== selectionId) bumpEpoch(selectionId);
      bumpEpoch(newRevisionId);
      const nextView: RevisionView = {
        ...emptyView(newRevisionId),
        status: "active",
        revisionVersion: newRevisionVersion,
        draftVersion: newDraftVersion,
        digest: text(updated.revisionDigest, "") || null,
        detailState: "loading",
        settingsState: "ready",
        settings: updated,
      };
      updateViews((previous) => {
        const next = { ...previous, [newRevisionId]: nextView };
        return next;
      });
      updateForms((previousForms) => {
        const next: Record<string, FormState> = { ...previousForms };
        delete next[selectionId];
        next[newRevisionId] = {
          values: nextValues,
          initial: { ...nextBaseline },
          authority: {
            kind: "active",
            revisionId: newRevisionId,
            revisionVersion: newRevisionVersion,
            draftVersion: newDraftVersion,
            digest: text(updated.revisionDigest, "") || null,
          },
        };
        return next;
      });
      latestPublishedRef.current = {
        revisionId: newRevisionId,
        revisionVersion: newRevisionVersion,
      };
      setSelectionId(newRevisionId);
      setActiveGroup(group.id);
      setPendingApply(null);
      setAwaitingVerification(false);
      setApplyReceipt(null);
      verifiedSubmissionRef.current = submissionId;
      writePendingApply(principalId, null);
      setNotice({
        tone: "success",
        title: "更改已应用",
        text: `「${group.title}」的 ${
          result.edits.length
        } 项实际修改已通过检查并发布为生效配置序号 ${
          newRevisionVersion ?? "新版本"
        }；需要重启的字段会在重启后采用。`,
      });
      void loadRevision(newRevisionId);
      void client.invalidateQueries({ queryKey: QUERY_KEY });
      void query.refetch();
    } catch (error) {
      if (error instanceof ConfigurationUnknownOutcomeError) {
        setPendingApply(pending);
        writePendingApply(principalId, pending);
        setAwaitingVerification(true);
        setApplyReceipt(null);
        setNotice({
          tone: "error",
          title: "操作结果待核实",
          text: "本次应用没有收到可确认的回包。系统不会重复发布；正在用同一请求身份只读核对本次结果和当前生效值。",
        });
      } else {
        setPendingApply(null);
        writePendingApply(principalId, null);
        setAwaitingVerification(false);
        writeFailure(error, "save-settings");
        if (error instanceof ConfigurationApiError) {
          const fieldMessages = backendFieldValidationMessages(error, group);
          if (Object.keys(fieldMessages).length > 0) {
            setFieldErrors((previous) => ({
              ...previous,
              [group.id]: { ...(previous[group.id] ?? {}), ...fieldMessages },
            }));
          }
        }
      }
      if (error instanceof ConfigurationUnknownOutcomeError) {
        void client.invalidateQueries({ queryKey: QUERY_KEY });
        return;
      }
      const failure = configurationMutationFailure(error, "save-settings");
      if (failure.currentVersion !== null && selectedView !== null) {
        const existing = formsRef.current[selectionId];
        const updatedAuthority = {
          ...(existing?.authority ?? authorityOf(selectedView, model.activeId)),
          draftVersion: failure.currentVersion,
        };
        updateForms((previousForms) => ({
          ...previousForms,
          [selectionId]: {
            values: existing?.values ?? values,
            initial: existing?.initial ?? baseline,
            authority: updatedAuthority,
          },
        }));
      }
      void client.invalidateQueries({ queryKey: QUERY_KEY });
    } finally {
      setBusy(null);
    }
  };

  const changeField = (
    group: SettingGroup,
    field: SettingField,
    value: string,
  ) => {
    updateFieldInput(field, value);
    setFieldErrors((previous) => {
      const groupErrors = { ...(previous[group.id] ?? {}) };
      delete groupErrors[field.path];
      return { ...previous, [group.id]: groupErrors };
    });
  };

  const discardGroup = (group: SettingGroup) => {
    if (selectionId === null) return;
    const groupPaths = new Set(group.fields.map((field) => field.path));
    updateForms((previousForms) => {
      const current = previousForms[selectionId];
      if (current === undefined) {
        return previousForms;
      }
      const values = {
        ...current.values,
      };
      for (const path of groupPaths) {
        const initial = current.initial[path];
        if (initial === undefined) {
          delete values[path];
        } else {
          values[path] = initial;
        }
      }
      return {
        ...previousForms,
        [selectionId]: {
          ...current,
          values,
        },
      };
    });
    setFieldErrors((previous) => ({
      ...previous,
      [group.id]: {},
    }));
  };

  return {
    fieldErrors,
    inputsLocked,
    canWrite,
    effectiveGroupId,
    startGroup,
    changeField,
    saveGroup,
    discardGroup,
  };
}

export type SettingsGroupEditor = ReturnType<typeof useSettingsGroupEditor>;

import { useEffect, useId, useRef, useState } from "react";
import {
  RECOGNITION_ACTION_LABELS,
  RECOGNITION_REFERENCES,
  type RecognitionCandidate,
  type RecognitionEditorModel,
  type RecognitionEntry,
  type RecognitionReceipt,
} from "../../entities/rules/recognition-editor";
import { isRecognitionObjectId } from "../../entities/rules/recognition-configuration";
import { CONDITION_FIELD_LABELS } from "../../entities/rules/recognition-condition-labels";
import type { RulesWorkspaceModel } from "../../entities/rules/rules-workspace";
import {
  rememberRulesDirectCard,
  type RulesConfirmedCallback,
} from "./rules-card-session";
import { useSilentOpeningEscape } from "../../shared/ui/opening-escape";
import {
  fetchRecognitionConfiguration,
  fetchRecognitionConfigurations,
  fetchRecognitionEditor,
} from "../../shared/api/api-client";
import { newRequestId } from "../../shared/api/request-id";
import { useExpiredSignIn } from "../../shared/auth/form-sign-in";
import {
  FormDiscardConfirmation,
  useFormExitHandoff,
  useRetainedFormNavigation,
} from "../../shared/ui/form-exit";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { RecognitionConfigurationForm } from "./RecognitionConfigurationForm";
import { OpeningState } from "./RecognitionConfigurationRead";
import { RulesCompleteFlowCheck } from "./RulesCompleteFlowCheck";
import {
  RECOGNITION_RETURN_TIMEOUT,
  retainRecognitionForLogin,
  type RecognitionLoginRecovery,
  waitForRecognitionCommand,
} from "./recognition-command-feedback";
import { startCardOpening } from "../../shared/ui/card-opening";

type Failure = Extract<RecognitionReceipt, { state: "NOT_COMMITTED" }>;

function rejection({ code, field }: Failure): string {
  switch (code) {
    case "configuration_version_conflict":
      return "配置已更新。请刷新清单后重新确认。";
    case "rules_duplicate":
      return "本次未保存：ID 已存在，请更换 ID。";
    case "rules_reference_unavailable": {
      const label = RECOGNITION_REFERENCES.find(([key]) => key === field)?.[1];
      return label
        ? `${label}不可用。请在编辑中选择有效的${label}。`
        : "引用不可用。请编辑并修正依赖。";
    }
    case "rules_object_referenced":
      return "仍有引用。请重新打开查看引用并先处理依赖。";
    case "rules_object_not_found":
      return "对象已被其他操作移除。请刷新清单后重新选择。";
    case "configuration_unavailable":
      return "生效配置不可用。请先在系统设置恢复生效配置，再重新读取。";
    case "rules_persistence_failed":
      return "配置写入失败，本次未发布。请检查配置存储后再操作。";
    case "rules_runtime_failed":
      return "新配置无法切换生效。原配置仍在使用，请检查服务状态。";
    case "preflight_unavailable":
      return "无法读取最新配置，本次未提交。请稍后重新打开确认。";
    case "rules_validation_failed":
      return "完整配置校验未通过。请修正有误的配置后再提交。";
    case "forbidden":
      return "当前账号没有提交权限。请联系管理员。";
    case "unauthorized":
      return "登录已过期，本次未执行。请重新登录。";
    case "rules_invalid_field":
    case "rules_invalid_request":
    case "rules_id_immutable":
      return "字段不合法。请检查基本信息、条件组和匹配设置。";
    default:
      return "本次未发布。请核对当前配置后重新打开卡片。";
  }
}

type CardFeedback = {
  message: string;
  title?: string;
  tone?: "warning" | "success";
  signIn?: boolean;
};
type ConfigurationCheck = "none" | "needed" | "changed";

function saveRejection(failure: Failure): CardFeedback {
  const { code, conditionGroup, reason, field, maxLength } = failure;
  if (
    reason === "too_long" &&
    maxLength !== undefined &&
    (field === "name" || field === "description")
  ) {
    const label = field === "name" ? "名称" : "描述";
    return { message: `${label}最多 ${maxLength} 个字符。请缩短后保存。` };
  }
  if (conditionGroup !== undefined) {
    if (reason === "not_integer" && field === "priority") {
      return { message: `条件组 ${conditionGroup} 的优先级须为整数。` };
    }
    if (reason === "not_non_negative_number" && field === "score") {
      return { message: `条件组 ${conditionGroup} 的得分须为非负数。` };
    }
    const label = field && CONDITION_FIELD_LABELS[field];
    const location = `条件组 ${conditionGroup}${label ? `「${label}」` : ""}`;
    switch (reason) {
      case "empty_group":
        return { message: `${location} 未添加条件。请添加条件或移除该组。` };
      case "empty_subgroup":
        return { message: `${location} 有空子组。请添加条件或移除空子组。` };
      case "missing_value":
        return { message: `请填写${location}的匹配值。` };
      case "unsafe_regex":
        return { message: `请简化${location}的正则表达式（最多 256 字符）。` };
      case "invalid_regex":
        return { message: `请修正${location}的正则表达式。` };
    }
  }
  switch (code) {
    case "configuration_version_conflict":
      return {
        title: "配置已更新，未保存",
        message: "输入已保留。请先核对当前配置。",
      };
    case "rules_duplicate":
      return {
        title: "本次未保存",
        message: "ID 已存在，请更换 ID 后重新保存。",
      };
    case "rules_object_not_found":
      return {
        title: "对象已不在清单",
        message: "本次未保存。请关闭表单，刷新清单后核对。",
      };
    case "configuration_unavailable":
      return {
        title: "生效配置不可用",
        message: "请先在系统设置恢复生效配置，再重新读取。",
      };
    case "rules_persistence_failed":
      return {
        title: "配置写入失败",
        message: "本次未发布。请检查配置存储，恢复后再保存。",
      };
    case "rules_runtime_failed":
      return {
        title: "新配置无法切换生效",
        message: "原配置仍在使用。请检查服务状态，恢复后再试。",
      };
    default:
      return { message: rejection(failure) };
  }
}

type Opening =
  | { state: "reading" | "loading" }
  | { state: "ready"; model: RecognitionEditorModel; shown: boolean }
  | { state: "failed" | "timeout"; shown: boolean };

export interface RecognitionNotice {
  message: string;
  tone?: "error" | "warning";
}

export function RecognitionConfigurationCard({
  entry,
  token,
  principal,
  canManage,
  observedActive,
  recovery,
  onClose,
  onOutcome,
  onConfirmed,
  onOpeningMissing,
  onGuardChange,
}: {
  entry: RecognitionEntry;
  token: string | null;
  principal: string;
  canManage: boolean;
  observedActive: RulesWorkspaceModel["active"];
  recovery: RecognitionLoginRecovery | null;
  onClose: () => void;
  onConfirmed?: RulesConfirmedCallback;
  onOpeningMissing?: (target: {
    readonly id: string;
    readonly action:
      "create" | "edit" | "copy" | "enable" | "disable" | "remove";
    readonly sourceId?: string | null;
  }) => void;
  onOutcome: (
    notice: RecognitionNotice,
    reread: boolean,
    removed?: boolean,
  ) => void;
  onGuardChange?: (state: {
    readonly busy: boolean;
    readonly confirming: boolean;
  }) => void;
}) {
  const titleId = useId();
  const { closing, beginClose } = useModalCardExit();
  const expiredSignIn = useExpiredSignIn();
  const [opening, setOpening] = useState<Opening>({ state: "reading" });
  const [openingMissingDetail, setOpeningMissingDetail] = useState<
    string | null
  >(null);
  const [modelOverride, setModelOverride] =
    useState<RecognitionEditorModel | null>(null);
  const [draft, setDraft] = useState<RecognitionEditorModel["object"] | null>(
    recovery?.draft ?? null,
  );
  const [tab, setTab] = useState<"settings" | "flow">("settings");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const validateCandidateFields = (value: RecognitionCandidate) => {
    const errors: Record<string, string> = {};
    if (value.name.trim().length === 0) errors.name = "名称为必填项。";
    else if (value.name.length > 1024) errors.name = "名称最长 1024 个字符。";
    if (value.id.trim().length === 0) errors.id = "ID 为必填项。";
    else if (!isRecognitionObjectId(value.id))
      errors.id = "ID 只能使用非空且不含 /、\\ 的文本，最长 64 个字符。";
    return errors;
  };
  const [feedback, setFeedback] = useState<CardFeedback | null>(
    recovery === null
      ? null
      : {
          title: "登录已恢复",
          message: "上次未执行。输入已保留，请先核对当前配置。",
          tone: "warning",
        },
  );
  const [check, setCheck] = useState<ConfigurationCheck>(
    recovery ? "needed" : "none",
  );
  const [showProgress, setShowProgress] = useState(false);
  const [locked, setLocked] = useState(false);
  const [rereading, setRereading] = useState(false);
  const [leavingMark, setLeavingMark] = useState(false);
  const closingCard = useRef(false);
  const lockedRef = useRef(false);
  const checkRunRef = useRef(0);
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);
  const feedbackCloseRef = useRef<HTMLButtonElement | null>(null);
  const feedbackReturnRef = useRef<"id" | "save" | null>(null);
  const readRef = useRef<(() => void) | null>(null);
  const submitRef = useRef<(() => void) | null>(null);
  const openedEntry = useRef(entry);
  const action = entry.action;
  const verb = RECOGNITION_ACTION_LABELS[action];
  const form = action === "create" || action === "copy" || action === "edit";
  const model =
    modelOverride ?? (opening.state === "ready" ? opening.model : null);
  const candidate = draft ?? model?.object;
  const blocked = !form && model !== null && model.references.length > 0;
  const visible = opening.state !== "reading";
  const subjectDigest = recovery?.subjectDigest ?? model?.subjectDigest ?? null;

  useEffect(() => {
    const started = startCardOpening(
      async () => {
        const response = await fetchRecognitionEditor(
          token,
          openedEntry.current,
        );
        if (!response.ok) throw response.status;
        return response.model;
      },
      () => setOpening({ state: "loading" }),
      (result) => {
        if (result.kind === "failed" && result.error === 401) {
          expiredSignIn({
            nextAction: "请重新登录后从清单重新打开。",
          });
          return;
        }
        if (result.kind === "failed" && result.error === 404) {
          const missingEntry = openedEntry.current;
          const detail =
            missingEntry.action === "copy"
              ? "复制源已不在当前配置中"
              : missingEntry.action === "edit"
                ? "要编辑的配置已不在当前配置中"
                : "对象已不在当前配置中";
          setOpeningMissingDetail(detail);
          onOpeningMissing?.({
            id:
              missingEntry.action === "copy"
                ? (missingEntry.id ?? "")
                : (missingEntry.id ?? ""),
            action: missingEntry.action,
            sourceId:
              missingEntry.action === "copy" ? (missingEntry.id ?? null) : null,
          });
        }
        if (result.kind === "ready")
          setOpening({
            state: "ready",
            model: result.value,
            shown: result.shown,
          });
        else
          setOpening({
            state: result.kind,
            shown: result.kind === "timeout" || result.shown,
          });
        setLeavingMark(result.kind === "timeout" || result.shown);
      },
    );
    readRef.current = started.cancel;
    return () => {
      started.cancel();
      closingCard.current = true;
      submitRef.current?.();
    };
  }, [token, expiredSignIn, onOpeningMissing]);

  useEffect(() => {
    closingCard.current = false;
  }, []);

  useEffect(() => {
    if (!leavingMark) return;
    const timer = setTimeout(() => setLeavingMark(false), 260);
    return () => clearTimeout(timer);
  }, [leavingMark]);

  const formLayer = useRef<HTMLDivElement | null>(null);
  const dirty =
    draft !== null && JSON.stringify(draft) !== JSON.stringify(model?.object);
  const navigation = useRetainedFormNavigation({
    shouldBlock: () => !closingCard.current && lockedRef.current,
    isBusy: () => lockedRef.current,
  });
  const handoff = useFormExitHandoff({
    isDirty: () => dirty,
    isBusy: () => lockedRef.current,
    formRef: formLayer,
    onDiscard: () => setDraft(null),
    onContinue: navigation.clear,
    exit: (intent, kind) => {
      closingCard.current = true;
      if (kind === "clean") beginClose(intent);
      else intent();
    },
  });
  useEffect(() => {
    onGuardChange?.({
      busy: locked,
      confirming: handoff.confirmVisible,
    });
  });
  useEffect(
    () => () => {
      onGuardChange?.({ busy: false, confirming: false });
    },
    [onGuardChange],
  );
  const pendingNav = useRef({ navigation, handoff });
  useEffect(() => {
    pendingNav.current = { navigation, handoff };
  });
  useEffect(() => {
    if (!navigation.blocked) return;
    const { navigation: attempt, handoff: formExit } = pendingNav.current;
    if (attempt.retain()) formExit.requestExit(attempt.release, "navigate");
  }, [navigation.blocked]);
  const close = () => {
    if (lockedRef.current || closingCard.current) return;
    readRef.current?.();
    handoff.requestExit(onClose);
  };
  useSilentOpeningEscape(
    opening.state === "reading" ? "reading" : "ready",
    () => {
      closingCard.current = true;
      readRef.current?.();
      onClose();
    },
  );
  const { layerRef } = useModalLayer({
    active: visible && handoff.formActive,
    scrollLock: visible,
    fallbackFocusId: "rules-family-title",
    onEscape: close,
    escapeDisabled: () => lockedRef.current || !handoff.formActive,
  });
  useEffect(() => {
    formLayer.current = layerRef.current;
  });
  const dismiss = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!visible) return;
    layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [layerRef, visible]);

  const rereadReferences = async () => {
    setRereading(true);
    setFeedback(null);
    const response = await fetchRecognitionEditor(token, entry);
    if (closingCard.current) return;
    setRereading(false);
    if (response.ok) setModelOverride(response.model);
    else setFeedback({ message: "未能重新读取引用。请稍后重新读取。" });
  };

  const signInAgain = () => {
    if (form && candidate) {
      retainRecognitionForLogin({
        principal,
        entry,
        draft: candidate,
        subjectDigest,
      });
    }
    if (form) {
      rememberRulesDirectCard({ kind: "recognition", entry });
    }
    closingCard.current = true;
    expiredSignIn({
      nextAction: form
        ? "请重新登录后核对当前配置。"
        : "请重新登录后从清单重新选择。",
    });
  };

  const checkCurrent = async () => {
    if (!candidate || closingCard.current) return;
    const run = ++checkRunRef.current;
    setRereading(true);
    await Promise.resolve();
    let response: Awaited<ReturnType<typeof fetchRecognitionEditor>>;
    try {
      response = await fetchRecognitionEditor(token, entry);
    } catch {
      if (closingCard.current || run !== checkRunRef.current) return;
      setRereading(false);
      setFeedback({
        title: "无法读取最新配置",
        message: "输入已保留，请稍后重新核对。",
        tone: "warning",
      });
      return;
    }
    if (closingCard.current || run !== checkRunRef.current) return;
    if (!response.ok) {
      setRereading(false);
      if (response.status === 404) {
        setCheck("changed");
        setFeedback(
          form && action === "copy"
            ? {
                title: "复制源已不在清单",
                message: "本次未保存。请关闭卡片后从清单重新选择。",
              }
            : saveRejection({
                state: "NOT_COMMITTED",
                code: "rules_object_not_found",
              }),
        );
      } else if (response.status === 401) {
        setFeedback({
          title: "登录已过期",
          message: "请重新登录后核对当前配置。",
          signIn: true,
        });
      } else {
        setFeedback({
          title: "无法读取最新配置",
          message: "输入已保留，请稍后重新核对。",
          tone: "warning",
        });
      }
      return;
    }
    const latestModel = response.model;
    const changedSource =
      subjectDigest !== null && latestModel.subjectDigest !== subjectDigest;
    if (action === "copy" && changedSource) {
      const refilled = {
        ...latestModel.object,
        id: candidate.id,
        name: candidate.name,
      };
      setDraft(refilled);
      setModelOverride(latestModel);
      setCheck("none");
      setFeedback({
        title: "已核对当前配置",
        message: "已更新复制源设置，副本名称与 ID 已保留。请确认后保存。",
        tone: "success",
      });
      setRereading(false);
      window.requestAnimationFrame(() =>
        saveButtonRef.current?.focus({ preventScroll: true }),
      );
      return;
    }
    if (changedSource) {
      setRereading(false);
      setCheck("changed");
      setFeedback({
        title: "当前对象已更新",
        message: "输入已保留。请关闭卡片后重新打开，核对对方修改再继续。",
        tone: "warning",
      });
      return;
    }
    if (form && (action === "create" || action === "copy")) {
      const responseId = await fetchRecognitionConfiguration(
        token,
        candidate.id,
      );
      if (closingCard.current || run !== checkRunRef.current) return;
      if (responseId.ok) {
        if (
          responseId.model.active.version !==
            latestModel.active.expectedVersion ||
          responseId.model.active.sequence !==
            latestModel.active.expectedVersion
        ) {
          setRereading(false);
          setCheck("needed");
          setFeedback({
            title: "配置已更新",
            message: "读取期间配置再次变化，请重新读取。",
            tone: "warning",
          });
          return;
        }
        setModelOverride(latestModel);
        setCheck("needed");
        setFeedback({
          title: "本次未保存",
          message: "ID 已存在，请更换 ID 后重新读取。",
          tone: "warning",
        });
        setRereading(false);
        return;
      }
      if (responseId.status !== 404) {
        setRereading(false);
        setFeedback({
          title: "无法核对最新配置",
          message: "未能核对当前配置，请稍后重新读取。",
          tone: "warning",
        });
        return;
      }
    }
    setDraft((input) => input ?? candidate);
    setModelOverride(latestModel);
    setCheck("none");
    setFeedback({
      title: "已核对当前配置",
      message: "输入已保留。请确认后保存。",
      tone: "success",
    });
    setRereading(false);
    window.requestAnimationFrame(() =>
      saveButtonRef.current?.focus({ preventScroll: true }),
    );
  };

  const submit = () => {
    if (
      model === null ||
      !candidate ||
      !canManage ||
      blocked ||
      check !== "none" ||
      rereading ||
      lockedRef.current ||
      closingCard.current
    )
      return;
    if (form) {
      const errors = validateCandidateFields(candidate);
      setFieldErrors(errors);
      if (Object.keys(errors).length > 0) {
        setFeedback({
          message: errors.name ?? errors.id ?? "请修正基本信息后再保存。",
        });
        const fieldId = errors.name
          ? "recognition-configuration-name"
          : "recognition-configuration-id";
        window.requestAnimationFrame(() => {
          const element = document.getElementById(fieldId);
          element?.scrollIntoView?.({ block: "nearest" });
          element?.focus({ preventScroll: true });
        });
        return;
      }
    }
    const submissionId = newRequestId();
    if (submissionId === null) {
      setFeedback({ message: "暂不能提交。请刷新页面后重开卡片。" });
      return;
    }
    const command = {
      ...model.active,
      action,
      ...(entry.id === undefined ? {} : { id: entry.id }),
      ...(form ? { object: candidate } : {}),
    };
    if (
      new TextEncoder().encode(JSON.stringify({ ...command, submissionId }))
        .length > 16384
    ) {
      setFeedback({ message: "配置内容超过 16 KB。请精简条件组或描述。" });
      return;
    }
    const successMessage = `「${candidate.name.trim()}」${
      action === "edit" ? "已保存" : form ? `${verb}成功` : `已${verb}`
    }`;
    lockedRef.current = true;
    setLocked(true);
    setFeedback(null);
    submitRef.current = waitForRecognitionCommand({
      token,
      submissionId,
      command,
      reconcile: form,
      preflight: form
        ? undefined
        : async () => {
            const latest = await fetchRecognitionConfigurations(token);
            if (latest.ok) return null;
            if (latest.status === 401) return "unauthorized";
            if (latest.status === 403) return "forbidden";
            return "preflight_unavailable";
          },
      onSlow: () => setShowProgress(true),
      onConfirmed: (result) =>
        onConfirmed?.(result, {
          id: form ? candidate.id : (entry.id ?? candidate.id),
          action,
          sourceId: action === "copy" ? (entry.id ?? null) : null,
          expected: form
            ? { name: candidate.name.trimEnd(), enabled: candidate.enabled }
            : action === "enable" || action === "disable"
              ? { enabled: action === "enable" }
              : undefined,
        }),
      onOutcome: (result, dispatched) => {
        if (result !== "timeout" && result.state === "NOT_COMMITTED") {
          const { code } = result;
          if (code === "unauthorized" && dispatched) {
            signInAgain();
            return;
          }
          const formMissingClose =
            form && dispatched && code === "rules_object_not_found";
          if (
            !formMissingClose &&
            (form ||
              (!dispatched &&
                (code === "unauthorized" || code === "forbidden")))
          ) {
            setShowProgress(false);
            setLocked(false);
            lockedRef.current = false;
            if (
              code === "configuration_version_conflict" ||
              code === "configuration_unavailable"
            )
              setCheck("needed");
            if (code === "rules_object_not_found") setCheck("changed");
            const rejectionFeedback =
              code === "unauthorized"
                ? { message: rejection(result), signIn: true }
                : saveRejection(result);
            setFeedback(rejectionFeedback);
            if (form) {
              feedbackReturnRef.current =
                code === "rules_duplicate" ? "id" : "save";
              window.requestAnimationFrame(() =>
                feedbackCloseRef.current?.focus({ preventScroll: true }),
              );
            }
            return;
          }
        }
        const notice: RecognitionNotice =
          result === "timeout"
            ? { message: RECOGNITION_RETURN_TIMEOUT, tone: "warning" }
            : result.state === "COMMITTED"
              ? { message: successMessage }
              : form && result.code === "rules_object_not_found"
                ? {
                    message: `本次未保存：${rejection(result)}`,
                    tone: "warning",
                  }
                : { message: `未${verb}：${rejection(result)}`, tone: "error" };
        const removed =
          action === "remove" &&
          result !== "timeout" &&
          result.state === "COMMITTED";
        closingCard.current = true;
        beginClose(() => {
          onOutcome(notice, result !== "timeout" && dispatched, removed);
          onClose();
        });
      },
    });
  };

  if (!visible) return null;

  const ready = opening.state === "ready";
  const compact = !form && !blocked;
  const identity = compact
    ? `${model?.object.name ?? entry.rowName} · ${entry.id}`
    : null;
  const title = `${verb}识别配置`;
  const targetReached =
    !form &&
    ((action === "enable" && model?.object.enabled === true) ||
      (action === "disable" && model?.object.enabled === false));
  const canSubmit =
    ready &&
    !blocked &&
    !targetReached &&
    canManage &&
    check === "none" &&
    !rereading;
  const primaryLabel = form ? "保存" : `确认${verb}`;
  const workingLabel = form ? "正在保存" : `正在${verb}`;
  const dismissLabel = ready && !blocked ? "取消" : "关闭";
  const shown = "shown" in opening && opening.shown;

  return (
    <>
      <ModalCardShell
        layerRef={layerRef}
        closing={closing || handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={opening.state === "loading"}
        title={title}
        titleId={titleId}
        description={identity}
        closeLabel={`关闭${verb}`}
        closeDisabled={locked || closing}
        keepCloseStyle
        onRequestClose={close}
        cardClassName={[
          compact
            ? "mf-recognition-confirm"
            : "mf-rules-form-card mf-rules-form-card-complex mf-unified-card",
          !ready && !compact ? "mf-recognition-opening-short" : "",
          shown ? "mf-recognition-opening-transition" : "",
        ].join(" ")}
        bodyClassName="mf-rules-card-body"
        footer={
          <>
            {blocked && (
              <button
                type="button"
                className="mf-button mf-button-secondary"
                disabled={rereading}
                onClick={() => void rereadReferences()}
              >
                {rereading ? "重新读取中" : "重新读取引用"}
              </button>
            )}
            <button
              ref={dismiss}
              type="button"
              className={`mf-button ${ready && !blocked ? "mf-button-secondary" : "mf-button-primary"} mf-recognition-opening-dismiss`}
              disabled={locked || closing}
              onClick={close}
            >
              {dismissLabel}
            </button>
            {ready &&
              form &&
              check === "needed" &&
              !feedback?.signIn &&
              feedback === null && (
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  aria-busy={rereading || undefined}
                  onClick={() => void checkCurrent()}
                >
                  重新读取
                </button>
              )}
            {ready && !blocked && (
              <button
                ref={saveButtonRef}
                type="button"
                className={`mf-button ${action === "remove" ? "mf-button-danger" : "mf-button-primary"} mf-recognition-submit`}
                disabled={!canSubmit}
                aria-disabled={locked || closing || undefined}
                aria-busy={showProgress || undefined}
                aria-label={showProgress ? workingLabel : primaryLabel}
                data-pending={showProgress || undefined}
                onClick={submit}
              >
                <span aria-hidden="true" className="mf-recognition-idle-label">
                  {primaryLabel}
                </span>
                <span
                  aria-hidden="true"
                  className="mf-recognition-progress-label"
                >
                  <span className="mf-recognition-opening-spinner" />
                  {workingLabel}
                </span>
              </button>
            )}
          </>
        }
      >
        <div className="mf-recognition-opening-surface">
          {opening.state === "loading" && <OpeningState kind="loading" />}
          {leavingMark && <OpeningState kind="loading" leaving />}
          {(opening.state === "failed" || opening.state === "timeout") && (
            <div
              className={`mf-recognition-opening-content${shown ? " is-entering" : ""}`}
            >
              <OpeningState
                kind={opening.state}
                detail={
                  opening.state === "failed" ? openingMissingDetail : null
                }
              />
            </div>
          )}
          {ready && model && candidate && (
            <div
              className={`mf-recognition-opening-content${shown ? " is-entering" : ""}`}
            >
              {form ? (
                <div className="mf-recognition-edit-panes">
                  {action === "edit" && (
                    <div
                      role="tablist"
                      aria-label="识别配置视图"
                      className="mf-recognition-tabs"
                    >
                      <button
                        id={`${titleId}-settings-tab`}
                        type="button"
                        role="tab"
                        aria-selected={tab === "settings"}
                        aria-controls={`${titleId}-settings`}
                        disabled={locked}
                        onClick={() => setTab("settings")}
                      >
                        设置
                      </button>
                      <button
                        id={`${titleId}-flow-tab`}
                        type="button"
                        role="tab"
                        aria-selected={tab === "flow"}
                        aria-controls={`${titleId}-flow`}
                        disabled={locked}
                        onClick={() => setTab("flow")}
                      >
                        完整流程检查
                      </button>
                    </div>
                  )}
                  {feedback && (
                    <div
                      className={`mf-recognition-refusal ${feedback.tone ?? ""}`}
                      role={feedback.tone === "success" ? "status" : "alert"}
                    >
                      <span aria-hidden="true">
                        {feedback.tone === "success" ? "✓" : "!"}
                      </span>
                      <div>
                        <strong>{feedback.title ?? "未保存"}</strong>
                        <p>{feedback.message}</p>
                      </div>
                      <button
                        ref={feedbackCloseRef}
                        type="button"
                        className="mf-modal-close"
                        aria-label="关闭保存提示"
                        onClick={() => {
                          setFeedback(null);
                          const target = feedbackReturnRef.current;
                          feedbackReturnRef.current = null;
                          window.requestAnimationFrame(() => {
                            if (target === "id") {
                              document
                                .getElementById("recognition-configuration-id")
                                ?.focus({ preventScroll: true });
                            } else {
                              saveButtonRef.current?.focus({
                                preventScroll: true,
                              });
                            }
                          });
                        }}
                      >
                        ×
                      </button>
                      {check === "needed" && !feedback?.signIn && (
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          aria-busy={rereading || undefined}
                          onClick={() => void checkCurrent()}
                        >
                          重新读取
                        </button>
                      )}
                      {feedback?.signIn && (
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          onClick={signInAgain}
                        >
                          重新登录
                        </button>
                      )}
                    </div>
                  )}
                  <ScrollRegion
                    className="mf-rules-card-scroll"
                    frameClassName="mf-rules-card-scroll-frame"
                    axis="y"
                    label={tab === "flow" ? "完整流程检查" : "识别配置设置"}
                    focusable
                  >
                    <div
                      id={`${titleId}-settings`}
                      role={action === "edit" ? "tabpanel" : undefined}
                      aria-labelledby={
                        action === "edit"
                          ? `${titleId}-settings-tab`
                          : undefined
                      }
                      hidden={tab !== "settings"}
                    >
                      <RecognitionConfigurationForm
                        value={candidate}
                        model={model}
                        editing={action === "edit"}
                        disabled={locked || !canManage}
                        fieldErrors={fieldErrors}
                        onFieldBlur={(field) => {
                          const candidateValue = draft ?? model.object;
                          const errors =
                            validateCandidateFields(candidateValue);
                          setFieldErrors((previous) => {
                            const next = { ...previous };
                            delete next[field];
                            if (errors[field] !== undefined) {
                              next[field] = errors[field]!;
                            }
                            return next;
                          });
                        }}
                        onChange={(next, field) => {
                          setDraft(next);
                          if (field !== undefined) {
                            setFieldErrors((previous) => {
                              if (previous[field] === undefined)
                                return previous;
                              const nextErrors = { ...previous };
                              delete nextErrors[field];
                              return nextErrors;
                            });
                            setFeedback((previous) =>
                              previous !== null && previous.title === undefined
                                ? null
                                : previous,
                            );
                          }
                        }}
                      />
                    </div>
                    {action === "edit" && (
                      <div
                        id={`${titleId}-flow`}
                        role="tabpanel"
                        aria-labelledby={`${titleId}-flow-tab`}
                        hidden={tab !== "flow"}
                      >
                        <RulesCompleteFlowCheck
                          token={token}
                          observedActive={observedActive}
                          active={tab === "flow"}
                        />
                      </div>
                    )}
                  </ScrollRegion>
                </div>
              ) : targetReached ? (
                <div className="mf-recognition-confirm-body">
                  <p>
                    「{candidate.name}」 · <code>{candidate.id}</code>
                  </p>
                  <p>{action === "enable" ? "已启用" : "已停用"}</p>
                  <p>当前状态已达到本次操作意图。</p>
                </div>
              ) : compact ? (
                <p
                  className="mf-recognition-confirm-summary"
                  role={feedback ? "alert" : undefined}
                >
                  {feedback?.message ??
                    (action === "enable"
                      ? "启用后，新任务可使用这条配置匹配文件。"
                      : action === "disable"
                        ? "停用后，新任务不再使用这条配置匹配文件。"
                        : "移除后，此配置将从清单中删除。")}
                </p>
              ) : (
                <div className="mf-recognition-confirm-body">
                  <p>
                    「{candidate.name}」 · <code>{candidate.id}</code>
                  </p>
                  <p>仍有引用。请先改指或解除引用。</p>
                  <ul>
                    {model.references.map((item) => (
                      <li key={`${item.section}:${item.id}`}>
                        {item.label} · {item.id}
                      </li>
                    ))}
                  </ul>
                  {model.truncated && <p>仅显示部分引用。</p>}
                  {feedback && <p role="alert">{feedback.message}</p>}
                </div>
              )}
            </div>
          )}
        </div>
      </ModalCardShell>
      {handoff.confirmVisible && (
        <FormDiscardConfirmation
          active={handoff.confirmActive}
          exiting={handoff.confirmExiting}
          onContinue={handoff.continueEditing}
          onDiscard={handoff.discardAndExit}
        />
      )}
    </>
  );
}

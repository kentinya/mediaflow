import "./policy-card.css";
import { useEffect, useId, useRef, useState } from "react";
import {
  authorityIdentity,
  ruleCandidateFields,
  ruleFailureCopy,
  validateRuleCandidate,
  type ActiveAuthorityIdentity,
  type RuleFormAuthority,
  type RuleObjectProjection,
  type RuleReferenceImpact,
} from "../../entities/rules/rules-form";
import {
  RULE_FAMILY_LABELS,
  type RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import {
  fetchRuleCopy,
  fetchRuleDisableImpact,
  fetchRuleEdit,
  fetchRuleFormAuthority,
  fetchRuleImpact,
  fetchRulesInventory,
  reconcileRulePolicyCommand,
  submitRulePolicyCommand,
} from "../../shared/api/api-client";
import { ApiReadError } from "../../shared/api/api-errors";
import { newRequestId } from "../../shared/api/request-id";
import { authStore } from "../../shared/api/auth-store";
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
import type { RecognitionNotice } from "./RecognitionConfigurationCard";
import { OpeningState } from "./RecognitionConfigurationRead";
import { MetadataDiagnostics } from "./MetadataDiagnostics";
import { RulesObjectForm, type FormValues } from "./RulesObjectForm";
import { RulesObjectTestPanel } from "./RulesObjectTestPanel";
import {
  RECOGNITION_RETURN_TIMEOUT,
  waitForRulesCommand,
} from "./recognition-command-feedback";
import { startCardOpening } from "../../shared/ui/card-opening";
import {
  clearPolicyDraft,
  isPolicyForm,
  readPolicyDraft,
  storePolicyDraft,
  type PolicyDraftRead,
  type RulePolicyAction,
} from "./rules-policy-session";
import {
  rememberRulesDirectCard,
  type RulesConfirmedCallback,
} from "./rules-card-session";
import { useSilentOpeningEscape } from "../../shared/ui/opening-escape";

const VERB = {
  create: "添加",
  edit: "编辑",
  copy: "复制",
  enable: "启用",
  disable: "停用",
  remove: "移除",
};

interface PolicyOpeningData extends PolicyDraftRead {
  name: string;
  authority?: RuleFormAuthority;
  values?: FormValues;
  references?: RuleReferenceImpact;
}

function authorityMatches(
  expected: ActiveAuthorityIdentity,
  current: ActiveAuthorityIdentity,
) {
  return (
    expected.expectedRevisionId === current.expectedRevisionId &&
    expected.expectedVersion === current.expectedVersion &&
    expected.expectedDigest === current.expectedDigest
  );
}

async function readPolicyCard(
  token: string | null,
  entry: RulePolicyAction,
): Promise<PolicyOpeningData> {
  const { family, mode } = entry;
  if (!isPolicyForm(entry)) {
    const read =
      mode === "remove"
        ? fetchRuleImpact
        : mode === "disable"
          ? fetchRuleDisableImpact
          : fetchRuleEdit;
    const response = await read(token, family, entry.objectId);
    if (!response.ok) throw response.status;
    const { model } = response;
    if (model.family !== family || model.value.id !== entry.objectId) throw 404;
    return {
      baseline: authorityIdentity(model.active),
      name: String(model.value.name ?? entry.rowName),
      subjectDigest: model.subjectDigest,
      references: mode === "enable" ? undefined : model.references,
      values: { ...model.value },
    };
  }

  if (entry.mode === "create") {
    const read = await fetchRuleFormAuthority(token);
    if (!read.ok) throw read.status;
    const authority = read.model;
    const values = authority.families[family].values;
    return {
      authority,
      baseline: authorityIdentity(authority.active),
      values: { ...values },
      name: String(values.name ?? values.id ?? ""),
      subjectDigest: null,
    };
  }

  const objectRead =
    entry.mode === "edit"
      ? await fetchRuleEdit(token, family, entry.objectId)
      : await fetchRuleCopy(token, family, entry.sourceId);
  if (!objectRead.ok) throw objectRead.status;
  const projection: RuleObjectProjection = objectRead.model;
  if (
    projection.family !== family ||
    (entry.mode === "copy" && projection.sourceId !== entry.sourceId)
  ) {
    throw 404;
  }
  let authority = projection.formAuthority;
  if (authority === undefined) {
    const read = await fetchRuleFormAuthority(token);
    if (!read.ok) throw read.status;
    authority = read.model;
  }
  const baseline = authorityIdentity(authority.active);
  if (!authorityMatches(baseline, authorityIdentity(projection.active)))
    throw 409;
  const values = projection.value;
  return {
    authority,
    baseline,
    values: { ...values },
    name: String(projection.sourceName ?? values.name ?? values.id ?? ""),
    subjectDigest: projection.subjectDigest ?? null,
  };
}

function policyFailure(code: string, family: RulePolicyAction["family"]) {
  switch (code) {
    case "configuration_version_conflict":
      return "配置已更新。请核对当前配置后再操作。";
    case "rules_duplicate":
      return "本次未保存：ID 已存在，请更换 ID。";
    case "rules_object_referenced":
      return "仍有引用。请重新打开查看引用并先处理依赖。";
    case "rules_object_not_found":
      return "对象已被其他操作移除。请关闭卡片后刷新清单。";
    case "configuration_unavailable":
      return "生效配置不可用。请在系统设置恢复后重新读取。";
    case "rules_persistence_failed":
      return "配置写入失败，本次未发布。请检查配置存储后再操作。";
    case "rules_runtime_failed":
      return "新配置无法切换生效。原配置仍在使用，请检查服务状态。";
    case "preflight_unavailable":
      return "无法读取最新配置，本次未提交。请稍后重新打开确认。";
    case "forbidden":
      return "当前账号没有提交权限。请联系管理员。";
    case "unauthorized":
      return "登录已过期，本次未执行。请重新登录。";
    case "rules_validation_failed":
      return "整套配置未通过校验。请检查策略的设置和引用。";
    case "rules_invalid_field":
      return family === "namingPolicies"
        ? "命名规则有无效字段。请检查模板及变量设置。"
        : family === "classificationPolicies"
          ? "分类规则有无效字段。请检查匹配条件和相对目录。"
          : "字段不合法。请检查设置后再保存。";
    default:
      return ruleFailureCopy(code);
  }
}

type Opening =
  | { kind: "reading" | "loading" }
  | { kind: "ready"; model: PolicyOpeningData; shown: boolean }
  | { kind: "failed" | "timeout"; shown: boolean };

export function RulesObjectCard({
  session,
  token,
  principal,
  canManage,
  observedActive,
  onClose,
  onOutcome,
  onConfirmed,
  onOpeningMissing,
  onDraftRuleAdded,
  onGuardChange,
}: {
  session: RulePolicyAction;
  token: string | null;
  principal: string;
  canManage: boolean;
  observedActive: RulesWorkspaceModel["active"];
  onClose: () => void;
  onDraftRuleAdded: (name: string) => void;
  onConfirmed?: RulesConfirmedCallback;
  onOpeningMissing?: (target: {
    readonly id: string;
    readonly action: "edit" | "copy" | "remove" | "enable" | "disable";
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
  const openingEntry = useRef(session);
  const { mode, family } = session;
  const label = RULE_FAMILY_LABELS[family];
  const verb = VERB[mode];
  const form = isPolicyForm(session);
  const titleId = useId();
  const expiredSignIn = useExpiredSignIn();
  const { closing, beginClose } = useModalCardExit();
  const [restored] = useState(() =>
    isPolicyForm(session) ? readPolicyDraft(principal, session) : null,
  );
  const pairedRead = useRef<PolicyDraftRead | null>(restored?.read ?? null);
  const retainedRefusal = useRef(restored?.refusal);
  const [opening, setOpening] = useState<Opening>({ kind: "reading" });
  const [openingMissingDetail, setOpeningMissingDetail] = useState<
    string | null
  >(null);
  const [override, setOverride] = useState<PolicyOpeningData | null>(null);
  const model = override ?? (opening.kind === "ready" ? opening.model : null);
  const [draft, setDraft] = useState<FormValues | null>(
    restored?.values ?? null,
  );
  const values = draft ?? model?.values;
  const [check, setCheck] = useState<"none" | "needed" | "changed" | "missing">(
    "none",
  );
  const [comparison, setComparison] = useState<PolicyOpeningData | null>(null);
  const [reviewingCurrent, setReviewingCurrent] = useState(false);
  const [rereading, setRereading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [focusFeedback, setFocusFeedback] = useState(0);
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [issues, setIssues] = useState<ReadonlyMap<string, string>>(new Map());
  const [panel, setPanel] = useState<"settings" | "test">("settings");
  const hasTestPanel = family !== "organizePolicies" && form;
  const [subdialogOpen, setSubdialogOpen] = useState(false);
  const [locked, setLocked] = useState(false);
  const [progress, setProgress] = useState(false);
  const [leavingMark, setLeavingMark] = useState(false);
  const lockedRef = useRef(false);
  const rereadRunRef = useRef(0);
  const saveButtonRef = useRef<HTMLButtonElement | null>(null);
  const feedbackCloseRef = useRef<HTMLButtonElement | null>(null);
  const feedbackReturnRef = useRef<"id" | "save" | null>(null);
  const ended = useRef(false);
  const openingCancel = useRef<(() => void) | null>(null);
  const submissionCancel = useRef<(() => void) | null>(null);
  const ready = opening.kind === "ready";
  const visible = opening.kind !== "reading";
  const blocked = !form && model?.references?.removalBlocked === true;
  const compact = !ready || (!form && !blocked);
  const shown = "shown" in opening && opening.shown;

  useEffect(() => {
    ended.current = false;
    const started = startCardOpening(
      () => readPolicyCard(token, openingEntry.current),
      () => setOpening({ kind: "loading" }),
      (result) => {
        if (result.kind === "failed" && result.error === 401) {
          expiredSignIn({
            nextAction: "请重新登录后从清单重新打开。",
          });
          return;
        }
        if (result.kind === "failed" && result.error === 404) {
          const missingEntry = openingEntry.current;
          const missingDetail =
            missingEntry.mode === "copy"
              ? "复制源已不在当前配置中"
              : missingEntry.mode === "edit"
                ? "要编辑的对象已不在当前配置中"
                : "对象已不在当前配置中";
          setOpeningMissingDetail(missingDetail);
          if (
            missingEntry.mode === "copy" ||
            missingEntry.mode === "edit" ||
            missingEntry.mode === "enable" ||
            missingEntry.mode === "disable" ||
            missingEntry.mode === "remove"
          ) {
            onOpeningMissing?.({
              id:
                missingEntry.mode === "copy"
                  ? missingEntry.sourceId
                  : missingEntry.objectId,
              action: missingEntry.mode,
              sourceId:
                missingEntry.mode === "copy" ? missingEntry.sourceId : null,
            });
          }
        }
        if (result.kind === "ready" && restored) {
          const code = authorityMatches(
            restored.read.baseline,
            result.value.baseline,
          )
            ? restored.refusal
            : "configuration_version_conflict";
          if (restored.refusal === "unauthorized") {
            setCheck("needed");
            setFeedback("上次未执行。输入已保留，请先核对当前配置。");
          } else if (code) {
            if (
              code === "configuration_version_conflict" ||
              code === "configuration_unavailable"
            )
              setCheck("needed");
            if (code === "rules_object_not_found") setCheck("missing");
            setFeedback(policyFailure(code, family));
          }
        }
        const shown = result.kind === "timeout" || result.shown;
        setLeavingMark(shown);
        setOpening(
          result.kind === "ready"
            ? { kind: "ready", model: result.value, shown }
            : { kind: result.kind, shown },
        );
      },
    );
    openingCancel.current = started.cancel;
    return () => {
      ended.current = true;
      started.cancel();
      submissionCancel.current?.();
    };
  }, [expiredSignIn, family, onOpeningMissing, restored, token]);

  useEffect(() => {
    if (!leavingMark) return;
    const timer = setTimeout(() => setLeavingMark(false), 260);
    return () => clearTimeout(timer);
  }, [leavingMark]);

  const dirty =
    !!draft &&
    (check !== "none" ||
      JSON.stringify(draft) !== JSON.stringify(model?.values));
  const clearDraft = () => {
    pairedRead.current = null;
    retainedRefusal.current = undefined;
    if (isPolicyForm(session)) clearPolicyDraft(principal, session);
    setDraft(null);
  };
  const setPaired = (next: PolicyOpeningData) => {
    const read: PolicyDraftRead = {
      baseline: next.baseline,
      subjectDigest: next.subjectDigest,
    };
    pairedRead.current = read;
  };
  const retainDraft = (
    candidate: FormValues,
    read: PolicyDraftRead,
    refusal?: string,
  ) => {
    if (!isPolicyForm(session)) return;
    pairedRead.current = read;
    retainedRefusal.current = refusal;
    storePolicyDraft(principal, session, candidate, read, refusal);
    setDraft(candidate);
  };
  const formRef = useRef<HTMLDivElement | null>(null);
  const navigation = useRetainedFormNavigation({
    shouldBlock: () => !ended.current && lockedRef.current,
    isBusy: () => lockedRef.current,
    enableBeforeUnload: () => !ended.current && lockedRef.current,
  });
  const handoff = useFormExitHandoff({
    isDirty: () => dirty,
    isBusy: () => lockedRef.current,
    formRef,
    onDiscard: clearDraft,
    onContinue: navigation.clear,
    exit: (intent, kind) => {
      ended.current = true;
      openingCancel.current?.();
      if (kind === "clean") {
        clearDraft();
        beginClose(intent);
      } else intent();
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
      if (isPolicyForm(session) && authStore.getToken() === token) {
        clearPolicyDraft(principal, session);
      }
    },
    [principal, session, token],
  );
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
    if (lockedRef.current || ended.current || subdialogOpen) return;
    handoff.requestExit(onClose);
  };
  useSilentOpeningEscape(
    opening.kind === "reading" ? "reading" : "ready",
    () => {
      ended.current = true;
      openingCancel.current?.();
      onClose();
    },
  );
  const { layerRef } = useModalLayer({
    active: visible && handoff.formActive,
    scrollLock: visible,
    fallbackFocusId: "rules-family-title",
    onEscape: close,
    escapeDisabled: () =>
      lockedRef.current || subdialogOpen || !handoff.formActive,
  });
  useEffect(() => {
    formRef.current = layerRef.current;
  });

  const dismiss = useRef<HTMLButtonElement | null>(null);
  const feedbackRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!visible) return;
    layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [layerRef, visible]);
  useEffect(() => {
    if (focusFeedback) feedbackRef.current?.focus();
  }, [focusFeedback]);

  const signInAgain = () => {
    const basis = pairedRead.current ?? model;
    if (values && basis) retainDraft(values, basis, "unauthorized");
    if (isPolicyForm(session)) {
      rememberRulesDirectCard({ kind: "policy", session });
    }
    ended.current = true;
    expiredSignIn({
      nextAction: form
        ? "请重新登录后核对当前配置。"
        : "请重新登录后从清单重新选择。",
    });
  };

  const reread = async () => {
    const basis = pairedRead.current ?? model;
    const run = ++rereadRunRef.current;
    setRereading(true);
    try {
      const latest = await readPolicyCard(token, session);
      if (ended.current || run !== rereadRunRef.current) return;
      if (!form) {
        setOverride(latest);
        setFeedback(null);
        return;
      }
      if (!values || !basis) return;
      const unchangedSource =
        mode === "create" ||
        authorityMatches(latest.baseline, basis.baseline) ||
        (latest.subjectDigest !== null &&
          latest.subjectDigest === basis.subjectDigest);
      if (mode === "copy" && !unchangedSource && latest.values) {
        const refilled: FormValues = {
          ...latest.values,
          id: values.id,
          ...(latest.values.name !== undefined || values.name !== undefined
            ? { name: values.name ?? latest.values.name }
            : {}),
        };
        retainDraft(refilled, latest);
        setOverride(latest);
        setCheck("none");
        setFeedback(
          "已核对当前配置。已更新复制源设置，副本名称与 ID 已保留，请确认后保存。",
        );
        window.requestAnimationFrame(() =>
          saveButtonRef.current?.focus({ preventScroll: true }),
        );
        return;
      }
      if (unchangedSource) {
        const editableId = String(values.id ?? "");
        if (
          (mode === "create" || mode === "copy") &&
          editableId.trim() !== ""
        ) {
          const exact = await fetchRulesInventory(token, {
            family,
            id: editableId,
          });
          if (ended.current || run !== rereadRunRef.current) return;
          if (exact.active === null) {
            setCheck("needed");
            setFeedback("未能核对当前配置，请稍后重试。");
            return;
          }
          if (exact.active.sequence !== latest.baseline.expectedVersion) {
            setCheck("needed");
            setFeedback("读取期间配置再次变化，请重新读取。");
            return;
          }
          if (exact.sections[family].length > 0) {
            setOverride(latest);
            setPaired(latest);
            setCheck("needed");
            setFeedback("本次未保存：ID 已存在，请更换 ID 后重新读取。");
            return;
          }
        }
        retainDraft(values, latest);
        setOverride(latest);
        setCheck("none");
        setFeedback("已核对当前配置。输入已保留，请确认后保存。");
        window.requestAnimationFrame(() =>
          saveButtonRef.current?.focus({ preventScroll: true }),
        );
        return;
      }
      setComparison(latest);
      setCheck("changed");
      setFeedback(
        mode === "edit"
          ? "对象已修改。请关闭卡片后重新打开，核对当前值再继续。"
          : "对象已修改。请先查看当前值，再重新处理改动。",
      );
    } catch (error) {
      if (ended.current || run !== rereadRunRef.current) return;
      if (error === 401) {
        setSignInNeeded(true);
        setFeedback(policyFailure("unauthorized", family));
      } else if (error === 404) {
        if (form) setCheck("missing");
        setFeedback(
          mode === "copy"
            ? "复制源已不在当前配置中。请关闭卡片后从清单重新选择。"
            : "对象已不在当前配置中。请关闭卡片后从清单重新选择。",
        );
        if (!form) {
          setOverride(null);
          setOpening({ kind: "failed", shown: false });
        }
      } else {
        setFeedback(
          form
            ? "未能核对当前配置，请稍后重试。"
            : "未能重新读取引用，请稍后重试。",
        );
      }
    } finally {
      if (!ended.current && run === rereadRunRef.current) setRereading(false);
    }
  };

  const validateBlurredField = (event: React.FocusEvent<HTMLDivElement>) => {
    if (!form || !values || !model?.authority) return;
    const target = event.target as HTMLElement;
    const prefix = `mf-rules-form-${family}-`;
    if (!target.id.startsWith(prefix)) return;
    const field = target.id.slice(prefix.length);
    const all = validateRuleCandidate(
      family,
      ruleCandidateFields(family, values),
      model.authority,
    );
    setIssues((previous) => {
      const next = new Map(previous);
      for (const key of [...next.keys()]) {
        if (
          key === field ||
          key.startsWith(`${field}.`) ||
          key.startsWith(`${field}[`) ||
          field.startsWith(`${key}.`)
        ) {
          next.delete(key);
        }
      }
      for (const issue of all) {
        if (
          issue.field === field ||
          issue.field.startsWith(`${field}.`) ||
          issue.field.startsWith(`${field}[`) ||
          field.startsWith(`${issue.field}.`)
        ) {
          next.set(issue.field, issue.message);
        }
      }
      return next;
    });
  };

  const targetReached =
    !form &&
    ((mode === "enable" && model?.values?.enabled === true) ||
      (mode === "disable" && model?.values?.enabled === false));
  const canSubmit =
    ready &&
    canManage &&
    !blocked &&
    !targetReached &&
    check === "none" &&
    !rereading &&
    !signInNeeded &&
    !subdialogOpen;
  const submit = () => {
    if (!canSubmit || !model || lockedRef.current || ended.current) return;
    const object =
      form && values ? ruleCandidateFields(family, values) : undefined;
    if (object && model.authority) {
      const problems = validateRuleCandidate(family, object, model.authority);
      setIssues(
        new Map(problems.map((problem) => [problem.field, problem.message])),
      );
      if (problems.length) {
        setPanel("settings");
        setFeedback(problems[0].message);
        const first = problems[0]!;
        window.requestAnimationFrame(() => {
          const field =
            document.getElementById(`mf-rules-form-${family}-${first.field}`) ??
            document.querySelector<HTMLElement>(
              ".mf-recognition-opening-content [aria-invalid='true']",
            );
          field?.scrollIntoView?.({ block: "nearest" });
          field?.focus({ preventScroll: true });
        });
        return;
      }
    }
    const submissionId = newRequestId();
    if (!submissionId) {
      setFeedback("暂不能提交。请重开卡片。");
      return;
    }
    const id =
      mode === "create"
        ? undefined
        : mode === "copy"
          ? session.sourceId
          : session.objectId;
    const command = {
      action: mode,
      family,
      id,
      object,
      active: model.baseline,
    };
    if (
      new TextEncoder().encode(
        JSON.stringify({
          ...model.baseline,
          object,
          submissionId,
          ...(mode === "copy" ? { sourceId: id } : {}),
        }),
      ).length > 16384
    ) {
      setFeedback("配置内容超过 16 KB。请精简输入后保存。");
      return;
    }
    const name = String(object?.name || object?.id || model.name || id);
    lockedRef.current = true;
    setLocked(true);
    setFeedback(null);
    const confirmedId = form
      ? String(object?.id ?? values?.id ?? "")
      : session.objectId;
    submissionCancel.current = waitForRulesCommand({
      send: () => submitRulePolicyCommand(token, submissionId, command),
      read: form
        ? (signal) => reconcileRulePolicyCommand(token, submissionId, signal)
        : undefined,
      preflight: form
        ? undefined
        : async () => {
            try {
              const latest = await fetchRulesInventory(token, { family });
              if (!latest.available) return "preflight_unavailable";
              return latest.canManage ? null : "forbidden";
            } catch (error) {
              if (error instanceof ApiReadError) {
                if (error.category === "unauthorized") return "unauthorized";
                if (error.category === "forbidden") return "forbidden";
              }
              return "preflight_unavailable";
            }
          },
      onSlow: () => setProgress(true),
      onConfirmed: (result) =>
        onConfirmed?.(result, {
          id: confirmedId,
          action: mode,
          sourceId: mode === "copy" ? session.sourceId : null,
          expected: form
            ? {
                name: String(object?.name ?? values?.name ?? "").trimEnd(),
                ...(typeof values?.enabled === "boolean"
                  ? { enabled: values.enabled }
                  : {}),
              }
            : mode === "enable" || mode === "disable"
              ? { enabled: mode === "enable" }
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
            if (form && values) retainDraft(values, model, code);
            lockedRef.current = false;
            setLocked(false);
            setProgress(false);
            setFeedback(policyFailure(code, family));
            if (form) {
              feedbackReturnRef.current =
                code === "rules_duplicate" ? "id" : "save";
              window.requestAnimationFrame(() =>
                feedbackCloseRef.current?.focus({ preventScroll: true }),
              );
            } else {
              setFocusFeedback((count) => count + 1);
            }
            if (code === "unauthorized") setSignInNeeded(true);
            if (code === "rules_object_not_found") {
              setCheck("missing");
              setPanel("settings");
            }
            if (
              code === "configuration_version_conflict" ||
              code === "configuration_unavailable"
            ) {
              setCheck("needed");
              setPanel("settings");
            }
            if (code === "rules_invalid_field" || code === "rules_duplicate")
              setPanel("settings");
            return;
          }
        }
        const committed = result !== "timeout" && result.state === "COMMITTED";
        const notice: RecognitionNotice =
          result === "timeout"
            ? { message: RECOGNITION_RETURN_TIMEOUT, tone: "warning" }
            : committed
              ? {
                  message: `「${name}」${mode === "edit" ? "已保存" : form ? `${verb}成功` : `已${verb}`}`,
                }
              : result.state === "NOT_COMMITTED" &&
                  form &&
                  result.code === "rules_object_not_found"
                ? {
                    message: `本次未保存：${policyFailure(result.code, family)}`,
                    tone: "warning",
                  }
                : {
                    message: `未${verb}：${policyFailure(result.code, family)}`,
                    tone: "error",
                  };
        ended.current = true;
        if (form) clearPolicyDraft(principal, session);
        beginClose(() => {
          onOutcome(
            notice,
            result !== "timeout" && dispatched,
            committed && mode === "remove",
          );
          onClose();
        });
      },
    });
  };

  if (!visible) return null;
  const title = `${verb}${label}${ready && form && mode !== "create" && model?.name ? ` · ${model.name}` : ""}`;
  const dismissLabel = ready && !blocked ? "取消" : "关闭";
  const primaryLabel = form ? "保存" : `确认${verb}`;
  const workingLabel = form ? "正在保存" : `正在${verb}`;
  const formValues = reviewingCurrent ? comparison?.values : values;
  const authority = reviewingCurrent ? comparison?.authority : model?.authority;
  const id =
    mode === "create"
      ? null
      : mode === "copy"
        ? session.sourceId
        : session.objectId;

  return (
    <>
      <ModalCardShell
        layerRef={layerRef}
        closing={closing || handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={opening.kind === "loading"}
        title={title}
        titleId={titleId}
        description={
          ready && !form && !blocked ? `${model?.name} · ${id}` : null
        }
        closeLabel={form ? "关闭规则表单" : `关闭${verb}`}
        closeDisabled={locked || closing}
        keepCloseStyle
        onRequestClose={close}
        cardClassName={`mf-rules-form-card mf-unified-card mf-policy-card ${form ? "mf-unified-policy-card" : ""} ${compact && !form ? "mf-recognition-confirm" : "mf-rules-form-card-complex"} ${!ready ? "mf-recognition-opening-short" : ""} ${shown ? "mf-recognition-opening-transition" : ""}`}
        bodyClassName="mf-rules-card-body"
        footer={
          <>
            {blocked && (
              <button
                type="button"
                className="mf-button mf-button-secondary"
                disabled={rereading}
                onClick={() => void reread()}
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
            {check === "needed" && !signInNeeded && !feedback && (
              <button
                type="button"
                className="mf-button mf-button-secondary"
                aria-busy={rereading || undefined}
                onClick={() => void reread()}
              >
                重新读取
              </button>
            )}
            {check === "changed" && (
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={() => {
                  if (!reviewingCurrent) {
                    setReviewingCurrent(true);
                    setPanel("settings");
                  } else if (comparison) {
                    setOverride(comparison);
                    clearDraft();
                    setComparison(null);
                    setFeedback(null);
                    setIssues(new Map());
                    setReviewingCurrent(false);
                    setCheck("none");
                  }
                }}
              >
                {reviewingCurrent ? "采用当前值" : "查看当前值"}
              </button>
            )}
            {ready && !blocked && (canManage || !form) && (
              <button
                ref={saveButtonRef}
                type="button"
                className={`mf-button ${mode === "remove" ? "mf-button-danger" : "mf-button-primary"} mf-recognition-submit`}
                disabled={!canSubmit}
                aria-disabled={locked || closing || undefined}
                aria-busy={progress || undefined}
                aria-label={progress ? workingLabel : primaryLabel}
                data-pending={progress || undefined}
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
          {opening.kind === "loading" && <OpeningState kind="loading" />}
          {leavingMark && <OpeningState kind="loading" leaving />}
          {(opening.kind === "failed" || opening.kind === "timeout") && (
            <div
              className={`mf-recognition-opening-content${shown ? " is-entering" : ""}`}
            >
              <OpeningState
                kind={opening.kind}
                detail={opening.kind === "failed" ? openingMissingDetail : null}
              />
            </div>
          )}
          {ready && (
            <div
              className={`mf-recognition-opening-content${shown ? " is-entering" : ""}`}
            >
              {form && formValues && authority && model ? (
                <div className="mf-recognition-edit-panes">
                  {hasTestPanel && (
                    <div
                      className="mf-recognition-tabs"
                      role="tablist"
                      aria-label="卡片区域"
                    >
                      {(["settings", "test"] as const).map((tab) => (
                        <button
                          key={tab}
                          id={`${titleId}-${tab}-tab`}
                          type="button"
                          role="tab"
                          aria-selected={panel === tab}
                          aria-controls={`${titleId}-${tab}`}
                          disabled={
                            locked ||
                            reviewingCurrent ||
                            (tab === "test" && check !== "none")
                          }
                          onClick={() => setPanel(tab)}
                        >
                          {tab === "settings" ? "设置" : "单项测试"}
                        </button>
                      ))}
                    </div>
                  )}
                  {(feedback || !canManage) && (
                    <div
                      ref={feedbackRef}
                      tabIndex={-1}
                      className="mf-recognition-refusal"
                      role={
                        check === "none" && feedback?.startsWith("已核对")
                          ? "status"
                          : "alert"
                      }
                    >
                      <span aria-hidden="true">!</span>
                      <div>
                        <p>{feedback ?? "当前账号只能查看。"}</p>
                        {check === "needed" && !signInNeeded && (
                          <button
                            type="button"
                            className="mf-button mf-button-secondary"
                            aria-busy={rereading || undefined}
                            onClick={() => void reread()}
                          >
                            重新读取
                          </button>
                        )}
                        {signInNeeded && (
                          <button
                            type="button"
                            className="mf-button mf-button-secondary"
                            onClick={signInAgain}
                          >
                            重新登录
                          </button>
                        )}
                      </div>
                      {feedback !== null && (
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
                                  .getElementById(`mf-rules-form-${family}-id`)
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
                      )}
                    </div>
                  )}
                  <ScrollRegion
                    className="mf-rules-card-scroll"
                    frameClassName="mf-rules-card-scroll-frame"
                    axis="y"
                  >
                    <div
                      id={`${titleId}-settings`}
                      role={hasTestPanel ? "tabpanel" : undefined}
                      aria-labelledby={
                        hasTestPanel ? `${titleId}-settings-tab` : undefined
                      }
                      hidden={panel !== "settings"}
                      onBlurCapture={validateBlurredField}
                    >
                      <RulesObjectForm
                        family={family}
                        authority={authority}
                        values={formValues}
                        issues={reviewingCurrent ? new Map() : issues}
                        editing={mode === "edit"}
                        disabled={
                          !canManage || locked || rereading || reviewingCurrent
                        }
                        onSubdialogChange={setSubdialogOpen}
                        onDraftRuleAdded={onDraftRuleAdded}
                        onChange={(field, value) => {
                          const next = { ...formValues, [field]: value };
                          if (
                            check === "none" &&
                            JSON.stringify(next) ===
                              JSON.stringify(model.values)
                          )
                            clearDraft();
                          else
                            retainDraft(
                              next,
                              pairedRead.current ?? model,
                              retainedRefusal.current,
                            );
                          if (issues.size) {
                            setIssues((previous) => {
                              if (previous.size === 0) return previous;
                              const nextIssues = new Map(previous);
                              for (const key of [...nextIssues.keys()]) {
                                if (
                                  key === field ||
                                  key.startsWith(`${field}.`) ||
                                  key.startsWith(`${field}[`) ||
                                  field.startsWith(`${key}.`)
                                ) {
                                  nextIssues.delete(key);
                                }
                              }
                              return nextIssues;
                            });
                            setFeedback(null);
                          }
                        }}
                      />
                    </div>
                    {hasTestPanel && (
                      <div
                        id={`${titleId}-test`}
                        role="tabpanel"
                        aria-labelledby={`${titleId}-test-tab`}
                        hidden={panel !== "test"}
                      >
                        {family === "metadataPolicies" ? (
                          <MetadataDiagnostics
                            token={token ?? ""}
                            authority={authority}
                            values={formValues}
                            objectId={mode === "edit" ? session.objectId : null}
                            observedActive={observedActive}
                          />
                        ) : (
                          <RulesObjectTestPanel
                            token={token ?? ""}
                            family={family}
                            authority={authority}
                            values={formValues}
                            objectId={mode === "edit" ? session.objectId : null}
                            publicationEpoch={model.baseline.expectedVersion}
                          />
                        )}
                      </div>
                    )}
                  </ScrollRegion>
                </div>
              ) : blocked ? (
                <div className="mf-recognition-confirm-body">
                  <p>
                    「{model?.name}」 · <code>{id}</code>
                  </p>
                  <p>仍有引用。请先改指或解除引用。</p>
                  <ul>
                    {model?.references?.items.map((item) => (
                      <li key={`${item.section}:${item.id}:${item.field}`}>
                        {item.label} · {item.id}
                      </li>
                    ))}
                  </ul>
                  {model?.references?.truncated && <p>仅显示部分引用。</p>}
                  {feedback && <p role="alert">{feedback}</p>}
                </div>
              ) : targetReached ? (
                <div className="mf-recognition-confirm-body">
                  <p>
                    「{model?.name}」 · <code>{id}</code>
                  </p>
                  <p>{mode === "enable" ? "已启用" : "已停用"}</p>
                  <p>当前状态已达到本次操作意图。</p>
                </div>
              ) : (
                <p
                  className="mf-recognition-confirm-summary"
                  role={feedback ? "alert" : undefined}
                >
                  {feedback ??
                    (mode === "remove"
                      ? "移除后，此配置将从清单中删除。"
                      : mode === "disable"
                        ? "停用后，识别配置将无法使用此策略。"
                        : "启用后，识别配置可使用此策略。")}
                </p>
              )}
            </div>
          )}
        </div>
      </ModalCardShell>
      {handoff.confirmVisible && (
        <FormDiscardConfirmation
          active={handoff.confirmActive}
          exiting={handoff.confirmExiting}
          continueLabel={handoff.continueLabel}
          discardLabel={handoff.discardLabel}
          onContinue={handoff.continueEditing}
          onDiscard={handoff.discardAndExit}
        />
      )}
    </>
  );
}

import { useEffect, useId, useRef, useState } from "react";
import {
  RECOGNITION_ACTION_LABELS,
  RECOGNITION_REFERENCES,
  type RecognitionEditorModel,
  type RecognitionEntry,
  type RecognitionReceipt,
} from "../../entities/rules/recognition-editor";
import { isRecognitionObjectId } from "../../entities/rules/recognition-configuration";
import type { RulesWorkspaceModel } from "../../entities/rules/rules-workspace";
import { fetchRecognitionEditor } from "../../shared/api/api-client";
import { newRequestId } from "../../shared/api/request-id";
import { useRejectedAuthorityEntry } from "../../shared/auth/AuthorizedReadBoundary";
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
  forgetRecognition,
  isRecognitionPending,
  RECOGNITION_RETURN_TIMEOUT,
  rememberRecognition,
  waitForRecognitionCommand,
} from "./recognition-command-feedback";
import { startRecognitionOpening } from "./recognition-view-opening";

type Failure = Extract<RecognitionReceipt, { state: "NOT_COMMITTED" }>;

function rejection({ code, field }: Failure): string {
  switch (code) {
    case "configuration_version_conflict":
      return "配置已更新。请关闭卡片，重新打开后核对当前配置。";
    case "rules_duplicate":
      return "ID 已存在。请更换 ID，或回清单编辑已有配置。";
    case "rules_reference_unavailable": {
      const label = RECOGNITION_REFERENCES.find(([key]) => key === field)?.[1];
      return label
        ? `${label}不可用。请在编辑中选择有效的${label}。`
        : "引用不可用。请编辑并修正依赖。";
    }
    case "rules_object_referenced":
      return "仍有引用。请重新打开查看引用并先处理依赖。";
    case "rules_object_not_found":
      return "当前清单中已没有这条识别配置。请返回清单。";
    case "rules_validation_failed":
      return "完整配置校验未通过。请修正有误的配置后再提交。";
    case "forbidden":
    case "unauthorized":
      return "当前账号没有提交权限。请重新登录后打开卡片。";
    case "rules_invalid_field":
    case "rules_invalid_request":
    case "rules_id_immutable":
      return "字段不合法。请检查基本信息、条件组和匹配设置。";
    default:
      return "本次未发布。请核对当前配置后重新打开卡片。";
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
  onClose,
  onOutcome,
}: {
  entry: RecognitionEntry;
  token: string | null;
  principal: string;
  canManage: boolean;
  observedActive: RulesWorkspaceModel["active"];
  onClose: () => void;
  onOutcome: (
    notice: RecognitionNotice,
    reread: boolean,
    removed?: boolean,
  ) => void;
}) {
  const titleId = useId();
  const { closing, beginClose } = useModalCardExit();
  const authRejected = useRejectedAuthorityEntry();
  const [opening, setOpening] = useState<Opening>({ state: "reading" });
  const [modelOverride, setModelOverride] =
    useState<RecognitionEditorModel | null>(null);
  const [draft, setDraft] = useState<RecognitionEditorModel["object"] | null>(
    null,
  );
  const [tab, setTab] = useState<"settings" | "flow">("settings");
  const [failure, setFailure] = useState<string | null>(null);
  const [requiresReopen, setRequiresReopen] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [locked, setLocked] = useState(false);
  const [rereading, setRereading] = useState(false);
  const [leavingMark, setLeavingMark] = useState(false);
  const closingCard = useRef(false);
  const lockedRef = useRef(false);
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

  useEffect(() => {
    const started = startRecognitionOpening(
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
          authRejected();
          return;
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
  }, [token, authRejected]);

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
    shouldBlock: () => !closingCard.current && (lockedRef.current || dirty),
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
    if (visible) dismiss.current?.focus({ preventScroll: true });
  }, [visible]);

  const rereadReferences = async () => {
    setRereading(true);
    setFailure(null);
    const response = await fetchRecognitionEditor(token, entry);
    if (closingCard.current) return;
    setRereading(false);
    if (response.ok) setModelOverride(response.model);
    else setFailure("未能重新读取引用。请稍后重新读取。");
  };

  const submit = () => {
    if (
      model === null ||
      !candidate ||
      !canManage ||
      blocked ||
      requiresReopen ||
      lockedRef.current ||
      closingCard.current ||
      isRecognitionPending(principal, entry)
    )
      return;
    if (
      form &&
      (!isRecognitionObjectId(candidate.id) || !candidate.name.trim())
    ) {
      setFailure("请填写名称和有效的 ID。");
      return;
    }
    const submissionId = newRequestId();
    if (submissionId === null) {
      setFailure("暂不能提交。请刷新页面后重开卡片。");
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
      setFailure("配置内容超过 16 KB。请精简条件组或描述。");
      return;
    }
    try {
      rememberRecognition(principal, entry, submissionId);
    } catch {
      setFailure("请允许本站使用会话存储，再刷新页面。");
      return;
    }
    lockedRef.current = true;
    setLocked(true);
    setFailure(null);
    submitRef.current = waitForRecognitionCommand({
      token,
      submissionId,
      command,
      onSlow: () => setShowProgress(true),
      onOutcome: (result) => {
        if (result !== "timeout") forgetRecognition(principal, submissionId);
        if (result !== "timeout" && result.state === "NOT_COMMITTED" && form) {
          setShowProgress(false);
          setLocked(false);
          lockedRef.current = false;
          setRequiresReopen(
            result.code === "configuration_version_conflict" ||
              result.code === "rules_object_not_found",
          );
          setFailure(rejection(result));
          return;
        }
        const notice: RecognitionNotice =
          result === "timeout"
            ? { message: RECOGNITION_RETURN_TIMEOUT, tone: "warning" }
            : result.state === "COMMITTED"
              ? { message: form ? "识别配置已保存。" : `识别配置已${verb}。` }
              : { message: `未${verb}：${rejection(result)}`, tone: "error" };
        const removed =
          action === "remove" &&
          result !== "timeout" &&
          result.state === "COMMITTED";
        closingCard.current = true;
        beginClose(() => {
          onOutcome(notice, result !== "timeout", removed);
          onClose();
        });
      },
    });
  };

  if (!visible) return null;

  const ready = opening.state === "ready";
  const short = !ready || (!form && !blocked);
  const title = `${verb}识别配置`;
  const canSubmit =
    ready &&
    !blocked &&
    canManage &&
    !requiresReopen &&
    !rereading &&
    (form ? tab === "settings" : true);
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
        description={null}
        closeLabel={`关闭${verb}`}
        closeDisabled={locked || closing}
        keepCloseStyle
        onRequestClose={close}
        cardClassName={[
          "mf-rules-form-card mf-rules-form-card-complex mf-unified-card",
          short ? "mf-recognition-opening-short" : "",
          ready && !form && !blocked ? "mf-recognition-confirm" : "",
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
            {ready && !blocked && (tab === "settings" || !form) && (
              <button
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
          {opening.state === "failed" && <OpeningState kind="failed" />}
          {opening.state === "timeout" && <OpeningState kind="timeout" />}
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
                      className="mf-rules-card-tabs mf-recognition-tabs"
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
                  {failure && (
                    <div className="mf-recognition-refusal" role="alert">
                      <span aria-hidden="true">!</span>
                      <div>
                        <strong>未保存</strong>
                        <p>{failure}</p>
                      </div>
                      <button
                        type="button"
                        className="mf-modal-close"
                        aria-label="关闭保存提示"
                        onClick={() => setFailure(null)}
                      >
                        ×
                      </button>
                    </div>
                  )}
                  <ScrollRegion
                    className="mf-rules-card-scroll"
                    frameClassName="mf-rules-card-scroll-frame"
                    axis="y"
                    label="识别配置设置"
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
                        onChange={setDraft}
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
              ) : (
                <div className="mf-recognition-confirm-body">
                  <p>
                    「{candidate.name}」 · <code>{candidate.id}</code>
                  </p>
                  {blocked ? (
                    <>
                      <p>仍有引用。请先改指或解除引用。</p>
                      <ul>
                        {model.references.map((item) => (
                          <li key={`${item.section}:${item.id}`}>
                            {item.label} · {item.id}
                          </li>
                        ))}
                      </ul>
                      {model.truncated && <p>仅显示部分引用。</p>}
                      {failure && <p role="alert">{failure}</p>}
                    </>
                  ) : (
                    <p>
                      {action === "enable"
                        ? "启用后参与自动识别。"
                        : action === "disable"
                          ? "停用后不再参与新的识别。"
                          : "仅移除配置，不会删除媒体文件。"}
                    </p>
                  )}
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

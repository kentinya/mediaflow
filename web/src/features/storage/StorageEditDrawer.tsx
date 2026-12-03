/**
 * The centered four-step Storage Add/Edit card (Slice50 RO-2 / V2-UX-007).
 *
 * Steps remain 基本信息 → 连接配置 → 高级设置 → 确认, but the presentation is
 * the shared centered card used by the Automation create/edit baseline: a
 * stable viewport-relative card, a step rail/body grid and a pinned footer.
 * The card is an operator-invoked action surface only: normal entry, reload and
 * reconnect leave it closed, and explicit Add/Edit opens step 1. Cancel, close
 * and Escape dismiss it without submitting and restore focus to the invoking
 * control.
 *
 * Loading and rejected reads are card states, not page-level banners: a slow
 * authority/definition read keeps the same card and action positions, and a
 * failed read names the failure while preserving local Add input. Save stays
 * disabled until the exact Active fence for this candidate is available.
 *
 * Every field is typed for the selected provider: an operator never edits raw
 * JSON, provider credentials are entered only as approved deployment-owned
 * environment-variable names, and the confirmation step stays secret-free.
 * A known failed Save retains the correctable input; an unknown outcome is
 * treated as a state-verification problem and never replays automatically.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "../../shared/ui/Icons";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { ModalCardShell, useModalLayer } from "../../shared/ui/modal-card";
import {
  FormDiscardConfirmation,
  useFormExitHandoff,
} from "../../shared/ui/form-exit";
import { sameFormValue } from "../../shared/ui/form-values";
import {
  STORAGE_PROVIDER_PRESENTATION,
  STORAGE_TYPES,
  emptyStorageForm,
  fieldsFor,
  storageSummary,
  toSaveBody,
  validateStep,
  type StorageFieldValue,
  type StorageFormModel,
  type StorageProviderType,
  type StorageSaveCandidate,
  type StorageSecretReadinessEntry,
} from "../../entities/storage/storage-form";

export const STORAGE_DRAWER_STEPS = [
  "基本信息",
  "连接配置",
  "高级设置",
  "确认",
] as const;

export interface StorageDrawerContent {
  readonly values: StorageFormModel["values"];
  readonly unexposedOptions: readonly string[];
  readonly secretReadiness: readonly StorageSecretReadinessEntry[];
}

/** Build the open-time form content for one explicit Add or Edit intent. */
export function addStorageContent(
  type: StorageProviderType,
): StorageDrawerContent {
  return {
    values: emptyStorageForm(type),
    unexposedOptions: [],
    secretReadiness: [],
  };
}

export function editStorageContent(
  model: StorageFormModel,
): StorageDrawerContent {
  return {
    values: model.values,
    unexposedOptions: model.unexposedOptions,
    secretReadiness: model.secretReadiness,
  };
}

export function copyStorageContent(
  model: StorageFormModel,
): StorageDrawerContent {
  const idBase = `${model.values.id}-copy`;
  return {
    values: {
      ...model.values,
      id: idBase.length <= 64 ? idBase : `${model.values.id.slice(0, 58)}-copy`,
      name: `${model.values.name.slice(0, 115)}（副本）`,
      enabled: false,
    },
    unexposedOptions: model.unexposedOptions,
    secretReadiness: model.secretReadiness,
  };
}

interface Props {
  readonly open: boolean;
  readonly editing: boolean;
  readonly copying: boolean;
  readonly copySourceId?: string;
  readonly copySourceName?: string;
  readonly content: StorageDrawerContent;
  /** Persisted option values captured when the Edit form opened. */
  readonly originalOptions: Readonly<Record<string, StorageFieldValue>> | null;
  /** The exact definition/authority read for Edit is still in flight. */
  readonly reading: boolean;
  /** A rejected or undelivered read for this explicit Add/Edit intent. */
  readonly readError: string | null;
  /** The exact Active fence for this candidate is available. */
  readonly authorityReady: boolean;
  readonly saving: boolean;
  /** The card is playing its shared exit; close gestures and commands wait. */
  readonly closing: boolean;
  readonly confirmedSaveExit: boolean;
  readonly saveError: string | null;
  /** True after an outcome the browser cannot confirm; Save blocks until verified. */
  readonly awaitingVerification: boolean;
  readonly copySourceReview: StorageFormModel | null;
  readonly onVerify: () => void;
  readonly onAdoptCopySource: () => void;
  readonly onKeepCopyInput: () => void;
  readonly onRetryRead: () => void;
  /**
   * Dismiss the ordinary Save notice. It never discards input, never clears a
   * pending verification entry and never unlocks another submission.
   */
  readonly onDismissSaveError: () => void;
  readonly onClose: () => void;
  /** Final owner close after the exit played (discard or confirmed save). */
  readonly onClosed: () => void;
  readonly onSave: (candidate: StorageSaveCandidate) => void;
}

function OptionInput({
  fieldKey,
  label,
  hint,
  value,
  error,
  kind,
  disabled,
  onChange,
}: {
  readonly fieldKey: string;
  readonly label: string;
  readonly hint: string | undefined;
  readonly value: StorageFieldValue;
  readonly error: string | undefined;
  readonly kind: string;
  readonly disabled: boolean;
  readonly onChange: (value: StorageFieldValue) => void;
}) {
  const id = `mf-storage-field-${fieldKey}`;
  return (
    <>
      <label htmlFor={id}>{label}</label>
      {kind === "boolean" ? (
        <select
          id={id}
          value={value === null ? "" : value ? "true" : "false"}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            onChange(next === "" ? null : next === "true");
          }}
        >
          <option value="">未设置</option>
          <option value="true">是</option>
          <option value="false">否</option>
        </select>
      ) : (
        <input
          id={id}
          type="text"
          inputMode={
            kind === "number" ||
            kind === "integer" ||
            kind === "port" ||
            kind === "size" ||
            kind === "nonNegativeInteger"
              ? "numeric"
              : "text"
          }
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          aria-invalid={error !== undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {error !== undefined ? (
        <small className="mf-storage-field-error" role="alert">
          {error}
        </small>
      ) : hint !== undefined ? (
        <small>{hint}</small>
      ) : null}
    </>
  );
}

export function StorageEditCard({
  open,
  editing,
  copying,
  copySourceId,
  copySourceName,
  content,
  originalOptions,
  reading,
  readError,
  authorityReady,
  saving,
  closing,
  confirmedSaveExit,
  saveError,
  awaitingVerification,
  copySourceReview,
  onVerify,
  onAdoptCopySource,
  onKeepCopyInput,
  onRetryRead,
  onDismissSaveError,
  onClose,
  onClosed,
  onSave,
}: Props) {
  const [step, setStep] = useState(1);
  const [values, setValues] = useState(content.values);
  const [baseline, setBaseline] = useState<StorageDrawerContent>(content);
  const [fieldErrors, setFieldErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const formLayerRef = useRef<HTMLDivElement | null>(null);
  const attemptCloseRef = useRef<() => void>(() => {});
  const handoff = useFormExitHandoff({
    isDirty: () =>
      !saving &&
      !awaitingVerification &&
      !sameFormValue(values, baseline.values),
    isBusy: () => saving,
    formRef: formLayerRef,
    onDiscard: () => {
      setValues(baseline.values);
      setStep(1);
      setFieldErrors({});
    },
    exit: (_intent, kind) => {
      if (kind === "clean") {
        onClose();
        return;
      }
      // The form already played the shared exit before the confirmation.
      onClosed();
    },
  });
  const card = useModalLayer({
    onEscape: () => attemptCloseRef.current(),
    escapeDisabled: () => saving || closing || !handoff.formActive,
    active: handoff.formActive,
    fallbackFocusId: editing
      ? `mf-edit-storage-${content.values.id}`
      : copying
        ? `mf-more-storage-${copySourceId ?? content.values.id}`
        : "mf-add-storage-button",
  });
  useLayoutEffect(() => {
    if (!confirmedSaveExit) return;
    const parts = card.layerRef.current!.querySelectorAll(
      ":scope > .mf-modal-backdrop, :scope > .mf-modal-card",
    );
    const animations = Array.from(parts).flatMap(
      (part) => part.getAnimations?.() ?? [],
    );
    if (animations.length === 0) {
      onClosed();
      return;
    }
    // Measure from the committed CSS exit, not the Save callback. Reduced
    // motion has no animations, and switching to it also cancels these.
    let mounted = true;
    void Promise.allSettled(
      animations.map((animation) => animation.finished),
    ).then(() => {
      if (mounted) onClosed();
    });
    return () => {
      mounted = false;
    };
  }, [confirmedSaveExit, card.layerRef, onClosed]);
  useEffect(() => {
    formLayerRef.current = card.layerRef.current;
  });
  const attemptClose = () => {
    if (saving || closing || !handoff.formActive) return;
    handoff.requestExit(onClose);
  };
  useEffect(() => {
    attemptCloseRef.current = attemptClose;
  });
  // Edit renders loading/error states before any editable value exists; Add
  // opens its local form immediately so harmless input is never blocked by a
  // pending authority read. The projection and its fence arrive together.
  const formReady = !(editing || copying) || (!reading && readError === null);

  // Explicit Add/Edit opens step 1 with fresh content; a failed Save keeps the
  // entered values because the drawer state is only replaced by a new intent.
  const [seededFor, setSeededFor] = useState<{
    readonly open: boolean;
    readonly content: StorageDrawerContent;
  }>({ open, content });
  if (seededFor.open !== open || seededFor.content !== content) {
    setSeededFor({ open, content });
    setBaseline(content);
    setValues(content.values);
    setStep(1);
    setFieldErrors({});
  }

  // Move keyboard focus into the card on open. Once the form is available the
  // first field receives focus; an operator already typing in the Add form is
  // never interrupted by a late authority response.
  useEffect(() => {
    if (!open) return undefined;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
    return undefined;
  }, [open, card.layerRef]);

  useEffect(() => {
    if (!open || !formReady) return undefined;
    const active = document.activeElement;
    const insideField =
      active instanceof HTMLElement &&
      active.closest(".mf-files-drawer-panel") !== null;
    if (!insideField) firstFieldRef.current?.focus({ preventScroll: true });
    return undefined;
  }, [open, formReady]);

  const summary = useMemo(
    () => storageSummary(values, editing),
    [values, editing],
  );

  if (!open) return null;

  const setOption = (key: string, value: StorageFieldValue) => {
    setFieldErrors({});
    setValues((current) => ({
      ...current,
      options: { ...current.options, [key]: value },
    }));
  };

  const changeType = (next: StorageProviderType) => {
    setFieldErrors({});
    setValues((current) => ({
      ...current,
      type: next,
      // Only fields valid for the selected provider remain representable; the
      // backend preserves anything this typed form never exposes.
      options: emptyStorageForm(next).options,
    }));
  };

  const advance = (target: number) => {
    for (let index = step; index < target; index += 1) {
      const errors = validateStep(index, values, editing);
      if (Object.keys(errors).length > 0) {
        setStep(index);
        setFieldErrors(errors);
        return;
      }
    }
    setFieldErrors({});
    setStep(Math.max(1, Math.min(4, target)));
  };

  const goNext = () => advance(step + 1);
  const goBack = () => {
    setFieldErrors({});
    setStep((current) => Math.max(1, current - 1));
  };
  const goToStep = (target: number) => {
    if (target < step) {
      setFieldErrors({});
      setStep(target);
      return;
    }
    if (target === step) return;
    advance(target);
  };

  const save = () => {
    for (let index = 1; index <= 3; index += 1) {
      const errors = validateStep(index, values, editing);
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
        setStep(index);
        return;
      }
    }
    setFieldErrors({});
    // A provider switch starts a fresh option set: the previous provider's
    // persisted options must never be null-cleared into the new provider's
    // payload, because the backend only preserves them for the same type.
    onSave(
      toSaveBody(
        values,
        values.type === content.values.type ? originalOptions : null,
      ),
    );
  };

  const sameProvider = values.type === content.values.type;
  const secretReadiness = sameProvider ? content.secretReadiness : [];
  const unsetReferences = secretReadiness.filter(
    (entry) => entry.state === "UNSET",
  );
  const connectionFields = fieldsFor(values.type, "connection");
  const advancedFields = fieldsFor(values.type, "advanced");
  const readinessByField = new Map(
    secretReadiness.map((entry) => [entry.field, entry]),
  );

  /** Deployment readiness for an env-reference field, or no extra hint. */
  const optionHint = (
    fieldKey: string,
    kind: string,
    hint: string | undefined,
  ): string | undefined => {
    if (kind !== "env") return hint;
    const entry = readinessByField.get(fieldKey);
    if (entry === undefined) return hint;
    const state = entry.state === "SET" ? "已注入" : "当前未注入";
    return hint === undefined
      ? `部署环境变量 ${entry.env}:${state}`
      : `${hint};部署环境变量 ${entry.env}:${state}`;
  };

  const confirmation = handoff.confirmVisible ? (
    <FormDiscardConfirmation
      active={handoff.confirmActive}
      exiting={handoff.confirmExiting}
      continueLabel={handoff.continueLabel}
      discardLabel={handoff.discardLabel}
      onContinue={handoff.continueEditing}
      onDiscard={handoff.discardAndExit}
    />
  ) : null;
  const withConfirmation = (shell: ReactNode) => (
    <>
      {shell}
      {confirmation}
    </>
  );

  if ((editing || copying) && !formReady) {
    return withConfirmation(
      <ModalCardShell
        layerRef={card.layerRef}
        closing={closing || handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={reading}
        title={
          reading
            ? copying
              ? "正在读取复制源"
              : "编辑存储"
            : copying
              ? "无法复制存储"
              : "无法编辑存储"
        }
        titleId="mf-storage-edit-title"
        accessibleName={copying ? "复制存储" : `编辑存储 ${content.values.id}`}
        description={
          reading
            ? "正在读取该存储的精确保存状态与当前 Active 配置。"
            : "未提交任何修改；输入没有丢失。"
        }
        closeLabel={copying ? "关闭复制存储" : "关闭编辑存储"}
        closeDisabled={saving || closing}
        onRequestClose={attemptClose}
        size="form"
      >
        <div
          className={
            reading
              ? "mf-modal-card-status"
              : "mf-modal-card-status mf-modal-card-status-error"
          }
        >
          {reading ? (
            <p role="status">正在读取该存储的配置与保存授权…</p>
          ) : (
            <div role="alert">
              <p>{readError}</p>
            </div>
          )}
          <div className="mf-actions">
            {!reading && (
              <button
                type="button"
                className="mf-button mf-button-primary"
                onClick={onRetryRead}
                disabled={closing}
              >
                重新读取
              </button>
            )}
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onClose}
              disabled={closing}
            >
              返回存储列表
            </button>
          </div>
        </div>
      </ModalCardShell>,
    );
  }

  return withConfirmation(
    <ModalCardShell
      layerRef={card.layerRef}
      closing={closing || handoff.formExiting}
      hidden={handoff.formHidden}
      inert={handoff.formInert}
      busy={saving}
      title={
        editing
          ? "编辑存储"
          : copying
            ? `复制存储 · ${copySourceName ?? content.values.name}`
            : "添加存储"
      }
      titleId="mf-storage-edit-title"
      accessibleName={
        editing
          ? `编辑存储 ${content.values.id}`
          : copying
            ? "复制存储"
            : "添加存储"
      }
      description={
        copying
          ? "已带入源存储配置；副本始终停用，不复制文件或库引用。"
          : "保存会验证并激活完整配置；失败时旧 Active 与 Storage 内容均保持不变。"
      }
      closeLabel={
        editing ? "关闭编辑存储" : copying ? "关闭复制存储" : "关闭添加存储"
      }
      closeDisabled={saving || closing}
      onRequestClose={attemptClose}
      size="form"
      cardClassName="mf-storage-drawer"
      footer={
        <>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={attemptClose}
            disabled={saving || closing}
          >
            取消
          </button>
          {step > 1 && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={goBack}
              disabled={saving || closing}
            >
              上一步
            </button>
          )}
          {step < 4 ? (
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={goNext}
              disabled={saving || closing}
            >
              下一步
            </button>
          ) : (
            // The in-flight action keeps its own text, width and readable
            // state: a transient label or spinner would resize both the
            // footer and the confirmation body underneath the pointer. The
            // existing disabled gate already blocks a second submission.
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={save}
              disabled={
                saving || closing || awaitingVerification || !authorityReady
              }
              aria-busy={saving}
              title={
                awaitingVerification
                  ? "请先核实当前 Active 状态,再手动重试"
                  : authorityReady
                    ? undefined
                    : "正在读取当前 Active 保存授权，就绪后才能保存"
              }
            >
              {editing ? "保存并激活" : copying ? "保存副本" : "保存"}
            </button>
          )}
        </>
      }
    >
      {!authorityReady && !saveError && (
        <p className="mf-storage-card-notice" role="status">
          {readError === null
            ? "正在读取当前 Active 保存授权；你可以先填写表单，授权就绪后才能保存。"
            : `无法读取当前 Active 保存授权，输入已保留；${readError}`}
          {readError !== null && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onRetryRead}
            >
              重新读取授权
            </button>
          )}
        </p>
      )}
      <div className="mf-storage-card-grid">
        {/*
         * Save feedback floats above the form instead of entering the
         * scrolling step body: a failure, an unconfirmed receipt or a changed
         * copy source must not shift the confirmation the operator is
         * reading, nor resize the footer.
         */}
        {(saveError !== null ||
          awaitingVerification ||
          copySourceReview !== null) && (
          <section
            className={
              saveError === null
                ? "mf-storage-save-layer"
                : "mf-storage-save-layer is-error"
            }
            role={saveError === null ? "status" : "alert"}
            aria-label="保存结果"
          >
            {saveError !== null && <p>{saveError}</p>}
            {awaitingVerification && (
              <div className="mf-storage-save-next">
                <p>
                  请先核实当前 Active
                  状态，再决定是否再次提交。系统不会自动重发保存。
                </p>
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  onClick={onVerify}
                >
                  核实当前状态
                </button>
              </div>
            )}
            {copySourceReview !== null && (
              <div className="mf-storage-save-next">
                <p>
                  当前复制源已变化。可核对其最新名称、类型与根路径后采用，或保留当前输入并重新绑定到最新
                  Active。
                </p>
                <dl className="mf-files-drawer-summary">
                  <div>
                    <dt>当前源名称</dt>
                    <dd>{copySourceReview.values.name}</dd>
                  </div>
                  <div>
                    <dt>当前源类型</dt>
                    <dd>
                      {
                        STORAGE_PROVIDER_PRESENTATION[
                          copySourceReview.values.type
                        ].label
                      }
                    </dd>
                  </div>
                  <div>
                    <dt>当前源根路径</dt>
                    <dd>
                      {copySourceReview.values.type !== "local" &&
                      copySourceReview.values.rootPath === ""
                        ? "提供商根目录"
                        : copySourceReview.values.rootPath}
                    </dd>
                  </div>
                </dl>
                <div className="mf-actions">
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={onAdoptCopySource}
                  >
                    采用当前源设置
                  </button>
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    onClick={onKeepCopyInput}
                  >
                    保留我的输入
                  </button>
                </div>
              </div>
            )}
            {saveError !== null && (
              <button
                type="button"
                className="mf-modal-close"
                aria-label="关闭提示"
                onClick={onDismissSaveError}
              >
                ×
              </button>
            )}
          </section>
        )}
        <ol className="mf-files-drawer-steps" aria-label="存储配置步骤">
          {STORAGE_DRAWER_STEPS.map((label, index) => {
            const number = index + 1;
            return (
              <li
                key={label}
                className={step === number ? "is-active" : undefined}
              >
                <button
                  type="button"
                  disabled={saving || closing}
                  onClick={() => goToStep(number)}
                >
                  <span>{number}</span> {label}
                </button>
              </li>
            );
          })}
        </ol>
        <ScrollRegion
          className="mf-files-drawer-body"
          frameClassName="mf-drawer-scroll"
          axis="both"
        >
          {step === 1 && (
            <div className="mf-files-drawer-panel">
              <h3>基本信息</h3>
              <p className="mf-files-drawer-helper">
                设置存储名称、稳定 ID 与存储类型
              </p>
              <label htmlFor="mf-storage-name">名称 *</label>
              <input
                id="mf-storage-name"
                ref={firstFieldRef}
                maxLength={120}
                value={values.name}
                disabled={saving}
                aria-invalid={fieldErrors.name !== undefined}
                onChange={(event) => {
                  setFieldErrors({});
                  setValues((current) => ({
                    ...current,
                    name: event.target.value,
                  }));
                }}
              />
              <small>请输入易于识别的名称</small>
              {fieldErrors.name !== undefined && (
                <small className="mf-storage-field-error" role="alert">
                  {fieldErrors.name}
                </small>
              )}
              <label htmlFor="mf-storage-id">存储 ID *</label>
              <input
                id="mf-storage-id"
                maxLength={64}
                value={values.id}
                disabled={editing || saving}
                aria-invalid={fieldErrors.id !== undefined}
                onChange={(event) => {
                  setFieldErrors({});
                  setValues((current) => ({
                    ...current,
                    id: event.target.value,
                  }));
                }}
              />
              <small>仅支持小写字母、数字、下划线和连字符,创建后不可修改</small>
              {fieldErrors.id !== undefined && (
                <small className="mf-storage-field-error" role="alert">
                  {fieldErrors.id}
                </small>
              )}
              <label htmlFor="mf-storage-type">存储类型 *</label>
              <select
                id="mf-storage-type"
                value={values.type}
                disabled={saving}
                onChange={(event) =>
                  changeType(event.target.value as StorageProviderType)
                }
              >
                {STORAGE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {STORAGE_PROVIDER_PRESENTATION[type].label}
                  </option>
                ))}
              </select>
              <div
                className="mf-storage-provider-choices"
                aria-label="存储类型说明"
              >
                {STORAGE_TYPES.map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={values.type === type}
                    disabled={saving}
                    onClick={() => {
                      if (values.type !== type) changeType(type);
                    }}
                  >
                    <Icon name="storage" />
                    <span>
                      <strong>
                        {STORAGE_PROVIDER_PRESENTATION[type].label}
                      </strong>
                      <small>
                        {STORAGE_PROVIDER_PRESENTATION[type].description}
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {step === 2 && (
            <div className="mf-files-drawer-panel">
              <h3>连接配置</h3>
              <p className="mf-files-drawer-helper">
                {values.type === "local"
                  ? "本地根路径是 MediaFlow 执行环境内的目录,由部署挂载并受后端约束"
                  : "远程根路径是提供商内的逻辑相对路径,不代表任意主机路径"}
              </p>
              <label htmlFor="mf-storage-root">根路径 *</label>
              <input
                id="mf-storage-root"
                maxLength={4096}
                value={values.rootPath}
                disabled={saving}
                aria-invalid={fieldErrors.rootPath !== undefined}
                onChange={(event) => {
                  setFieldErrors({});
                  setValues((current) => ({
                    ...current,
                    rootPath: event.target.value,
                  }));
                }}
              />
              <small>
                {values.type === "local"
                  ? "例如 /media/incoming"
                  : "例如 media(留空表示提供商根)"}
              </small>
              {fieldErrors.rootPath !== undefined && (
                <small className="mf-storage-field-error" role="alert">
                  {fieldErrors.rootPath}
                </small>
              )}
              {connectionFields.length === 0 ? (
                <p className="mf-storage-provider-description">
                  本地存储不需要额外的连接参数。
                </p>
              ) : (
                connectionFields.map((field) => (
                  <OptionInput
                    key={field.key}
                    fieldKey={field.key}
                    label={field.label}
                    hint={optionHint(field.key, field.kind, field.hint)}
                    kind={field.kind}
                    value={values.options[field.key] ?? null}
                    error={fieldErrors[field.key]}
                    disabled={saving}
                    onChange={(value) => setOption(field.key, value)}
                  />
                ))
              )}
              {connectionFields.some((field) => field.kind === "env") && (
                <p className="mf-storage-check-note">
                  凭据由部署注入环境变量;本页只登记变量名称,永不接收或显示凭据值。
                </p>
              )}
            </div>
          )}
          {step === 3 && (
            <div className="mf-files-drawer-panel">
              <h3>高级设置</h3>
              <p className="mf-files-drawer-helper">
                设置启用状态、只读意图与受支持的超时/重试/并发参数
              </p>
              <label className="mf-files-toggle" htmlFor="mf-storage-enabled">
                <span>状态</span>
                <input
                  id="mf-storage-enabled"
                  type="checkbox"
                  checked={values.enabled}
                  disabled={saving || copying}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      enabled: event.target.checked,
                    }))
                  }
                />
                <span>{values.enabled ? "启用" : "停用"}</span>
              </label>
              <small>
                {copying
                  ? "副本固定为停用；保存后可从编辑入口按需启用。"
                  : "停用后仍可管理配置,但不会被新的库绑定使用"}
              </small>
              <label className="mf-files-toggle" htmlFor="mf-storage-readonly">
                <span>只读</span>
                <input
                  id="mf-storage-readonly"
                  type="checkbox"
                  checked={values.readOnly}
                  disabled={saving}
                  onChange={(event) =>
                    setValues((current) => ({
                      ...current,
                      readOnly: event.target.checked,
                    }))
                  }
                />
                <span>{values.readOnly ? "只读" : "可写"}</span>
              </label>
              <small>只读意图由规划与执行边界强制,不改变现有文件</small>
              {advancedFields.length === 0 ? (
                <p className="mf-storage-provider-description">
                  本地存储没有额外的高级参数。
                </p>
              ) : (
                advancedFields.map((field) => (
                  <OptionInput
                    key={field.key}
                    fieldKey={field.key}
                    label={field.label}
                    hint={optionHint(field.key, field.kind, field.hint)}
                    kind={field.kind}
                    value={values.options[field.key] ?? null}
                    error={fieldErrors[field.key]}
                    disabled={saving}
                    onChange={(value) => setOption(field.key, value)}
                  />
                ))
              )}
            </div>
          )}
          {step === 4 && (
            <div className="mf-files-drawer-panel">
              <h3>确认</h3>
              <p className="mf-files-drawer-helper">
                核对以下无凭据摘要后保存并激活完整配置
              </p>
              <dl className="mf-files-drawer-summary">
                {summary.map((entry) => (
                  <div key={`${entry.label}-${entry.value}`}>
                    <dt>{entry.label}</dt>
                    <dd>{entry.value}</dd>
                  </div>
                ))}
              </dl>
              {sameProvider && content.unexposedOptions.length > 0 && (
                <p className="mf-storage-check-note">
                  表单未展示的 {content.unexposedOptions.length}{" "}
                  个受支持选项将按当前 Active 原样保留。
                </p>
              )}
              {secretReadiness.length > 0 && (
                <p className="mf-storage-check-note">
                  凭据引用就绪:{" "}
                  {secretReadiness
                    .map((entry) => `${entry.env} (${entry.state})`)
                    .join(", ")}
                  ;凭据值不经过浏览器。
                </p>
              )}
              {unsetReferences.length > 0 && (
                <p className="mf-storage-field-error" role="alert">
                  部署尚未注入这些凭据引用:
                  {unsetReferences.map((entry) => entry.env).join(", ")}
                  。保存会因只读检查失败而保持旧 Active
                  不变;请由部署注入该环境变量,或改为一个已注入的引用名后再保存。
                </p>
              )}
              <p className="mf-files-drawer-note">
                保存前会检查配置及连接。检查失败时保留原配置和输入，请按提示修正后再保存。
              </p>
            </div>
          )}
        </ScrollRegion>
      </div>
    </ModalCardShell>,
  );
}

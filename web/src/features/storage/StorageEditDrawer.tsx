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

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../shared/ui/Icons";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { ModalCardShell, useModalLayer } from "../../shared/ui/modal-card";
import {
  CardOpeningSurface,
  type CardOpeningViewPhase,
} from "../../shared/ui/CardOpening";
import { useConfirmedStorageExit } from "./confirmed-storage-exit";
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
  type StorageFormValues,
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

export interface StorageSaveNotice {
  readonly message: string;
  readonly title?: string;
}

/**
 * The design's save-feedback hierarchy: one short bold title and the remaining
 * message as body text. An explicit notice title wins; otherwise the fixed
 * prefix or the message's first sentence becomes the title, and a message
 * without a body stays a title-only notice.
 */
function saveFeedbackText(notice: StorageSaveNotice | null): {
  readonly title: string;
  readonly body: string | null;
} {
  if (notice === null) return { title: "保存结果", body: null };
  if (notice.title !== undefined) {
    return { title: notice.title, body: notice.message };
  }
  const split = notice.message.match(/^(保存失败)[:：]|^([^。]+)。/);
  const title = split?.[1] ?? split?.[2] ?? notice.message;
  const body = split ? notice.message.slice(split[0].length) : "";
  return { title, body: body === "" ? null : body };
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
  /**
   * The slow/compact stage of this opening. `ready` renders the full form;
   * `reading` is the first half second, which shows nothing.
   */
  readonly opening: {
    readonly phase: CardOpeningViewPhase | "ready" | "reading";
    readonly shown: boolean;
    /** What this opening will become, before its content is ready. */
    readonly kind: "add" | "edit" | "copy";
  };
  readonly editing: boolean;
  readonly copying: boolean;
  /** The exact list entry this opening was invoked from. */
  readonly invokerId: string;
  readonly copySourceName?: string;
  readonly content: StorageDrawerContent;
  /** Persisted option values captured when the Edit form opened. */
  readonly originalOptions: Readonly<Record<string, StorageFieldValue>> | null;
  readonly saving: boolean;
  readonly saveProgress: boolean;
  readonly restoredValues?: StorageFormValues;
  /** The card is playing its shared exit; close gestures and commands wait. */
  readonly closing: boolean;
  readonly confirmedSaveExit: boolean;
  readonly saveError: string | StorageSaveNotice | null;
  /** A rejected save must reread Active before submitting again. */
  readonly authorityRefreshRequired: boolean;
  readonly onRefreshAuthority: () => void;
  /**
   * Dismiss the ordinary Save notice. It never discards input, never clears a
   * required authority reread and never unlocks another submission.
   */
  readonly onDismissSaveError: () => void;
  readonly onClose: () => void;
  /** Final owner close after the exit played (discard or confirmed save). */
  readonly onClosed: () => void;
  readonly onSave: (
    candidate: StorageSaveCandidate,
    values: StorageFormValues,
  ) => void;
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

/**
 * The Add/Edit/Copy entry point.
 *
 * The silent first half second of an opening mounts nothing at all: no layer,
 * no scroll lock, no inert background and no focus trap. Only the visible
 * compact stage and the settled form mount the card below, so the list keeps
 * its own keyboard and Tab order until the operator can actually see a card.
 */
export function StorageEditCard({ open, opening, ...props }: Props) {
  if (!open && opening.phase === "reading") return null;
  return <StorageEditCardBody open={open} opening={opening} {...props} />;
}

function StorageEditCardBody({
  open,
  opening,
  editing,
  copying,
  invokerId,
  copySourceName,
  content,
  originalOptions,
  saving,
  saveProgress,
  restoredValues,
  closing,
  confirmedSaveExit,
  saveError,
  authorityRefreshRequired,
  onRefreshAuthority,
  onDismissSaveError,
  onClose,
  onClosed,
  onSave,
}: Props) {
  const [step, setStep] = useState(restoredValues ? 4 : 1);
  const [values, setValues] = useState(restoredValues ?? content.values);
  const [baseline, setBaseline] = useState<StorageDrawerContent>(content);
  const [fieldErrors, setFieldErrors] = useState<
    Readonly<Record<string, string>>
  >({});
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const formLayerRef = useRef<HTMLDivElement | null>(null);
  const attemptCloseRef = useRef<() => void>(() => {});
  const handoff = useFormExitHandoff({
    isDirty: () => !saving && !sameFormValue(values, baseline.values),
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
    invokerId,
    fallbackFocusId: invokerId,
  });
  useConfirmedStorageExit(card.layerRef, confirmedSaveExit ? onClosed : null);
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
  // A changed Copy source is refilled in the open card. Its name and ID
  // belong to the copy, not the source settings being replaced.
  const [seededFor, setSeededFor] = useState<{
    readonly open: boolean;
    readonly content: StorageDrawerContent;
    readonly restoredValues?: StorageFormValues;
  }>({ open, content, restoredValues });
  if (
    seededFor.open !== open ||
    seededFor.content !== content ||
    seededFor.restoredValues !== restoredValues
  ) {
    const refillingCopy =
      copying && open && seededFor.open && seededFor.content !== content;
    setSeededFor({ open, content, restoredValues });
    setBaseline(content);
    setValues(
      restoredValues ??
        (refillingCopy
          ? { ...content.values, id: values.id, name: values.name }
          : content.values),
    );
    setStep(restoredValues ? 4 : 1);
    setFieldErrors({});
  }

  // Focus enters the visible card: the compact stage from its close control,
  // the settled form from its first field. A card that is not painted yet owns
  // no focus and leaves the invoking entry where the operator left it.
  useEffect(() => {
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [card.layerRef]);

  useEffect(() => {
    if (!open) return undefined;
    const active = document.activeElement;
    const insideField =
      active instanceof HTMLElement &&
      active.closest(".mf-files-drawer-panel") !== null;
    if (!insideField) firstFieldRef.current?.focus({ preventScroll: true });
    return undefined;
  }, [open, content]);

  const summary = useMemo(
    () => storageSummary(values, editing),
    [values, editing],
  );

  // The loading, failure and timeout stages are one compact card; the settled
  // form grows that same card in place.
  const openingPhase = opening.phase === "reading" ? "loading" : opening.phase;
  const compactOpening = openingPhase !== "ready";
  const openingTitle =
    opening.kind === "edit"
      ? "编辑存储"
      : opening.kind === "copy"
        ? "复制存储"
        : "添加存储";
  const openingCloseLabel =
    opening.kind === "edit"
      ? "关闭编辑存储"
      : opening.kind === "copy"
        ? "关闭复制存储"
        : "关闭添加存储";
  const actionsLocked = saving || closing || !handoff.formActive;
  const saveLabel = editing ? "保存并激活" : copying ? "保存副本" : "保存";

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
    if (actionsLocked) return;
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
    if (actionsLocked) return;
    setFieldErrors({});
    setStep((current) => Math.max(1, current - 1));
  };
  const goToStep = (target: number) => {
    if (actionsLocked) return;
    if (target < step) {
      setFieldErrors({});
      setStep(target);
      return;
    }
    if (target === step) return;
    advance(target);
  };

  const save = () => {
    if (actionsLocked || authorityRefreshRequired) return;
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
      values,
    );
  };

  const sameProvider = values.type === content.values.type;
  const secretReadiness = sameProvider ? content.secretReadiness : [];
  const confirmationReadiness = secretReadiness.filter(
    (entry) => values.options[entry.field] === entry.env,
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
  const saveNotice =
    typeof saveError === "string" ? { message: saveError } : saveError;
  const saveTitle = saveNotice?.title;
  const saveFeedback = saveFeedbackText(saveNotice);

  return withConfirmation(
    <ModalCardShell
      layerRef={card.layerRef}
      closing={closing || handoff.formExiting}
      hidden={handoff.formHidden}
      inert={handoff.formInert}
      busy={false}
      title={
        compactOpening
          ? openingTitle
          : editing
            ? "编辑存储"
            : copying
              ? `复制存储 · ${copySourceName ?? content.values.name}`
              : "添加存储"
      }
      titleId="mf-storage-edit-title"
      accessibleName={
        compactOpening
          ? openingTitle
          : editing
            ? `编辑存储 ${content.values.id}`
            : copying
              ? "复制存储"
              : "添加存储"
      }
      description={null}
      closeLabel={openingCloseLabel}
      closeDisabled={actionsLocked}
      keepCloseStyle
      onRequestClose={attemptClose}
      size="form"
      cardClassName={[
        // The Add/Edit/Copy form is the approved unified form card: the same
        // width, radius, header/footer rhythm and surface in its compact and
        // settled stages, so the one card grows without changing appearance.
        "mf-rules-form-card",
        "mf-rules-form-card-complex",
        "mf-unified-card",
        "mf-storage-drawer",
        compactOpening ? "mf-card-opening-compact is-drawer" : "",
        // The compact shell declares its own box; the settled form lets the
        // card's own width/height transition carry that same card to 780x720.
        opening.shown ? "mf-card-opening-transition" : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      footer={
        openingPhase !== "ready" ? (
          <button
            type="button"
            className="mf-button mf-button-primary mf-card-opening-dismiss"
            onClick={attemptClose}
            aria-disabled={actionsLocked || undefined}
          >
            关闭
          </button>
        ) : (
          <>
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={attemptClose}
              aria-disabled={actionsLocked || undefined}
            >
              取消
            </button>
            {step > 1 && (
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={goBack}
                aria-disabled={actionsLocked || undefined}
              >
                上一步
              </button>
            )}
            {step < 4 ? (
              <button
                type="button"
                className="mf-button mf-button-primary"
                onClick={goNext}
                aria-disabled={actionsLocked || undefined}
              >
                下一步
              </button>
            ) : (
              <button
                type="button"
                className="mf-button mf-button-primary mf-storage-form-submit"
                onClick={save}
                disabled={authorityRefreshRequired}
                aria-disabled={actionsLocked || undefined}
                aria-busy={saveProgress || undefined}
                aria-label={saveProgress ? "正在保存" : saveLabel}
                data-pending={saveProgress || undefined}
                title={
                  authorityRefreshRequired ? "请先重新读取当前配置" : undefined
                }
              >
                <span
                  className="mf-storage-form-submit-labels"
                  aria-hidden="true"
                >
                  <span className="mf-storage-form-submit-idle">
                    {saveLabel}
                  </span>
                  <span className="mf-storage-form-submit-progress">
                    <span className="mf-storage-form-submit-spinner" />
                    正在保存
                  </span>
                </span>
              </button>
            )}
          </>
        )
      }
    >
      <CardOpeningSurface
        phase={openingPhase}
        shown={opening.shown}
        grow="styles"
      >
        {openingPhase === "ready" ? (
          <div className="mf-storage-card-grid">
            {/*
             * Save feedback floats above the form instead of entering the
             * scrolling step body: a rejected save must not shift the
             * confirmation or resize the footer.
             */}
            {(saveError !== null || authorityRefreshRequired) &&
              (authorityRefreshRequired ? (
                // The six reread stages follow the accepted design's panel:
                // an icon column, the bold title, the message body and the
                // reread action, with the close control in the right column
                // at every width.
                <section
                  className={`mf-offline-feedback mf-storage-form-feedback${saveError === null ? " mf-offline-feedback-warning" : ""}`}
                  role={saveError === null ? "status" : "alert"}
                  aria-label="保存结果"
                >
                  <span className="mf-offline-feedback-icon" aria-hidden="true">
                    !
                  </span>
                  <div>
                    <strong>{saveFeedback.title}</strong>
                    {saveFeedback.body !== null && <p>{saveFeedback.body}</p>}
                    <div className="mf-storage-save-next">
                      <p>
                        {copying
                          ? "复制源若有变化，将载入最新源设置，保留副本名称和 ID。"
                          : "请先重新读取当前配置。"}
                      </p>
                      <button
                        type="button"
                        className="mf-button mf-button-secondary"
                        onClick={onRefreshAuthority}
                      >
                        重新读取
                      </button>
                    </div>
                  </div>
                  {saveError !== null && (
                    <button
                      type="button"
                      className="mf-modal-close"
                      aria-label="关闭保存提示"
                      onClick={onDismissSaveError}
                    >
                      ×
                    </button>
                  )}
                </section>
              ) : (
                <section
                  className={`mf-storage-save-layer${saveError === null ? " is-warning" : " is-error"}`}
                  role={saveError === null ? "status" : "alert"}
                  aria-label="保存结果"
                >
                  <div className="mf-storage-save-text">
                    {saveNotice !== null &&
                      (saveTitle ? (
                        <div className="mf-storage-save-titled">
                          <span
                            className="mf-storage-save-mark"
                            aria-hidden="true"
                          >
                            !
                          </span>
                          <div>
                            <strong>{saveTitle}</strong>
                            <p>{saveNotice.message}</p>
                          </div>
                        </div>
                      ) : (
                        <p>{saveNotice.message}</p>
                      ))}
                  </div>
                  {saveError !== null && (
                    <button
                      type="button"
                      className="mf-modal-close"
                      aria-label={saveTitle ? "关闭保存提示" : "关闭提示"}
                      onClick={onDismissSaveError}
                    >
                      ×
                    </button>
                  )}
                </section>
              ))}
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
                      aria-disabled={actionsLocked || undefined}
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
                  <small>
                    仅支持小写字母、数字、下划线和连字符,创建后不可修改
                  </small>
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
                  <label
                    className="mf-files-toggle"
                    htmlFor="mf-storage-enabled"
                  >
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
                      ? "副本固定为停用。"
                      : "停用后仍可管理配置,但不会被新的库绑定使用"}
                  </small>
                  <label
                    className="mf-files-toggle"
                    htmlFor="mf-storage-readonly"
                  >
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
                  {confirmationReadiness.length > 0 && (
                    <p className="mf-storage-check-note">
                      凭据引用就绪:{" "}
                      {confirmationReadiness
                        .map((entry) => `${entry.env} (${entry.state})`)
                        .join(", ")}
                      ;凭据值不经过浏览器。
                    </p>
                  )}
                  <p className="mf-files-drawer-note">
                    保存只校验配置，不检查凭据或连接。保存后可用「查看」检查连接和读取。
                  </p>
                </div>
              )}
            </ScrollRegion>
          </div>
        ) : null}
      </CardOpeningSurface>
    </ModalCardShell>,
  );
}

import { useEffect, useRef } from "react";
import type { SystemStorage } from "../../entities/library/system-status";
import type {
  SaveMediaLibraryOptions,
  SaveResourceLibraryOptions,
} from "../../shared/api/library-configuration-api";
import {
  FormDiscardConfirmation,
  useFormExitHandoff,
} from "../../shared/ui/form-exit";
import { ModalCardShell, useModalLayer } from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  LibrarySaveRecoveryPanel,
  type LibrarySaveRecoveryView,
} from "./library-save-recovery";
import { useLibraryDraft, type LibraryDraftInput } from "./use-library-draft";

interface LibraryCardProps {
  readonly open: boolean;
  readonly storages: readonly SystemStorage[];
  readonly onClose: () => void;
  /** Final owner close after the shared exit already played (discard path). */
  readonly onClosed?: () => void;
  readonly saving: boolean;
  readonly saveError: string | null;
  readonly editing?: boolean;
  /** True while the explicit Edit read of the exact Active projection runs. */
  readonly reading?: boolean;
  /** A failed explicit Edit read: no candidate exists and no Save is offered. */
  readonly readError?: string | null;
  readonly onRetryRead?: () => void;
  /** The page's existing authority refresh for a failed explicit Edit read. */
  readonly onRefreshAuthority?: () => void;
  /** True between a legal close request and the shared card exit finishing. */
  readonly closing?: boolean;
  /** A Save whose publication still needs the operator's explicit read. */
  readonly recovery?: LibrarySaveRecoveryView | null;
  readonly verifying?: boolean;
  readonly verifyError?: string | null;
  readonly onVerify?: () => void;
  /** A verification result that ends this form with a legal exit. */
  readonly verified?: "published" | "unavailable" | null;
  readonly verifiedNotice?: string | null;
}

export type LibraryConfigCardProps<Candidate> = LibraryCardProps & {
  readonly initial?: Candidate;
  readonly onSave: (candidate: Candidate) => void;
};

export function AddMediaLibraryDrawer(
  props: LibraryConfigCardProps<SaveMediaLibraryOptions>,
) {
  if (!props.open) return null;
  return <LibraryConfigCard {...props} kind="media" />;
}

export function AddResourceLibraryDrawer(
  props: LibraryConfigCardProps<SaveResourceLibraryOptions>,
) {
  if (!props.open) return null;
  return <LibraryConfigCard {...props} kind="resource" />;
}

function LibraryConfigCard({
  storages,
  onClose,
  onClosed,
  saving,
  saveError,
  editing = false,
  reading = false,
  readError = null,
  onRetryRead,
  onRefreshAuthority,
  closing = false,
  recovery = null,
  verifying = false,
  verifyError = null,
  onVerify,
  verified = null,
  verifiedNotice = null,
  ...draftInput
}: LibraryCardProps & LibraryDraftInput) {
  const resource = draftInput.kind === "resource";
  const libraryLabel = resource ? "资源库" : "媒体库";
  const typeName = resource ? "ResourceLibrary" : "MediaLibrary";
  const fieldPrefix = resource ? "mf-library" : "mf-media-library";
  const firstFieldRef = useRef<HTMLInputElement | null>(null);
  const formLayerRef = useRef<HTMLDivElement | null>(null);
  const attemptCloseRef = useRef<() => void>(() => {});
  const {
    draft,
    step,
    validationError,
    selectedStorageId,
    selectedStorageName,
    isDirty,
    discard,
    changeField,
    goNext,
    goToStep,
    save,
  } = useLibraryDraft(draftInput, storages);

  const handoff = useFormExitHandoff({
    isDirty: () =>
      recovery === null && verified === null && !saving && isDirty(),
    isBusy: () => saving,
    formRef: formLayerRef,
    onDiscard: discard,
    exit: (_intent, kind) => {
      if (kind === "clean") {
        onClose();
        return;
      }
      if (onClosed !== undefined) onClosed();
      else onClose();
    },
  });
  const card = useModalLayer({
    onEscape: () => attemptCloseRef.current(),
    escapeDisabled: () => saving || closing || !handoff.formActive,
    active: handoff.formActive,
  });
  useEffect(() => {
    formLayerRef.current = card.layerRef.current;
  });
  const requestClose = () => {
    if (saving || closing || !handoff.formActive) return;
    if (verified !== null) {
      onClose();
      return;
    }
    handoff.requestExit(onClose);
  };
  useEffect(() => {
    attemptCloseRef.current = requestClose;
  });

  // A pending explicit Edit read keeps its stable card; the form exists only
  // once the exact projection has arrived, so late/cached data can never seed a
  // submit. The first field takes focus when editable content is ready.
  const formReady = !reading && readError === null;
  // While a Save waits for its explicit verification, and after a verification
  // proves this form is finished, the body only presents the submitted values.
  // Editing resumes only when the read proves a different Active that may be
  // replaced by an explicit Save.
  const fieldsDisabled = saving || recovery !== null || verified !== null;
  useEffect(() => {
    if (!formReady) {
      card.layerRef.current
        ?.querySelector<HTMLElement>(".mf-modal-close")
        ?.focus({ preventScroll: true });
      return;
    }
    firstFieldRef.current?.focus({ preventScroll: true });
  }, [card.layerRef, formReady]);

  // An unconfirmed or competing Save moves focus to its one verification
  // action, so the retained input and the read stay reachable on every step.
  useEffect(() => {
    if (recovery === null) return;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-library-save-recovery button")
      ?.focus();
  }, [card.layerRef, recovery]);

  // When the verification block ends, its focused button is gone; hand focus
  // to the footer's remaining primary action (Save or the single legal exit).
  const hadRecoveryRef = useRef(false);
  useEffect(() => {
    if (recovery !== null) {
      hadRecoveryRef.current = true;
      return;
    }
    if (!hadRecoveryRef.current) return;
    hadRecoveryRef.current = false;
    card.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-footer .mf-button-primary")
      ?.focus({ preventScroll: true });
  }, [card.layerRef, recovery]);
  const title = `${editing ? "编辑" : "添加"}${libraryLabel}`;
  const cardBody = reading ? (
    <div className="mf-modal-card-status">
      <p role="status">
        正在读取该{libraryLabel}的精确保存状态与当前 Active 配置…
      </p>
    </div>
  ) : readError !== null ? (
    <div className="mf-modal-card-status mf-modal-card-status-error">
      <div role="alert">
        <p>{readError}</p>
      </div>
      <div className="mf-actions">
        {onRetryRead !== undefined && (
          <button
            type="button"
            className="mf-button mf-button-primary"
            onClick={onRetryRead}
            disabled={closing}
          >
            重新读取
          </button>
        )}
        {onRefreshAuthority !== undefined && (
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onRefreshAuthority}
            disabled={closing}
          >
            刷新 Active 状态
          </button>
        )}
      </div>
    </div>
  ) : (
    <div className="mf-storage-card-grid">
      <ol
        className="mf-files-drawer-steps"
        aria-label={`${libraryLabel}配置步骤`}
      >
        {[
          ["1", "基本信息"],
          ["2", "存储位置"],
          ["3", "确认"],
        ].map(([number, label], index) => (
          <li
            key={number}
            className={step === index + 1 ? "is-active" : undefined}
          >
            <button
              type="button"
              disabled={saving || closing}
              onClick={() => goToStep(index + 1)}
            >
              <span>{number}</span> {label}
            </button>
          </li>
        ))}
      </ol>
      <ScrollRegion
        className="mf-files-drawer-body"
        frameClassName="mf-drawer-scroll"
        axis="both"
      >
        {recovery !== null && (
          <LibrarySaveRecoveryPanel
            recovery={recovery}
            verifying={verifying}
            verifyError={verifyError}
            closing={closing}
            onVerify={() => onVerify?.()}
          />
        )}
        {verifiedNotice !== null && (
          <p className="mf-storage-card-notice" role="status">
            {verifiedNotice}
          </p>
        )}
        {validationError !== null && (
          <p className="mf-files-drawer-error" role="alert">
            {validationError}
          </p>
        )}
        {saveError !== null && (
          <p className="mf-files-drawer-error" role="alert">
            {saveError}
          </p>
        )}
        {step === 1 && (
          <div className="mf-files-drawer-panel">
            <h3>基本信息</h3>
            <p className="mf-files-drawer-helper">
              设置{libraryLabel}的基本信息
            </p>
            <label htmlFor={`${fieldPrefix}-name`}>名称 *</label>
            <input
              id={`${fieldPrefix}-name`}
              ref={firstFieldRef}
              placeholder={resource ? "例如：115电影" : "例如：电影库"}
              maxLength={120}
              value={draft.name}
              disabled={fieldsDisabled}
              onChange={(event) => changeField("name", event.target.value)}
            />
            <small>请输入易于识别的名称</small>
            <label htmlFor={`${fieldPrefix}-id`}>{libraryLabel} ID *</label>
            <input
              id={`${fieldPrefix}-id`}
              placeholder={resource ? "例如：source" : "例如：movies"}
              maxLength={64}
              value={draft.libraryId}
              disabled={editing || fieldsDisabled}
              onChange={(event) => changeField("libraryId", event.target.value)}
            />
            <small>仅支持小写字母、数字、连字符，创建后不可修改</small>
            <label
              className="mf-files-toggle"
              htmlFor={`${fieldPrefix}-enabled`}
            >
              <span>状态</span>
              <input
                id={`${fieldPrefix}-enabled`}
                type="checkbox"
                checked={draft.enabled}
                disabled={fieldsDisabled}
                onChange={(event) =>
                  changeField("enabled", event.target.checked)
                }
              />
              <span>{draft.enabled ? "启用" : "停用"}</span>
            </label>
            <small>关闭后将在{libraryLabel}列表中隐藏，但不会删除数据</small>
          </div>
        )}
        {step === 2 && (
          <div className="mf-files-drawer-panel">
            <h3>存储位置</h3>
            <p className="mf-files-drawer-helper">
              选择 Storage，并设置安全的相对根路径
            </p>
            <label htmlFor={`${fieldPrefix}-storage`}>Storage *</label>
            <select
              id={`${fieldPrefix}-storage`}
              className="mf-select-full"
              value={selectedStorageId}
              disabled={fieldsDisabled}
              onChange={(event) => changeField("storageId", event.target.value)}
            >
              {storages.length === 0 && (
                <option value="">没有可用 Storage</option>
              )}
              {storages.map((storage) => (
                <option key={storage.id} value={storage.id}>
                  {storage.name}（{storage.id}）
                </option>
              ))}
            </select>
            <label htmlFor={`${fieldPrefix}-root`}>
              {libraryLabel}根路径 *
            </label>
            <input
              id={`${fieldPrefix}-root`}
              maxLength={4096}
              value={draft.rootPath}
              disabled={fieldsDisabled}
              onChange={(event) => changeField("rootPath", event.target.value)}
            />
            <small>
              {resource
                ? "仅填写 Storage 内的相对路径，不会访问任意主机路径"
                : "仅填写 Storage 内的相对路径，作为已整理媒体的目标根目录，不会访问任意主机路径"}
            </small>
            {resource && (
              <>
                <label htmlFor="mf-library-include-rules">包含规则</label>
                <textarea
                  id="mf-library-include-rules"
                  rows={3}
                  value={draft.includeRulesText}
                  disabled={fieldsDisabled}
                  onChange={(event) =>
                    changeField("includeRulesText", event.target.value)
                  }
                />
                <small>
                  每行一条规则；可写 glob 或
                  path/filename/extension/directory/regex 规则， 也可写成
                  kind:pattern。留空表示不限制。
                </small>
                <label htmlFor="mf-library-exclude-rules">排除规则</label>
                <textarea
                  id="mf-library-exclude-rules"
                  rows={3}
                  value={draft.excludeRulesText}
                  disabled={fieldsDisabled}
                  onChange={(event) =>
                    changeField("excludeRulesText", event.target.value)
                  }
                />
                <small>
                  每行一条规则；留空保留系统默认排除规则（临时文件、回收站等）。
                </small>
                <label htmlFor="mf-library-min-age">最小文件年龄（秒）</label>
                <input
                  id="mf-library-min-age"
                  inputMode="numeric"
                  value={draft.minimumAgeSeconds}
                  disabled={fieldsDisabled}
                  onChange={(event) =>
                    changeField("minimumAgeSeconds", event.target.value)
                  }
                />
                <label htmlFor="mf-library-modified-threshold">
                  最后修改阈值（秒）
                </label>
                <input
                  id="mf-library-modified-threshold"
                  inputMode="numeric"
                  value={draft.modifiedThresholdSeconds}
                  disabled={fieldsDisabled}
                  onChange={(event) =>
                    changeField("modifiedThresholdSeconds", event.target.value)
                  }
                />
                <label htmlFor="mf-library-stable-size">
                  稳定大小持续时间（秒）
                </label>
                <input
                  id="mf-library-stable-size"
                  inputMode="numeric"
                  value={draft.stableSizeDurationSeconds}
                  disabled={fieldsDisabled}
                  onChange={(event) =>
                    changeField("stableSizeDurationSeconds", event.target.value)
                  }
                />
                <small>
                  0 表示不等待；大于 0 时发现阶段会按真实间隔重新观察文件。
                </small>
              </>
            )}
          </div>
        )}
        {step === 3 && (
          <div className="mf-files-drawer-panel">
            <h3>确认</h3>
            <p className="mf-files-drawer-helper">
              确认 {typeName} 配置后再保存
            </p>
            <dl className="mf-files-drawer-summary">
              <div>
                <dt>名称</dt>
                <dd>{draft.name || "未填写"}</dd>
              </div>
              <div>
                <dt>{libraryLabel} ID</dt>
                <dd>{draft.libraryId || "未填写"}</dd>
              </div>
              <div>
                <dt>Storage</dt>
                <dd>{selectedStorageName}</dd>
              </div>
              <div>
                <dt>根路径</dt>
                <dd>
                  {draft.rootPath ||
                    (resource ? "未填写" : "/（Storage 根目录）")}
                </dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>{draft.enabled ? "启用" : "停用"}</dd>
              </div>
            </dl>
            <p className="mf-files-drawer-note">
              保存会验证并激活这个 {typeName}。被拒绝时候选配置不会发布，Storage
              不会被修改；页面会说明当前 Active 状态和下一步操作。
            </p>
          </div>
        )}
      </ScrollRegion>
    </div>
  );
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
  return (
    <>
      <ModalCardShell
        layerRef={card.layerRef}
        closing={closing || handoff.formExiting}
        hidden={handoff.formHidden}
        inert={handoff.formInert}
        busy={saving || reading || verifying}
        title={title}
        titleId={`${fieldPrefix}-config-title`}
        accessibleName={title}
        description={
          editing
            ? "编辑只提交当前读到的精确 Active 配置；被拒绝时旧 Active 与 Storage 内容均保持不变。"
            : `保存会验证并激活完整的 ${typeName} 配置；被拒绝时候选配置不会发布，Storage 内容不受影响。`
        }
        closeLabel={`关闭${title}`}
        closeDisabled={saving || closing}
        onRequestClose={requestClose}
        size="form"
        footer={
          verified !== null ? (
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={requestClose}
              disabled={closing}
            >
              关闭
            </button>
          ) : (
            <>
              <button
                type="button"
                className="mf-button mf-button-secondary"
                onClick={requestClose}
                disabled={saving || closing}
              >
                取消
              </button>
              {formReady &&
                (step < 3 ? (
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={goNext}
                    disabled={saving}
                  >
                    下一步
                  </button>
                ) : (
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={save}
                    disabled={saving || recovery !== null}
                    aria-busy={saving}
                    title={
                      recovery === null
                        ? undefined
                        : "请先核对当前配置，再决定是否保存"
                    }
                  >
                    {saving ? "保存中…" : editing ? "保存并激活" : "保存"}
                  </button>
                ))}
            </>
          )
        }
      >
        {cardBody}
      </ModalCardShell>
      {confirmation}
    </>
  );
}

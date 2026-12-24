import { useBlocker } from "@tanstack/react-router";
import type {
  StorageDetailModel,
  StorageInventoryItem,
} from "../../entities/storage/storage-management";
import { CardOpeningSurface } from "../../shared/ui/CardOpening";
import { ModalCardShell, useModalLayer } from "../../shared/ui/modal-card";
import { ReferenceBlockContent } from "../../shared/ui/reference-block-content";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import { useConfirmedStorageExit } from "./confirmed-storage-exit";
import {
  LIFECYCLE_LABELS,
  type StorageLifecycleConfirmationAction,
  type StorageLifecycleTarget,
} from "./storage-lifecycle";
import {
  rootPathLabel,
  StorageOperationProblem,
  useStorageOpeningFocus,
} from "./storage-management-presentation";

export interface StorageLifecycleConfirmation {
  readonly action: StorageLifecycleConfirmationAction;
  readonly target: StorageLifecycleTarget;
  readonly item: Pick<StorageInventoryItem, "id" | "name">;
  readonly entryId: string;
  readonly detail: StorageDetailModel | null;
  readonly reading: boolean;
  readonly error: string | null;
  readonly needsVerify: boolean;
  readonly busy: boolean;
  readonly readFailed?: boolean;
  readonly timeout?: boolean;
  /** The shared opening already painted this read's compact loading card. */
  readonly revealed?: boolean;
}

interface StorageLifecycleCardProps {
  readonly confirmation: StorageLifecycleConfirmation;
  readonly progress: boolean;
  readonly closing: boolean;
  readonly onExitFinished: (() => void) | null;
  readonly onConfirm: () => void;
  readonly onVerify: () => void;
  readonly onClose: () => void;
}

type StorageLifecycleOpeningPhase = "loading" | "ready" | "failed" | "timeout";

function lifecycleBlockingReferences(
  detail: StorageDetailModel,
  target: StorageLifecycleTarget,
) {
  const references = [
    ...detail.references.resourceLibraries.map((entry) => ({
      ...entry,
      kind: "资源库",
    })),
    ...detail.references.mediaLibraries.map((entry) => ({
      ...entry,
      kind: "媒体库",
    })),
  ];
  if (target === "enable") {
    return { references, blocked: [], incomplete: false };
  }
  const blocked =
    target === "remove"
      ? references
      : references.filter((entry) => entry.enabled);
  const incomplete =
    detail.references.truncated && detail.references.total > references.length;
  return { references, blocked, incomplete };
}

export function StorageLifecycleCard({
  confirmation,
  ...props
}: StorageLifecycleCardProps) {
  const { readFailed, timeout, detail, error, revealed } = confirmation;
  const openingPhase: StorageLifecycleOpeningPhase = readFailed
    ? timeout
      ? "timeout"
      : "failed"
    : detail !== null || error !== null
      ? "ready"
      : "loading";

  // The list keeps its focus until the shared opening paints the compact card.
  if (openingPhase === "loading" && revealed !== true) return null;
  return (
    <StorageLifecycleConfirmCard
      confirmation={confirmation}
      openingPhase={openingPhase}
      {...props}
    />
  );
}

function StorageLifecycleConfirmCard({
  confirmation,
  openingPhase,
  progress,
  closing: cancelling,
  onExitFinished,
  onConfirm,
  onVerify,
  onClose,
}: StorageLifecycleCardProps & {
  readonly openingPhase: StorageLifecycleOpeningPhase;
}) {
  const {
    action,
    target,
    item,
    entryId,
    detail,
    reading,
    error,
    needsVerify,
    busy,
    revealed,
  } = confirmation;
  const closing = cancelling || onExitFinished !== null;
  const subject = detail?.storage ?? item;
  const layer = useModalLayer({
    onEscape: onClose,
    escapeDisabled: () => busy || closing,
    invokerId: entryId,
    fallbackFocusId: entryId,
  });
  // The one sent lifecycle command keeps the card and its address until its
  // own result is handed back; after that the normal Back behavior resumes.
  useBlocker({
    shouldBlockFn: () => busy,
    enableBeforeUnload: false,
    withResolver: false,
  });
  useStorageOpeningFocus(layer.layerRef, openingPhase);
  useConfirmedStorageExit(layer.layerRef, onExitFinished);
  const impact =
    detail === null ? null : lifecycleBlockingReferences(detail, target);
  const blocked =
    impact !== null && (impact.blocked.length > 0 || impact.incomplete);
  const targetReached =
    action === "toggle" &&
    detail !== null &&
    detail.storage.enabled === (target === "enable");
  const referenceOnly = blocked && !targetReached && error === null;
  const title = referenceOnly
    ? impact.blocked.some((entry) => entry.enabled)
      ? "仍有启用的库引用"
      : impact.blocked.length > 0
        ? "仍有库引用"
        : "库引用尚未核清"
    : action === "remove"
      ? "移除存储配置"
      : target === "disable"
        ? "停用存储"
        : "启用存储";
  const confirmLabel =
    action === "remove"
      ? "确认移除"
      : target === "disable"
        ? "确认停用"
        : "确认启用";
  const progressLabel = `正在${LIFECYCLE_LABELS[target]}`;
  // The compact opening names the intended operation; whether an already
  // read reference list blocks it is only known after the read settles.
  const openingTitle =
    target === "remove"
      ? "移除存储配置"
      : target === "disable"
        ? "停用存储"
        : "启用存储";
  const confirmUnavailable = detail === null || blocked || targetReached;
  const confirmLocked =
    reading || busy || closing || needsVerify || error !== null;
  const closeLocked = busy || closing;
  const blockedReferences = blocked && (
    <div>
      {impact.blocked.length > 0 && (
        <ul>
          {impact.blocked.map((entry) => (
            <li key={`${entry.kind}-${entry.id}`}>
              {entry.kind}「{entry.name}」({entry.id}) ·{" "}
              {entry.enabled ? "已启用" : "已停用"}
            </li>
          ))}
        </ul>
      )}
      {impact.incomplete && (
        <p>引用清单不完整；请先到对应库页面核对全部引用。</p>
      )}
    </div>
  );
  // The loading mark, the failure mark and the timeout mark are one compact
  // card with its single close control; only the settled confirmation grows
  // this same card in place.
  const compact = openingPhase !== "ready";
  const cardClassName = [
    "mf-storage-lifecycle-confirm-card",
    !compact && referenceOnly ? "mf-reference-block-card" : "",
    compact ? "mf-card-opening-compact" : "",
    !compact && detail === null ? "mf-storage-operation-empty" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <ModalCardShell
      workspaceExit
      layerRef={layer.layerRef}
      closing={closing}
      busy={reading || busy}
      role={
        compact
          ? "dialog"
          : referenceOnly || action === "remove"
            ? "alertdialog"
            : "dialog"
      }
      title={compact ? openingTitle : title}
      titleId="mf-storage-lifecycle-title"
      accessibleName={`${compact ? openingTitle : title} ${subject.name}`}
      description={`${subject.name} · ${subject.id}`}
      closeLabel={`关闭${compact ? openingTitle : title}`}
      closeDisabled={closeLocked}
      keepCloseStyle
      onRequestClose={onClose}
      size="detail"
      cardClassName={cardClassName}
      bodyClassName={
        compact ? "mf-card-opening-body" : "mf-storage-operation-body"
      }
      footerClassName="mf-storage-card-actions"
      footer={
        compact || referenceOnly ? (
          <button
            key="dismiss"
            type="button"
            className="mf-button mf-button-primary mf-card-opening-dismiss"
            aria-disabled={closeLocked || undefined}
            onClick={() => {
              if (!closeLocked) onClose();
            }}
          >
            关闭
          </button>
        ) : (
          <>
            <button
              type="button"
              className="mf-button mf-button-secondary"
              aria-disabled={closeLocked || undefined}
              onClick={() => {
                if (!closeLocked) onClose();
              }}
            >
              取消
            </button>
            <button
              type="button"
              className={`mf-button mf-storage-lifecycle-confirm mf-storage-form-submit ${action === "remove" ? "mf-button-danger" : "mf-button-primary"}`}
              disabled={confirmUnavailable}
              aria-disabled={confirmLocked || undefined}
              aria-busy={progress || undefined}
              aria-label={progress ? progressLabel : confirmLabel}
              data-pending={progress || undefined}
              onClick={() => {
                if (!confirmLocked) onConfirm();
              }}
            >
              <span
                className="mf-storage-form-submit-labels"
                aria-hidden="true"
              >
                <span className="mf-storage-form-submit-idle">
                  {confirmLabel}
                </span>
                <span className="mf-storage-form-submit-progress">
                  <span className="mf-storage-form-submit-spinner" />
                  {progressLabel}
                </span>
              </span>
            </button>
          </>
        )
      }
    >
      <CardOpeningSurface phase={openingPhase} shown={revealed === true}>
        {compact ? null : (
          <>
            {error !== null && (
              <StorageOperationProblem label="存储操作问题">
                <p>{error}</p>
                <button
                  type="button"
                  className="mf-button mf-button-secondary"
                  aria-disabled={reading || closing || undefined}
                  onClick={() => {
                    if (!reading && !closing) onVerify();
                  }}
                >
                  重新读取
                </button>
              </StorageOperationProblem>
            )}
            {referenceOnly ? (
              <ReferenceBlockContent label="存储库引用">
                <p>
                  {target === "remove"
                    ? "本次未移除配置。请先在对应库中解除全部引用，包括已停用的库，再重新发起移除。"
                    : impact.blocked.length > 0
                      ? "本次未停用。请先把这些库改绑到其他已启用的存储，或停用对应库，再重新发起停用。"
                      : "本次未停用。核对全部引用后，再重新发起停用。"}
                </p>
                {blockedReferences}
              </ReferenceBlockContent>
            ) : (
              <ScrollRegion
                className="mf-modal-body mf-modal-body-scroll"
                frameClassName="mf-modal-body-frame"
                axis="y"
                label="存储操作确认正文"
                focusable
                role="region"
              >
                <p>
                  {action === "remove"
                    ? "仅移除配置，不会删除磁盘或远程存储上的文件。"
                    : target === "disable"
                      ? "停用后配置仍保留，新的库绑定和媒体操作不再使用此存储。"
                      : "启用后，此存储可重新用于新的库绑定与媒体操作。"}
                </p>
                {detail !== null && (
                  <>
                    <dl className="mf-storage-detail-facts">
                      <div className="mf-storage-detail-fact">
                        <dt>当前位置</dt>
                        <dd>
                          {rootPathLabel(
                            detail.storage.type,
                            detail.storage.location.rootPath,
                          )}
                        </dd>
                      </div>
                      <div className="mf-storage-detail-fact">
                        <dt>当前状态</dt>
                        <dd>
                          {detail.storage.enabled ? "已启用" : "已停用"} · 共{" "}
                          {detail.references.total} 项库引用
                        </dd>
                      </div>
                    </dl>
                    {targetReached && (
                      <p role="status">
                        当前状态已达到本次操作意图，无需再次提交；本次只读取了当前配置。
                      </p>
                    )}
                  </>
                )}
                {blockedReferences}
              </ScrollRegion>
            )}
          </>
        )}
      </CardOpeningSurface>
    </ModalCardShell>
  );
}

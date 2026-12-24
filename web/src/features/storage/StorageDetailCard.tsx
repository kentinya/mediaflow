import { useCallback, useEffect, useRef, useState } from "react";
import type {
  StorageActiveIdentity,
  StorageDetailModel,
} from "../../entities/storage/storage-management";
import { CardOpeningSurface } from "../../shared/ui/CardOpening";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
  WORKSPACE_CARD_EXIT_MS,
} from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  useStorageDetailCheck,
  type StorageDetailNotice,
  type StorageViewIntent,
} from "./storage-detail-check";
import {
  locationLabel,
  StorageOperationProblem,
  StorageStateBadge,
  useStorageOpeningFocus,
} from "./storage-management-presentation";

interface StorageDetailCardProps {
  readonly detail: StorageDetailModel | null;
  readonly entryId: string;
  readonly notice: StorageDetailNotice | null;
  readonly opening: {
    readonly phase: "loading" | "failed" | "timeout" | "ready";
    readonly shown: boolean;
  };
  readonly openingDetail: string | null;
  readonly closing: boolean;
  readonly onClose: () => void;
}

export function useStorageDetailCard(
  token: string | null,
  onActiveChange: () => void,
) {
  const [selectedIntent, setIntent] = useState<StorageViewIntent | null>(null);
  const nextIntentId = useRef(0);
  const intent = selectedIntent?.principalId === token ? selectedIntent : null;
  const read = useStorageDetailCheck(intent, onActiveChange);
  const withdraw = read.withdraw;

  const discard = useCallback(() => {
    withdraw();
    setIntent(null);
  }, [withdraw]);

  const open = (
    principalId: string,
    storageId: string,
    active: StorageActiveIdentity,
  ) => {
    withdraw();
    setIntent({
      intentId: ++nextIntentId.current,
      principalId,
      storageId,
      entryId: `mf-view-storage-${storageId}`,
      active,
    });
  };

  useEffect(() => {
    if (
      intent === null ||
      (read.phase !== "reading" && read.phase !== "loading")
    ) {
      return undefined;
    }
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") discard();
    };
    document.addEventListener("keydown", cancelOnEscape);
    return () => document.removeEventListener("keydown", cancelOnEscape);
  }, [intent, read.phase, discard]);

  const { closing, beginClose } = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const close = () => {
    // Withdraw immediately so a pending read cannot replace a closing card
    // or start a diagnostic. An already issued check settles independently.
    withdraw();
    beginClose(discard);
  };

  // During the silent read the list retains its focus and remains interactive.
  const cardProps: StorageDetailCardProps | null =
    intent === null || read.phase === "reading"
      ? null
      : {
          detail: read.detail,
          entryId: read.entryId ?? intent.entryId,
          notice: read.notice,
          openingDetail: read.missing ? "存储已不在当前配置中" : null,
          opening: { phase: read.phase, shown: read.shown },
          closing,
          onClose: close,
        };

  return {
    storageId: intent?.storageId,
    openingKey: intent === null ? null : `view:${intent.intentId}`,
    openingMissing: read.phase === "failed" && read.missing,
    open,
    discard,
    cardProps,
  };
}

export function StorageDetailCard({
  detail,
  entryId,
  notice,
  opening,
  openingDetail,
  closing,
  onClose,
}: StorageDetailCardProps) {
  const card = useModalLayer({
    onEscape: onClose,
    escapeDisabled: () => closing,
    invokerId: entryId,
    fallbackFocusId: entryId,
  });
  useStorageOpeningFocus(card.layerRef, opening.phase);
  const ready = opening.phase === "ready" && detail !== null;
  const title = "查看存储";
  const compact = opening.phase !== "ready";
  const cardClassName = [
    "mf-rules-form-card",
    "mf-rules-form-card-complex",
    "mf-unified-card",
    "mf-storage-detail-card",
    compact ? "mf-card-opening-compact" : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  return (
    <ModalCardShell
      workspaceExit
      layerRef={card.layerRef}
      closing={closing}
      busy={opening.phase === "loading"}
      title={title}
      titleId="mf-storage-detail-title"
      accessibleName={ready ? `存储详情 ${detail.storage.name}` : undefined}
      description={null}
      closeLabel={ready ? "关闭存储详情" : "关闭查看存储"}
      closeDisabled={closing}
      keepCloseStyle
      onRequestClose={onClose}
      size="detail"
      cardClassName={cardClassName}
      bodyClassName={
        ready ? "mf-storage-operation-body" : "mf-card-opening-body"
      }
      footerClassName="mf-storage-card-actions"
      footer={
        <button
          type="button"
          className={`mf-button mf-button-primary${compact ? " mf-card-opening-dismiss" : ""}`}
          aria-disabled={closing || undefined}
          onClick={() => {
            if (!closing) onClose();
          }}
        >
          关闭
        </button>
      }
    >
      <CardOpeningSurface
        phase={opening.phase}
        shown={opening.shown}
        detail={opening.phase === "failed" ? openingDetail : null}
      >
        {ready ? (
          <>
            {notice !== null && (
              <StorageOperationProblem label="存储详情问题">
                <h3>{notice.title}</h3>
                <p>{notice.summary}</p>
              </StorageOperationProblem>
            )}
            <ScrollRegion
              className="mf-modal-body mf-modal-body-scroll"
              frameClassName="mf-modal-body-frame"
              axis="y"
              label="存储详情正文"
              focusable
              role="region"
            >
              <StorageDetailFacts detail={detail} />
            </ScrollRegion>
          </>
        ) : null}
      </CardOpeningSurface>
    </ModalCardShell>
  );
}

const PROVIDER_TYPE_LABELS: Readonly<Record<string, string>> = {
  local: "本地存储",
  smb: "SMB",
  openlist: "OpenList",
  s3: "S3",
  r2: "R2",
  "s3-compatible": "S3 兼容",
};

function providerTypeLabel(type: string): string {
  return PROVIDER_TYPE_LABELS[type] ?? type;
}

const CAPABILITY_LABELS: Readonly<Record<string, string>> = {
  can_move: "移动",
  can_copy: "复制",
  can_delete: "删除",
  can_hard_link: "硬链接",
  can_soft_link: "软链接",
};

function StorageDetailFacts({
  detail,
}: {
  readonly detail: StorageDetailModel;
}) {
  const storage = detail.storage;
  const capabilities = Object.entries(storage.capabilities)
    .filter(([, value]) => value)
    .map(([key]) => CAPABILITY_LABELS[key] ?? key);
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
  const omitted = Math.max(0, detail.references.total - references.length);
  return (
    <div className="mf-storage-detail-grid">
      <section
        className="mf-storage-detail-section"
        aria-labelledby="mf-storage-detail-facts"
      >
        <h3 id="mf-storage-detail-facts">基本信息</h3>
        <dl className="mf-storage-detail-facts">
          <div className="mf-storage-detail-fact">
            <dt>存储</dt>
            <dd>
              {storage.name} · {providerTypeLabel(storage.type)} ·{" "}
              <code>{storage.id}</code>
            </dd>
          </div>
          <div className="mf-storage-detail-fact">
            <dt>配置状态</dt>
            <dd className="mf-storage-detail-badges">
              <StorageStateBadge enabled={storage.enabled} />
              {storage.readOnly && (
                <span className="mf-storage-readonly-tag">只读</span>
              )}
            </dd>
          </div>
          <div className="mf-storage-detail-fact">
            <dt>根路径 / 位置</dt>
            <dd>
              <code className="mf-storage-detail-path">
                {locationLabel(storage.type, storage.location)}
              </code>
            </dd>
          </div>
          <div className="mf-storage-detail-fact">
            <dt>适配器声明能力</dt>
            <dd>
              {!storage.capabilitiesKnown ? (
                "暂无适配器能力声明"
              ) : capabilities.length === 0 ? (
                "适配器声明无写入能力"
              ) : (
                <div className="mf-storage-detail-badges">
                  {capabilities.map((capability) => (
                    <span className="mf-storage-detail-pill" key={capability}>
                      {capability}
                    </span>
                  ))}
                </div>
              )}
            </dd>
          </div>
          {storage.secretReadiness.length > 0 && (
            <div className="mf-storage-detail-fact">
              <dt>凭据引用</dt>
              <dd>
                <ul className="mf-storage-detail-credentials">
                  {storage.secretReadiness.map((entry) => (
                    <li key={entry.field}>
                      <span>{entry.field}</span>
                      <span
                        className={
                          entry.state === "SET"
                            ? "mf-storage-credential-ready"
                            : "mf-storage-credential-missing"
                        }
                      >
                        {entry.state === "SET" ? "已就绪" : "缺失"}
                      </span>
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          )}
        </dl>
      </section>
      <section
        className="mf-storage-detail-section"
        aria-labelledby="mf-storage-detail-references"
      >
        <div className="mf-storage-detail-section-heading">
          <h3 id="mf-storage-detail-references">引用情况</h3>
          <span>共 {detail.references.total} 项</span>
        </div>
        <dl className="mf-storage-detail-counts">
          <div>
            <dt>资源库</dt>
            <dd>{storage.references.resourceLibraries}</dd>
          </div>
          <div>
            <dt>媒体库</dt>
            <dd>{storage.references.mediaLibraries}</dd>
          </div>
        </dl>
        {references.length === 0 ? (
          <p className="mf-storage-detail-empty">暂无库引用</p>
        ) : (
          <ul className="mf-storage-detail-references">
            {references.map((entry) => (
              <li key={`${entry.kind}-${entry.id}`}>
                <div className="mf-storage-detail-reference-heading">
                  <div>
                    <span className="mf-storage-detail-reference-kind">
                      {entry.kind}
                    </span>
                    <span className="mf-storage-detail-reference-name">
                      {entry.name}
                    </span>
                  </div>
                  <StorageStateBadge enabled={entry.enabled} />
                </div>
                <code>{entry.id}</code>
                <code className="mf-storage-detail-path">
                  {entry.path === "" ? "/" : `/${entry.path}`}
                </code>
              </li>
            ))}
          </ul>
        )}
        {detail.references.truncated && (
          <p className="mf-storage-ref-truncated" role="note">
            当前列出 {references.length} 项，其余 {omitted} 项未展示。
          </p>
        )}
      </section>
    </div>
  );
}

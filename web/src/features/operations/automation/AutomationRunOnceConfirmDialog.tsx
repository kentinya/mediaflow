import { useCallback, useEffect, useId, useRef } from "react";
import { useSilentOpeningEscape } from "../../../shared/ui/opening-escape";
import type { AutomationDefinitionModel } from "../../../entities/operations/automation";
import { fetchAutomationFormAuthority } from "../../../shared/api/automation-api";
import { useAuthToken } from "../../../shared/api/auth-context";
import { Button } from "../../../shared/ui/Button";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import {
  ModalCardShell,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../../shared/ui/modal-card";
import { useAutomationOpening } from "./automation-opening";
import { ApiReadError } from "../../../shared/api/api-errors";

export const AUTOMATION_RUN_ONCE_PRIMARY_LIMIT = 100;

/**
 * The list Run-once card.
 *
 * The card keeps the saved row snapshot and reads only the current authority
 * and resource-library name it needs. The shared opening gives the read its
 * one bounded card: a fast answer opens the confirmation directly, a slow one
 * paints the compact card first, and eight seconds without a result is the
 * timeout. Cancel receives focus only after the confirmation is settled.
 */
export function AutomationRunOnceConfirmDialog({
  definition,
  entryId,
  submitting,
  progressShown,
  waitForDefinition,
  onCancel,
  onStale,
  onConfirm,
}: {
  readonly definition: AutomationDefinitionModel;
  readonly entryId: string;
  readonly submitting: boolean;
  readonly progressShown: boolean;
  /** Reopening awaits the in-flight current-list row inside the same opening. */
  readonly waitForDefinition?: Promise<AutomationDefinitionModel | null>;
  readonly onCancel: () => void;
  /** The observed row no longer matches the current Active; refresh the list. */
  readonly onStale?: (definitionId: string) => void;
  readonly onConfirm: (
    definition: AutomationDefinitionModel,
  ) => Promise<(() => void) | undefined>;
}) {
  const token = useAuthToken();
  const titleId = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const locked = submitting || exit.closing;
  const requestClose = () => {
    if (locked) return;
    exit.beginClose(onCancel);
  };
  const read = useCallback(
    async (fetchImpl: Parameters<typeof fetchAutomationFormAuthority>[1]) => {
      // A reopened conflict awaits the list read already in flight. The shared
      // opening owns the silent half second, the two-second painted minimum and
      // the eight-second timeout across both this wait and the authority read.
      const resolved = await (waitForDefinition ?? Promise.resolve(definition));
      if (resolved === null) throw new Error("automation definition removed");
      const result = await fetchAutomationFormAuthority(token, fetchImpl);
      if (!result.ok) {
        if (result.status === 401) throw new ApiReadError("unauthorized");
        if (result.status === 403) throw new ApiReadError("forbidden");
      }
      return { authority: result, definition: resolved };
    },
    [definition, token, waitForDefinition],
  );
  const opening = useAutomationOpening({
    subject: `automation:run-once:${definition.document.id}`,
    read,
    isFailure: (value) => !value.authority.ok,
  });
  useSilentOpeningEscape(opening.phase, () => {
    onCancel();
  });
  const authority =
    opening.value !== null && opening.value.authority.ok
      ? opening.value.authority.model
      : null;
  const openedDefinition = opening.value?.definition ?? definition;
  const resource =
    authority === null
      ? null
      : authority.resourceLibraries.find(
          (library) =>
            library.id === openedDefinition.document.resourceLibraryId,
        );
  const observed = openedDefinition.activeConfiguration;
  const activeConflict =
    authority !== null &&
    (resource === undefined ||
      observed === null ||
      authority.active.revisionId !== observed.revisionId ||
      authority.active.revisionSequence !== observed.revisionSequence);
  const staleNotified = useRef(false);
  useEffect(() => {
    if (!activeConflict || staleNotified.current) return;
    staleNotified.current = true;
    onStale?.(openedDefinition.document.id);
  }, [activeConflict, onStale, openedDefinition.document.id]);
  const compact =
    opening.phase === "loading" ||
    opening.phase === "failed" ||
    opening.phase === "timeout" ||
    activeConflict;
  const phase =
    opening.phase === "timeout"
      ? "timeout"
      : opening.phase === "loading"
        ? "loading"
        : "failed";
  const detail =
    opening.detail ??
    (activeConflict ? "任务或配置已更新；关闭后从任务列表重新打开。" : null);
  const layer = useModalLayer({
    active: opening.phase !== "reading",
    scrollLock: opening.phase !== "reading",
    onEscape: requestClose,
    escapeDisabled: () => locked,
    fallbackFocusId: entryId,
  });

  useEffect(() => {
    if (opening.phase === "reading") return;
    if (compact) {
      layer.layerRef.current
        ?.querySelector<HTMLElement>(".mf-modal-close")
        ?.focus({ preventScroll: true });
      return;
    }
    cancelRef.current?.focus();
  }, [compact, layer.layerRef, opening.phase]);

  if (opening.phase === "reading") return null;

  async function confirm() {
    if (locked || compact) return;
    const complete = await onConfirm(openedDefinition);
    if (complete === undefined) return;
    exit.beginClose(() => {
      onCancel();
      complete();
    });
  }

  const effectiveLimit = Math.min(
    openedDefinition.document.itemLimit,
    AUTOMATION_RUN_ONCE_PRIMARY_LIMIT,
  );
  const sourceScope =
    openedDefinition.document.sourceScope?.trim() || "整个资源库";

  return (
    <ModalCardShell
      workspaceExit
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={submitting || opening.phase === "loading"}
      title={compact && phase !== "loading" ? "读取失败" : "确认运行一次"}
      titleId={titleId}
      description="确认后才会提交本次运行，不会启用或修改定时计划。"
      closeLabel="关闭运行确认"
      closeDisabled={locked && !compact}
      keepCloseStyle
      onRequestClose={requestClose}
      role="dialog"
      size="detail"
      cardClassName={[
        "mf-automation-confirm-card",
        "mf-automation-run-once-confirm",
        compact ? "mf-card-opening-compact" : "",
        compact && phase !== "loading"
          ? "mf-card-opening-compact mf-card-opening-answered"
          : "",
        compact ? "mf-card-opening-transition" : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      bodyClassName={
        compact ? "mf-card-opening-body" : "mf-automation-confirm-body"
      }
      bodyLabel="运行一次确认正文"
      footerClassName="mf-automation-confirm-footer"
      footer={
        compact ? (
          <button
            type="button"
            className="mf-button mf-button-primary mf-card-opening-dismiss"
            onClick={requestClose}
          >
            关闭
          </button>
        ) : (
          <>
            <button
              ref={cancelRef}
              type="button"
              className="mf-button mf-button-secondary"
              aria-disabled={locked || undefined}
              onClick={requestClose}
            >
              取消
            </button>
            <Button
              type="button"
              className="mf-automation-run-once-submit"
              aria-disabled={locked || undefined}
              progress={{
                shown: progressShown,
                label: "正在提交",
                idleLabel: "确认运行",
              }}
              onClick={() => void confirm()}
            >
              确认运行
            </Button>
          </>
        )
      }
    >
      <CardOpeningSurface
        phase={compact ? phase : "ready"}
        shown={opening.shown}
        detail={phase === "failed" ? detail : null}
      >
        <dl className="mf-automation-confirm-summary">
          <div>
            <dt>任务</dt>
            <dd>{openedDefinition.document.name}</dd>
          </div>
          <div>
            <dt>资源库</dt>
            <dd>
              {resource?.name ?? openedDefinition.document.resourceLibraryId}
            </dd>
          </div>
          <div>
            <dt>来源范围</dt>
            <dd>{sourceScope}</dd>
          </div>
          <div>
            <dt>本次单次上限</dt>
            <dd>{effectiveLimit} 项</dd>
          </div>
        </dl>
        <p className="mf-dashboard-meta">
          受理后会创建真实整理任务；受理不等于文件整理成功，进度和结果在任务中心查看。
        </p>
      </CardOpeningSurface>
    </ModalCardShell>
  );
}

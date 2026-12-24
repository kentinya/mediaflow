import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { submitFilesDiscovery } from "../../shared/api/files-organize-api";
import { newRequestId } from "../../shared/api/request-id";
import {
  operationsLandingSearch,
  type readOperationsReturnContext,
} from "../../shared/navigation/operations-return";
import {
  ManualOrganizeDialog,
  type ManualOrganizeDialogSession,
} from "../operations/organize/ManualOrganizeDialog";
import { RunDetailPanel } from "../operations/tasks/RunDetailPanel";
import {
  EMPTY_RUN_CONTROL_SESSION,
  type RunControlSession,
} from "../operations/tasks/use-run-detail-lifecycle";
import { readRunDetailState } from "../operations/tasks/run-detail-state";
import { runOverviewQueryOptions } from "../operations/tasks/run-query";
import { TaskItemRecoverySessionProvider } from "../operations/tasks/task-item-recovery-session";
import {
  readFilesRun,
  readOrganizeSessionSearch,
  updateFilesRunRoute,
  updateOrganizeRouteState,
} from "./resource-files-location";

function discoveryAdmissionFailureMessage(
  code: string,
  reason?: string | null,
): string {
  switch (code) {
    case "source_missing":
      return "所选文件夹或文件已不存在，请刷新后重试。";
    case "source_symlink":
      return "符号链接不会被整理，请选择真实的文件夹或文件。";
    case "source_unsupported":
      return "所选条目的类型不支持整理，请选择普通文件夹或文件。";
    case "source_excluded":
      // The refusal reason is what the operator must read: a temporary download,
      // a configured extension exclusion, a depth bound and a directory rule are
      // different problems with different next actions.  Only the first two are
      // deliberate exclusions; a depth refusal is a reachability fact.
      switch (reason) {
        case "temporary_file":
          return (
            "所选文件仍在下载或写入(临时后缀)，未创建整理工作；" +
            "请等下载结束后再选择该文件。"
          );
        case "excluded_extension_rule":
          return (
            "所选文件命中配置的扩展名排除规则，未创建整理工作；" +
            "请选择其他文件，或调整资源库策略并重新发布。"
          );
        case "configured_depth_exceeded":
          return (
            "所选条目超出资源库配置的深度上限，整理不会进入该层级，未创建整理工作；" +
            "请选择更浅的文件夹，或提高配置深度并重新发布。"
          );
        case "configured_exclude":
          return (
            "所选条目被资源库配置的排除规则排除，未创建整理工作；" +
            "请选择其他条目，或调整资源库策略并重新发布。"
          );
        case "not_included":
          return (
            "所选条目不在资源库配置的包含范围内，未创建整理工作；" +
            "请选择其他条目，或调整资源库策略并重新发布。"
          );
        default:
          return (
            "所选条目被配置明确排除(临时/下载中的文件或配置的扩展名排除规则)，" +
            "未创建任何整理工作；请选择其他文件，或结束下载后再提交。"
          );
      }
    case "source_already_organizing":
      // One verified concrete source is already held by an unfinished organizing
      // work.  The operator opens that real work; nothing here starts a second one.
      return "所选文件已有未结束的整理工作,未创建重复任务;请打开已有整理继续或取消。";
    case "source_owned_by_another_operator":
      // Another operator's unfinished work holds the source.  Its identity is not
      // published (that is their private context), so the operator can only pick
      // other files or wait for that work to settle.
      return (
        "所选文件已被其他操作员未结束的整理工作占用，本次未创建重复任务；" +
        "请选择其他文件，或等对方工作完成/取消后再提交。"
      );
    case "admission_not_committed":
      // The scope changed before this source could be committed.  No durable work
      // holds it, so the truthful next action is to submit it again.
      return "所选范围在提交前发生变化,该文件未加入整理工作;请刷新后重新提交这次选择。";
    case "source_not_included":
      return "所选文件夹不满足配置的包含规则，未创建任何整理工作；请选择其他文件夹，或更新资源库策略后重新发布。";
    case "invalid_path":
    case "malformed_selection":
      return "所选范围无效，请重新选择资源库内的文件夹或文件。";
    case "selection_empty":
      return "请选择至少一个文件夹或文件。";
    case "selection_over_limit":
      return "所选范围过大，请缩小选择后重试。";
    case "capacity_full":
    case "queue_full":
      return (
        "系统整理队列已满，本次没有创建整理工作；已选择的范围和摘要未改变。" +
        "请等待其他整理完成或进入人工等待，然后显式重新提交这次选择。"
      );
    case "resource_library_not_found":
      return "所选资源库不可用，请刷新后重新选择。";
    case "forbidden":
    case "permission_denied":
      return "当前账号没有创建整理任务的权限。";
    case "storage_unavailable":
    case "transport_unavailable":
    case "service_unavailable":
      // A lost/failed admission response is an unknown outcome, never a
      // promise that no work was created: the admission may already be
      // durable. The reconciliation read below locates the original record
      // before any resubmission is allowed.
      return "暂时无法确认发现申请结果;正在读取同一申请的持久状态,不会重复创建。";
    default:
      return "无法开始整理发现，请刷新后重试。";
  }
}

export function useResourceFilesOrganize({
  token,
  operationsReturn,
  refreshFiles,
}: {
  readonly token: string | null;
  readonly operationsReturn: ReturnType<typeof readOperationsReturnContext>;
  readonly refreshFiles: () => void;
}) {
  const [previewError, setPreviewError] = useState<string | null>(null);

  /**
   * Slice53 RO-1: an admitted Files selection opens the one centered
   * preparation/review/confirmation card over this unchanged Files background
   * (library, directory, selection and scroll position stay mounted) instead
   * of leaving for the legacy full page. A refused admission never opens the
   * card: it stays an inline Files failure with the selection intact for an
   * explicit retry.
   */
  const [organizeSession, setOrganizeSession] =
    useState<ManualOrganizeDialogSession | null>(readOrganizeSessionSearch);
  const [organizeRun, setOrganizeRun] = useState(readFilesRun);
  const [runControls, setRunControls] = useState<
    ReadonlyMap<string, RunControlSession>
  >(new Map());
  const organizeRunQuery = useQuery(
    runOverviewQueryOptions(
      token,
      organizeSession === null ? (organizeRun?.id ?? "") : "",
    ),
  );
  const openOrganizeDialog = (session: ManualOrganizeDialogSession) => {
    setOrganizeSession(session);
    if (session.phase === "admitted") {
      updateOrganizeRouteState(session.discoveryId);
    }
  };
  const closeOrganizeDialog = () => {
    setOrganizeSession(null);
    // Closing never cancels the durable admission; it only stops this URL
    // from re-opening the card, so a refresh cannot resurrect a discarded one.
    updateOrganizeRouteState(null);
  };
  /** Swap the card, not the Files route or the mounted directory. */
  const showOrganizeRun = (taskId: string) => {
    updateFilesRunRoute(taskId);
    setOrganizeRun({
      id: taskId,
      detail: readRunDetailState({}),
      handoff: true,
    });
    setOrganizeSession(null);
  };
  const closeOrganizeRun = () => {
    updateFilesRunRoute(null);
    setOrganizeRun(null);
    refreshFiles();
  };

  const organizeMutation = useMutation({
    mutationFn: async ({
      libraryId,
      paths,
    }: {
      readonly libraryId: string;
      readonly paths: readonly string[];
    }) => {
      if (paths.length === 0) {
        throw new Error("请选择至少一个可整理的文件夹或文件。");
      }
      // Single, multiple, folder and mixed selections all enter the one
      // in-context creation workspace.  The backend admits one durable
      // preparation, and the resident Worker performs the bounded
      // metadata-only walk plus the complete analysis before linking the
      // exact zero-mutation plan summary.  Nothing is executed here.
      //
      // The caller generates its own identity for this exact request *before*
      // submitting.  The backend resolves the immutable Active pin at
      // admission time, so a pin this page rendered earlier cannot prove
      // which admission the POST became: a successor activation legally
      // admits the same relative scope under a new pin, and an equivalent
      // older open admission can exist under the rendered pin.  The echoed
      // request identity is the genuine proof a lost response reconciles
      // against.
      const requestId = newRequestId();
      const admitted = await submitFilesDiscovery(token, {
        resourceLibraryId: libraryId,
        paths,
        autoPrepare: true,
        ...(requestId === null ? {} : { requestId }),
      });
      if (!admitted.ok) {
        const message = discoveryAdmissionFailureMessage(
          admitted.code,
          admitted.reason,
        );
        if (
          admitted.status === 0 ||
          admitted.status >= 500 ||
          admitted.code === "malformed_response"
        ) {
          // The response was lost, but the admission may already be
          // durable. Reconcile first: locate the durable record this exact
          // request created instead of ever resubmitting a duplicate
          // admission.  Without a client identity there is no proof at all,
          // so the honest unresolved state stands rather than a guess.
          // Reconcile by *this* request's own durable identity, on this library's
          // own bounded work read.  The rendered Storage/pin binding is
          // deliberately not used as proof: a successor activation legitimately
          // re-admits the same relative scope under a different pin, so
          // navigating there would present another live source context as the
          // recovered request.  Nothing here resubmits.
          if (requestId === null) throw new Error(message);
          return { kind: "unknown" as const, libraryId, paths, requestId };
        }
        throw new Error(message);
      }
      return { kind: "discovery" as const, id: admitted.discoveryId };
    },
    onSuccess: (admitted) => {
      setPreviewError(null);
      if (admitted.kind === "unknown") {
        setOrganizeSession({
          phase: "submitting",
          resourceLibraryId: admitted.libraryId,
          paths: admitted.paths,
          requestId: admitted.requestId,
        });
        return;
      }
      // Slice53: the durable discovery opens the preparation card on this
      // same page; browsing, selection and scroll position stay untouched.
      // Its identity also enters this route's URL, so a reload or a reconnect
      // reopens exactly this preparation instead of admitting a duplicate.
      openOrganizeDialog({ phase: "admitted", discoveryId: admitted.id });
    },
    onError: (error) => {
      closeOrganizeDialog();
      setPreviewError(
        error instanceof Error
          ? error.message
          : "无法创建整理准备，请刷新后重试",
      );
    },
  });

  const startOrganize = (libraryId: string, paths: readonly string[]) => {
    setPreviewError(null);
    // A fresh request now owns the card. Only its admitted preparation may
    // become the identity that a refresh restores.
    updateOrganizeRouteState(null);
    setOrganizeSession({
      phase: "submitting",
      resourceLibraryId: libraryId,
      paths,
    });
    organizeMutation.mutate({ libraryId, paths });
  };

  const organizeDialog =
    organizeSession !== null || organizeRun !== null ? (
      <TaskItemRecoverySessionProvider key={token ?? "disconnected"}>
        {organizeSession !== null ? (
          <ManualOrganizeDialog
            host="files"
            session={organizeSession}
            onPreparationFound={(discoveryId) =>
              openOrganizeDialog({ phase: "admitted", discoveryId })
            }
            onClose={closeOrganizeDialog}
            onHandoff={showOrganizeRun}
          />
        ) : organizeRun !== null ? (
          <RunDetailPanel
            key={organizeRun.id}
            query={organizeRunQuery}
            fromOrganizeHandoff={organizeRun.handoff}
            onClose={closeOrganizeRun}
            detailState={organizeRun.detail}
            onDetailStateChange={(patch) => {
              const detail = { ...organizeRun.detail, ...patch };
              updateFilesRunRoute(organizeRun.id, detail);
              setOrganizeRun({ ...organizeRun, detail });
            }}
            controlSession={
              runControls.get(organizeRun.id) ?? EMPTY_RUN_CONTROL_SESSION
            }
            onControlSession={(patch) =>
              setRunControls((previous) =>
                new Map(previous).set(organizeRun.id, {
                  ...(previous.get(organizeRun.id) ??
                    EMPTY_RUN_CONTROL_SESSION),
                  ...patch,
                }),
              )
            }
            preparationLinkSearch={{
              ...operationsLandingSearch(operationsReturn, organizeRun.id),
              dialog: "organize",
            }}
            fallbackFocusId="mf-files-title"
            suspended={false}
          />
        ) : null}
      </TaskItemRecoverySessionProvider>
    ) : null;

  return {
    previewError,
    clearPreviewError: () => setPreviewError(null),
    organizing: organizeMutation.isPending,
    organizeDialogOpen: organizeSession !== null || organizeRun !== null,
    startOrganize,
    organizeDialog,
  };
}

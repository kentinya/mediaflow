import { useEffect, useRef } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  reconcileSystemSettings,
  type ConfigurationStatus,
} from "../../shared/api/configuration-api";
import {
  asRecord,
  numberValue,
  revisionIdOf,
  readStatusModel,
  type StatusModel,
} from "./configuration-revision-view";
import type { ConfigurationImportDraft } from "./use-configuration-import";
import type { ConfigurationRevision } from "./use-configuration-revision";
import {
  JSON_IMPORT_LABEL,
  jsonImportReadback,
  reconciledActiveText,
  verifiedPublicationNotice,
  writePendingApply,
  type ApplyReconciliation,
  type ConfigurationPublication,
  type PendingApply,
} from "./use-configuration-publication";

export function useConfigurationVerification({
  token,
  principalId,
  query,
  model,
  revision,
  draft,
  publication,
}: {
  readonly token: string | null;
  readonly principalId: string | null;
  readonly query: UseQueryResult<ConfigurationStatus>;
  readonly model: StatusModel;
  readonly revision: Pick<
    ConfigurationRevision,
    "selectionId" | "loadRevision"
  >;
  readonly draft: Pick<
    ConfigurationImportDraft,
    "clearJsonImport" | "reviewRejectedImport"
  >;
  readonly publication: ConfigurationPublication;
}) {
  const { selectionId, loadRevision } = revision;
  const { clearJsonImport, reviewRejectedImport } = draft;
  const {
    busy,
    setBusy,
    pendingApply,
    awaitingVerification,
    verifiedSubmissionRef,
    setAwaitingVerification,
    setPendingApply,
    applyReceipt,
    setApplyReceipt,
    notice,
    setNotice,
    setReadNotice,
  } = publication;
  const verificationInFlightRef = useRef(false);
  const verifyOutcomeRef = useRef<(pending: PendingApply) => void>(() => {});

  // A completed import keeps its publication identity, not a frozen Active.
  const reconciliation =
    applyReceipt?.kind === "json-import"
      ? jsonImportReadback(applyReceipt, model)
      : (applyReceipt?.result ?? null);
  const displayedNotice =
    notice ??
    (busy === null &&
    applyReceipt?.kind === "json-import" &&
    reconciliation !== null
      ? verifiedPublicationNotice(
          `${JSON_IMPORT_LABEL}已发布`,
          applyReceipt.submissionId,
          reconciliation,
        )
      : null);

  const verifyApplicationOutcome = async (pending: PendingApply) => {
    if (busy !== null || verificationInFlightRef.current) return;
    verificationInFlightRef.current = true;
    verifiedSubmissionRef.current = pending.submissionId;
    setBusy({ kind: "verify" });
    setReadNotice(null);
    try {
      const isJsonImport =
        pending.kind === "configuration" && pending.label === JSON_IMPORT_LABEL;
      const result = await reconcileSystemSettings(token, pending.submissionId);
      const refreshed = await query.refetch({ throwOnError: isJsonImport });
      const currentData = refreshed.data;
      const currentActive =
        isJsonImport && !readStatusModel(currentData).activeHealthy
          ? null
          : asRecord(currentData?.active);
      const currentActiveId = revisionIdOf(currentActive);
      const currentVersion =
        numberValue(currentActive?.revisionSequence) ??
        numberValue(currentActive?.version);
      const receiptState =
        typeof result.state === "string" ? result.state : "UNRESOLVED";
      const committed =
        receiptState === "COMMITTED" || receiptState === "SUPERSEDED";
      const committedRevisionId =
        typeof result.committedRevisionId === "string"
          ? result.committedRevisionId
          : null;
      const pendingSelection =
        pending.kind === "settings" ? pending.selectionId : null;
      if (pendingSelection !== null) {
        await loadRevision(pendingSelection);
      }
      if (currentActiveId !== null && currentActiveId !== pendingSelection) {
        await loadRevision(currentActiveId);
      }
      const readback: ApplyReconciliation = {
        state: receiptState,
        committedRevisionId,
        nextAction:
          typeof result.nextAction === "string" ? result.nextAction : null,
        currentRevisionId: currentActiveId,
        currentVersion,
      };
      if (isJsonImport && committed) {
        setApplyReceipt({
          kind: "json-import",
          submissionId: pending.submissionId,
          committedRevisionId,
        });
        clearJsonImport();
        setNotice(null);
      } else {
        setApplyReceipt({ kind: "verification", result: readback });
      }
      if (
        result.state === "UNRESOLVED" ||
        (isJsonImport && !committed && receiptState !== "NOT_COMMITTED")
      ) {
        setReadNotice(
          "无法证明本次请求的持久结果；写入保持阻止。当前生效值已按真实读回显示，系统没有重新发布。",
        );
        return;
      }
      setAwaitingVerification(false);
      setPendingApply(null);
      writePendingApply(principalId, null);
      if (isJsonImport && committed) return;
      if (committed) {
        setNotice(
          verifiedPublicationNotice(
            pending.kind === "configuration"
              ? `${pending.label}已发布`
              : "本次应用已发布",
            pending.submissionId,
            readback,
          ),
        );
      } else {
        if (isJsonImport) {
          reviewRejectedImport(currentData);
        }
        const currentCopy = reconciledActiveText(readback);
        setNotice({
          tone: "warning",
          title:
            pending.kind === "configuration"
              ? `${pending.label}未发布`
              : "本次应用未发布",
          text: isJsonImport
            ? `已确认本次没有发布；${currentCopy}。`
            : `已通过同一请求身份的持久证据确认本次没有发布；${currentCopy}，当前生效值保持原样。你的输入仍在对应位置，可核对后再次明确应用。`,
        });
      }
    } catch {
      setReadNotice(
        "无法完成只读核实；写入保持阻止。请确认服务可用后再次核实，系统不会自动重发发布请求。",
      );
    } finally {
      verificationInFlightRef.current = false;
      setBusy(null);
    }
  };

  useEffect(() => {
    verifyOutcomeRef.current = (pending) => {
      void verifyApplicationOutcome(pending);
    };
  });

  // A reconnect or tab return carries an outstanding request identity into the
  // same read-only reconciliation instead of only refreshing current state.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      if (awaitingVerification && pendingApply !== null) {
        verifyOutcomeRef.current(pendingApply);
        return;
      }
      void query.refetch();
      if (selectionId !== null) void loadRevision(selectionId);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [awaitingVerification, loadRevision, pendingApply, query, selectionId]);

  useEffect(() => {
    if (!awaitingVerification || pendingApply === null || busy !== null) return;
    if (verifiedSubmissionRef.current === pendingApply.submissionId) return;
    void verifyApplicationOutcome(pendingApply);
    // The exact retained submission is verified once; reconnect/return and the
    // manual fallback retry an unreadable reconciliation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingVerification, pendingApply, busy]);

  const verifyConfigurationState = async () => {
    if (busy !== null) return;
    if (pendingApply !== null) {
      await verifyApplicationOutcome(pendingApply);
      return;
    }
    setBusy({ kind: "verify" });
    try {
      const result = await query.refetch();
      if (result.error !== null || result.data === undefined) {
        setReadNotice(
          "无法核实当前权威状态；在核实成功前不会允许再次写入。请确认服务可用后再次核实。",
        );
        return;
      }
      let revisionOk = true;
      if (selectionId !== null) {
        revisionOk = await loadRevision(selectionId);
      }
      if (!revisionOk) {
        setReadNotice(
          "配置状态已读取，但当前修订读取失败；仍不能完整确认上一次写入的结果，写入保持阻止。",
        );
        return;
      }
      setAwaitingVerification(false);
      setNotice({
        tone: "success",
        title: "已核实当前配置状态",
        text: "系统不会自动重发上一次操作；请根据当前生效配置和未保存输入决定下一步。",
      });
    } finally {
      setBusy(null);
    }
  };

  return { verifyConfigurationState, displayedNotice, reconciliation };
}

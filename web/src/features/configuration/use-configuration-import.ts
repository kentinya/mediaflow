import { useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  ConfigurationApiError,
  ConfigurationConflictError,
  importConfigurationPackage,
  publishConfiguration,
  type ConfigurationStatus,
} from "../../shared/api/configuration-api";
import { configurationMutationFailure } from "./configuration-mutation-failure";
import {
  asRecord,
  numberValue,
  revisionIdOf,
  readStatusModel,
  text,
  type StatusModel,
} from "./configuration-revision-view";
import { configurationStatusKey as QUERY_KEY } from "./settings-queries";
import {
  JSON_IMPORT_LABEL,
  newApplySubmissionId,
  writePendingApply,
  type ConfigurationPublication,
  type PendingConfigurationPublication,
} from "./use-configuration-publication";
import type { ConfigurationRevision } from "./use-configuration-revision";

function documentImportBaseline(revision: Record<string, unknown> | null) {
  const revisionId = revisionIdOf(revision);
  const version =
    numberValue(revision?.revisionSequence) ?? numberValue(revision?.version);
  const digest = text(revision?.digest, "");
  if (revisionId === null || version === null || digest === "") return null;
  return {
    expectedActiveRevisionId: revisionId,
    expectedActiveVersion: version,
    expectedActiveDigest: digest,
  };
}

type DocumentImportBaseline = ReturnType<typeof documentImportBaseline>;

function sameDocumentBaseline(
  left: DocumentImportBaseline,
  right: DocumentImportBaseline,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.expectedActiveRevisionId === right.expectedActiveRevisionId &&
    left.expectedActiveVersion === right.expectedActiveVersion &&
    left.expectedActiveDigest === right.expectedActiveDigest
  );
}

function activeDocumentBaseline(model: StatusModel): DocumentImportBaseline {
  return model.activeHealthy
    ? documentImportBaseline(model.activeRecord)
    : null;
}

type ImportFile =
  | { name: string; state: "reading" | "failed" }
  | { name: string; state: "ready"; text: string };

export function useConfigurationImportDraft(
  model: StatusModel,
  query: UseQueryResult<ConfigurationStatus>,
) {
  const [importMode, setImportMode] = useState<"json" | "package">("json");
  const [jsonImportFile, setJsonImportFile] = useState<ImportFile | null>(null);
  const [jsonImportBaseline, setJsonImportBaseline] =
    useState<DocumentImportBaseline>(null);
  const [jsonImportReview, setJsonImportReview] = useState<
    DocumentImportBaseline | "read"
  >(null);
  const [packageImportFile, setPackageImportFile] = useState<ImportFile | null>(
    null,
  );
  const importFile = importMode === "json" ? jsonImportFile : packageImportFile;
  const setImportFile =
    importMode === "json" ? setJsonImportFile : setPackageImportFile;
  const [importError, setImportError] = useState<string | null>(null);

  const activeImportBaseline = activeDocumentBaseline(model);
  const jsonImportMatchesActive = sameDocumentBaseline(
    jsonImportBaseline,
    activeImportBaseline,
  );
  const jsonImportNeedsReview =
    jsonImportReview !== null ||
    (jsonImportBaseline !== null && !jsonImportMatchesActive);
  const reviewedBaseline =
    jsonImportReview === "read" ? null : jsonImportReview;
  // The displayed review stays pinned even if a background read sees a successor.
  const jsonImportConfirmation =
    activeImportBaseline !== null && !query.isError ? reviewedBaseline : null;

  const selectImportFile = async (file: File) => {
    if (
      importMode === "json" &&
      importFile === null &&
      !jsonImportNeedsReview
    ) {
      setJsonImportBaseline(activeImportBaseline);
    }
    const selection: ImportFile = { name: file.name, state: "reading" };
    setImportFile(selection);
    setImportError(null);
    let result: ImportFile;
    try {
      result = { name: file.name, state: "ready", text: await file.text() };
    } catch {
      result = { name: file.name, state: "failed" };
    }
    setImportFile((current) => (current === selection ? result : current));
  };

  const clearJsonImport = () => {
    setJsonImportFile(null);
    setJsonImportBaseline(null);
    setJsonImportReview(null);
    setImportError(null);
  };

  const readJsonImportReview = async () => {
    setJsonImportReview("read");
    const result = await query.refetch();
    if (result.isSuccess) {
      setJsonImportReview(
        activeDocumentBaseline(readStatusModel(result.data)) ?? "read",
      );
    }
  };

  const changeImportMode = (mode: "json" | "package") => {
    setImportMode(mode);
    setImportError(null);
  };

  const removeImportFile = () => {
    setImportFile(null);
    setImportError(null);
  };

  const reviewRejectedImport = (data: ConfigurationStatus | undefined) => {
    const submittedBaseline = reviewedBaseline ?? jsonImportBaseline;
    const currentBaseline = activeDocumentBaseline(readStatusModel(data));
    if (
      submittedBaseline !== null &&
      !sameDocumentBaseline(submittedBaseline, currentBaseline)
    ) {
      setJsonImportReview(currentBaseline ?? "read");
    }
  };

  return {
    importMode,
    changeImportMode,
    importFile,
    importError,
    setImportError,
    selectImportFile,
    removeImportFile,
    clearJsonImport,
    readJsonImportReview,
    jsonImportNeedsReview,
    jsonImportConfirmation,
    jsonImportReview,
    jsonImportMatchesActive,
    jsonImportBaseline,
    setPackageImportFile,
    reviewRejectedImport,
  };
}

export type ConfigurationImportDraft = ReturnType<
  typeof useConfigurationImportDraft
>;

export function useConfigurationImport({
  token,
  principalId,
  model,
  query,
  revision,
  draft,
  publication,
}: {
  readonly token: string | null;
  readonly principalId: string | null;
  readonly model: StatusModel;
  readonly query: UseQueryResult<ConfigurationStatus>;
  readonly revision: Pick<
    ConfigurationRevision,
    "selectionId" | "latestPublishedRef" | "setSelectionId" | "loadRevision"
  >;
  readonly draft: ConfigurationImportDraft;
  readonly publication: ConfigurationPublication;
}) {
  const client = useQueryClient();
  const { selectionId, latestPublishedRef, setSelectionId, loadRevision } =
    revision;
  const {
    busy,
    awaitingVerification,
    setBusy,
    setNotice,
    setPendingApply,
    setAwaitingVerification,
    setApplyReceipt,
    verifiedSubmissionRef,
  } = publication;
  const {
    importFile,
    importMode,
    jsonImportConfirmation,
    jsonImportBaseline,
    jsonImportNeedsReview,
    jsonImportMatchesActive,
    setImportError,
    readJsonImportReview,
    setPackageImportFile,
    clearJsonImport,
  } = draft;
  const [replacementText, setReplacementText] = useState("");
  const [replacementError, setReplacementError] = useState<string | null>(null);

  const refreshAfterPublication = async () => {
    void client.invalidateQueries({ queryKey: QUERY_KEY });
    const next = await query.refetch();
    const activeRecord = asRecord(next.data?.active);
    const activeId = revisionIdOf(activeRecord);
    if (activeId !== null) {
      latestPublishedRef.current = {
        revisionId: activeId,
        revisionVersion:
          numberValue(activeRecord?.revisionSequence) ??
          numberValue(activeRecord?.version),
      };
      setSelectionId(activeId);
      await loadRevision(activeId);
    }
  };

  const importFailureMessage = (error: unknown, fromFile = false): string => {
    if (
      error instanceof ConfigurationApiError &&
      error.details?.reason === "retired_system_paths"
    ) {
      const correction =
        "配置不再支持 cachePath、logPath 和 exportPath。本次未发布，";
      if (error.code === "package_import_validation_failed") {
        return (
          correction + "请选择不含这些字段的配置包，或导入修正后的完整 JSON。"
        );
      }
      return (
        correction +
        (fromFile
          ? "请移除这些字段后重新选择并应用。"
          : "请移除这些字段后再次应用。")
      );
    }
    if (
      error instanceof ConfigurationApiError &&
      error.code === "invalid_request" &&
      error.details?.objectKind === "Webhook" &&
      error.details.field === "secretEnv" &&
      error.details.reason === "invalid_environment_variable_name"
    ) {
      return (
        "Webhook 的 secretEnv 必须是合法的环境变量名：以英文字母或下划线开头，只含英文字母、数字和下划线。本次未发布，" +
        (fromFile
          ? "请修正文件后重新选择并应用。"
          : "请在保留的 JSON 中修正后再次应用。")
      );
    }
    const failure = configurationMutationFailure(error, "import");
    const nextAction =
      error instanceof ConfigurationApiError ? error.nextAction : null;
    return nextAction === null
      ? failure.message
      : `${failure.message} ${nextAction}`;
  };

  const applyReplacement = async () => {
    if (busy !== null || awaitingVerification) return;
    if (!model.canManage || !model.canActivate) {
      setReplacementError("当前账号没有管理并激活配置的权限；本次没有发布。");
      return;
    }
    let document: unknown;
    try {
      document = JSON.parse(replacementText);
    } catch {
      setReplacementError(
        "完整配置必须是合法 JSON；本次没有发送任何发布请求。",
      );
      return;
    }
    if (
      document === null ||
      typeof document !== "object" ||
      Array.isArray(document)
    ) {
      setReplacementError("完整配置必须是一个 JSON 对象；本次没有发布。");
      return;
    }
    const submissionId = newApplySubmissionId();
    if (submissionId === null) {
      setReplacementError(
        "当前浏览器无法生成安全的请求标识；本次没有发送发布请求，请更新浏览器后重试。",
      );
      return;
    }
    const pending: PendingConfigurationPublication = {
      kind: "configuration",
      submissionId,
      label: "完整配置替换",
      selectionId,
    };
    setBusy({ kind: "import" });
    setReplacementError(null);
    setNotice(null);
    try {
      const published = await publishConfiguration(token, {
        document,
        replaceActive: true,
        submissionId,
      });
      setPendingApply(null);
      writePendingApply(principalId, null);
      setAwaitingVerification(false);
      verifiedSubmissionRef.current = submissionId;
      setReplacementText("");
      setNotice({
        tone: "success",
        title: "完整配置已发布",
        text: `已应用并读回新的生效配置${
          typeof published.revisionId === "string"
            ? `（${published.revisionId}）`
            : ""
        }。可在「配置内容」查看生效配置。`,
      });
      await refreshAfterPublication();
    } catch (error) {
      const message = importFailureMessage(error);
      setReplacementError(message);
      if (configurationMutationFailure(error, "import").verifyRequired) {
        setPendingApply(pending);
        writePendingApply(principalId, pending);
        setAwaitingVerification(true);
        setApplyReceipt(null);
        setNotice({
          tone: "error",
          title: "完整配置发布结果待核实",
          text: "本次发布没有收到可确认的回包。系统不会重复发布；正在用同一请求身份只读核对本次结果和当前生效值。",
        });
        void client.invalidateQueries({ queryKey: QUERY_KEY });
      } else {
        setPendingApply(null);
        writePendingApply(principalId, null);
        setAwaitingVerification(false);
        setNotice({
          tone: "error",
          title: "完整配置未发布",
          text: message,
        });
      }
    } finally {
      setBusy(null);
    }
  };

  const applyConfigurationImport = async () => {
    if (busy !== null || awaitingVerification || importFile?.state !== "ready")
      return;
    if (!model.canManage || !model.canActivate) {
      setImportError("当前账号没有管理并激活配置的权限；本次没有发布。");
      return;
    }
    const importBaseline = jsonImportConfirmation ?? jsonImportBaseline;
    if (
      importMode === "json" &&
      jsonImportNeedsReview &&
      jsonImportConfirmation === null
    ) {
      setBusy({ kind: "read-import" });
      try {
        await readJsonImportReview();
      } finally {
        setBusy(null);
      }
      return;
    }
    if (
      importMode === "json" &&
      jsonImportConfirmation === null &&
      (query.isError || !jsonImportMatchesActive)
    )
      return;
    const importText = importFile.text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      setImportError(
        importMode === "package"
          ? "配置包文件不是有效的 JSON，本次未导入。请选择修正后的文件。"
          : "完整配置文件不是有效的 JSON，本次未发布。请选择修正后的文件。",
      );
      return;
    }
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      setImportError(
        importMode === "package"
          ? "配置包文件必须包含一个 JSON 对象。请选择修正后的文件。"
          : "完整配置文件必须包含一个 JSON 对象。请选择修正后的文件。",
      );
      return;
    }
    const submissionId = newApplySubmissionId();
    if (submissionId === null) {
      setImportError(
        "当前浏览器无法生成安全的请求标识；本次没有发送发布请求，请更新浏览器后重试。",
      );
      return;
    }
    const label =
      importMode === "package" ? "脱敏配置包导入" : JSON_IMPORT_LABEL;
    const pending: PendingConfigurationPublication = {
      kind: "configuration",
      submissionId,
      label,
      selectionId,
    };
    setBusy({ kind: "import" });
    setImportError(null);
    setNotice(null);
    if (importMode === "json") setApplyReceipt(null);
    try {
      if (importMode === "package") {
        const imported = await importConfigurationPackage(
          token,
          importText,
          submissionId,
        );
        const revision = asRecord(imported.revision);
        setPackageImportFile(null);
        setNotice({
          tone: "success",
          title: "脱敏配置包已导入并发布",
          text: `配置包已通过校验并成为新的生效快照${
            typeof revision?.revisionId === "string"
              ? `（${revision.revisionId}）`
              : ""
          }。可在「配置内容」查看生效配置。`,
        });
      } else {
        const published = await publishConfiguration(token, {
          document: parsed,
          ...importBaseline,
          submissionId,
        });
        clearJsonImport();
        setNotice({
          tone: "success",
          title: "完整配置已发布",
          text: `配置已通过校验并成为新的生效快照${
            typeof published.revisionId === "string"
              ? `（${published.revisionId}）`
              : ""
          }。可在「配置内容」查看生效配置。`,
        });
      }
      setPendingApply(null);
      writePendingApply(principalId, null);
      setAwaitingVerification(false);
      verifiedSubmissionRef.current = submissionId;
      await refreshAfterPublication();
    } catch (error) {
      const jsonConflict =
        importMode === "json" && error instanceof ConfigurationConflictError;
      const message = jsonConflict
        ? "生效配置已更新，本次未发布。"
        : importFailureMessage(error, true);
      setImportError(message);
      if (configurationMutationFailure(error, "import").verifyRequired) {
        setPendingApply(pending);
        writePendingApply(principalId, pending);
        setAwaitingVerification(true);
        setApplyReceipt(null);
        setNotice({
          tone: "error",
          title: `${label}结果待核实`,
          text: "本次发布没有收到可确认的回包。系统不会重复发布；正在用同一请求身份只读核对本次结果和当前生效值。",
        });
        void client.invalidateQueries({ queryKey: QUERY_KEY });
      } else {
        setPendingApply(null);
        writePendingApply(principalId, null);
        setAwaitingVerification(false);
        setNotice({
          tone: "error",
          title:
            importMode === "package" ? "脱敏配置包未导入" : "完整配置未发布",
          text: message,
        });
        if (jsonConflict) await readJsonImportReview();
      }
    } finally {
      setBusy(null);
    }
  };

  return {
    applyConfigurationImport,
    applyReplacement,
    replacementText,
    replacementError,
    setReplacementText,
  };
}

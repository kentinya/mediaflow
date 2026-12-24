import { useEffect, useRef, useState } from "react";
import {
  configurationMutationFailure,
  type MutationAction,
} from "./configuration-mutation-failure";
import type { StatusModel } from "./configuration-revision-view";

const PENDING_APPLY_PREFIX = "mediaflow.configuration.apply-pending:v1:";

export interface PendingSettingsApply {
  readonly kind: "settings";
  readonly submissionId: string;
  readonly groupId: string;
  readonly selectionId: string;
  readonly body: Record<string, unknown>;
  readonly startedValues: Record<string, string>;
  readonly startedBaseline: Record<string, string>;
  readonly submittedPaths: readonly string[];
}

export interface PendingConfigurationPublication {
  readonly kind: "configuration";
  readonly submissionId: string;
  /** The exact operator action this request identity belongs to. */
  readonly label: string;
  readonly selectionId: string | null;
}

export type PendingApply =
  PendingSettingsApply | PendingConfigurationPublication;

export interface ApplyReconciliation {
  readonly state: string;
  readonly committedRevisionId: string | null;
  readonly nextAction: string | null;
  readonly currentRevisionId: string | null;
  readonly currentVersion: number | null;
}

interface JsonImportReceipt {
  readonly kind: "json-import";
  readonly submissionId: string;
  readonly committedRevisionId: string | null;
}

type ApplyReceipt =
  | JsonImportReceipt
  | { readonly kind: "verification"; readonly result: ApplyReconciliation };

export function newApplySubmissionId(): string | null {
  try {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === "function")
      return cryptoApi.randomUUID();
    if (typeof cryptoApi?.getRandomValues === "function") {
      const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (value) =>
        value.toString(16).padStart(2, "0"),
      ).join("");
      return `apply-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    return null;
  } catch {
    return null;
  }
}

function pendingApplyKey(principalId: string): string {
  return `${PENDING_APPLY_PREFIX}${encodeURIComponent(principalId).slice(0, 200)}`;
}

export function readPendingApply(
  principalId: string | null,
): PendingApply | null {
  if (principalId === null || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(pendingApplyKey(principalId));
    if (raw === null) return null;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const record = value as Record<string, unknown>;
    const submissionId = record["submissionId"];
    if (typeof submissionId !== "string" || submissionId === "") return null;
    // The first retained shape predates whole-document request identities and
    // therefore names a settings group. A record of unknown kind is never
    // guessed into a publication request.
    if (record["kind"] === "configuration") {
      const label = record["label"];
      const selectionId = record["selectionId"];
      if (
        typeof label !== "string" ||
        label === "" ||
        (selectionId !== null && typeof selectionId !== "string")
      ) {
        return null;
      }
      return {
        kind: "configuration",
        submissionId,
        label,
        selectionId: selectionId as string | null,
      };
    }
    const groupId = record["groupId"];
    const selectionId = record["selectionId"];
    const body = record["body"];
    const startedValues = record["startedValues"];
    const startedBaseline = record["startedBaseline"];
    const submittedPaths = record["submittedPaths"];
    if (
      typeof groupId !== "string" ||
      typeof selectionId !== "string" ||
      body === null ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      startedValues === null ||
      typeof startedValues !== "object" ||
      Array.isArray(startedValues) ||
      startedBaseline === null ||
      typeof startedBaseline !== "object" ||
      Array.isArray(startedBaseline) ||
      !Array.isArray(submittedPaths)
    ) {
      return null;
    }
    return {
      kind: "settings",
      submissionId,
      groupId,
      selectionId,
      body: body as Record<string, unknown>,
      startedValues: startedValues as Record<string, string>,
      startedBaseline: startedBaseline as Record<string, string>,
      submittedPaths: submittedPaths.filter(
        (item): item is string => typeof item === "string",
      ),
    };
  } catch {
    return null;
  }
}

export function writePendingApply(
  principalId: string | null,
  pending: PendingApply | null,
): void {
  if (principalId === null || typeof window === "undefined") return;
  try {
    const key = pendingApplyKey(principalId);
    if (pending === null) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(pending));
    }
  } catch {
    // The backend audit remains authoritative; unavailable browser storage
    // cannot change what this request published or how it is verified.
  }
}

export const JSON_IMPORT_LABEL = "完整配置导入";

export function jsonImportReadback(
  receipt: JsonImportReceipt,
  model: StatusModel,
): ApplyReconciliation {
  const currentRevisionId = model.activeHealthy ? model.activeId : null;
  return {
    state:
      currentRevisionId === null
        ? "PUBLISHED"
        : currentRevisionId === receipt.committedRevisionId
          ? "COMMITTED"
          : "SUPERSEDED",
    committedRevisionId: receipt.committedRevisionId,
    nextAction: null,
    currentRevisionId,
    currentVersion: model.activeHealthy ? model.activeVersion : null,
  };
}

type NoticeTone = "success" | "warning" | "error";

export interface Notice {
  readonly tone: NoticeTone;
  readonly title: string;
  readonly text: string;
}

export function reconciledActiveText(result: ApplyReconciliation): string {
  return result.currentRevisionId === null
    ? "当前没有可用的生效配置"
    : `当前生效配置为 ${result.currentRevisionId}${
        result.currentVersion === null
          ? ""
          : `（序号 ${result.currentVersion}）`
      }`;
}

export function verifiedPublicationNotice(
  title: string,
  submissionId: string,
  result: ApplyReconciliation,
): Notice {
  const current = result.state === "COMMITTED";
  const superseded = result.state === "SUPERSEDED";
  return {
    tone: current ? "success" : "warning",
    title: superseded ? `${title}，已被后续发布替换` : title,
    text: `本次请求身份 ${submissionId.slice(0, 8)}… 的结果：${
      current
        ? "是当前生效值"
        : superseded
          ? "曾发布，当前生效值已更新"
          : "曾发布"
    }；${reconciledActiveText(result)}。表单中尚未提交的输入仍保留。`,
  };
}

export interface BusyState {
  readonly kind: "save" | "export" | "import" | "read-import" | "verify";
  readonly revisionId?: string;
  readonly groupId?: string;
}

export function useConfigurationPublication() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [readNotice, setReadNotice] = useState<string | null>(null);
  const [awaitingVerification, setAwaitingVerification] = useState(false);
  const [pendingApply, setPendingApply] = useState<PendingApply | null>(null);
  const [applyReceipt, setApplyReceipt] = useState<ApplyReceipt | null>(null);
  const verifiedSubmissionRef = useRef<string | null>(null);
  const [busy, setBusy] = useState<BusyState | null>(null);
  const busyRef = useRef<BusyState | null>(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const writeFailure = (error: unknown, action: MutationAction) => {
    const failure = configurationMutationFailure(error, action);
    setNotice({
      tone: "error",
      title: failure.title,
      text: failure.message,
    });
    if (failure.verifyRequired) setAwaitingVerification(true);
    return failure;
  };

  return {
    notice,
    setNotice,
    readNotice,
    setReadNotice,
    awaitingVerification,
    setAwaitingVerification,
    pendingApply,
    setPendingApply,
    applyReceipt,
    setApplyReceipt,
    verifiedSubmissionRef,
    busy,
    setBusy,
    busyRef,
    writeFailure,
  };
}

export type ConfigurationPublication = ReturnType<
  typeof useConfigurationPublication
>;

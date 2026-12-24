import type { StorageSaveNotice } from "./StorageEditDrawer";
import {
  readStorageFormSubmission,
  submitStorageForm,
  type StorageFormSubmission,
  type StorageSubmissionReceipt,
} from "../../shared/api/storage-configuration-api";
import { authStore } from "../../shared/api/auth-store";
import { startCommandSubmission } from "../../shared/ui/command-submission";

export const STORAGE_FORM_TIMEOUT = "操作超时，请以实际页面为准";

export interface StorageCommandSignIn {
  readonly returnToSignIn: () => void;
  readonly expiredSignIn: (options: { readonly nextAction: string }) => void;
}

type TerminalReceipt = Exclude<
  StorageSubmissionReceipt,
  { state: "UNRESOLVED" }
>;

export function waitForStorageSubmission<T>(
  principal: string,
  submissionId: string,
  attempt: (
    signal: AbortSignal,
    submit: (
      send: () => Promise<StorageSubmissionReceipt>,
    ) => Promise<TerminalReceipt>,
  ) => Promise<TerminalReceipt | T>,
  onSlow: () => void,
  onResult: (
    result: TerminalReceipt | T | "timeout",
    reconciled: boolean,
  ) => void,
  onSettled?: (
    result: TerminalReceipt | T | "timeout",
    reconciled: boolean,
  ) => void,
) {
  const generation = authStore.getGeneration();
  const ownerToken = authStore.getToken();
  const attemptAbort = new AbortController();
  let reconciled = false;
  type Sent = TerminalReceipt | T | StorageSubmissionReceipt;
  const waiting = startCommandSubmission<Sent, TerminalReceipt>({
    send: () =>
      attempt(
        attemptAbort.signal,
        (send) => send() as Promise<TerminalReceipt>,
      ),
    reconcile: async (signal) => {
      const receipt = await readStorageFormSubmission(
        principal,
        submissionId,
        signal,
      );
      if (receipt.state === "UNRESOLVED") return null;
      reconciled = true;
      return receipt;
    },
    answered: (result) => {
      if (
        typeof result === "object" &&
        result !== null &&
        "state" in result &&
        result.state === "UNRESOLVED"
      ) {
        return false;
      }
      return true;
    },
    isCurrent: () =>
      authStore.getGeneration() === generation &&
      authStore.getToken() === ownerToken,
    onConfirmed: (outcome) => {
      const value = outcome.kind === "reply" ? outcome.value : outcome.value;
      if (
        typeof value === "object" &&
        value !== null &&
        "state" in value &&
        value.state === "UNRESOLVED"
      ) {
        return;
      }
      onSettled?.(value as TerminalReceipt | T, reconciled);
    },
    onProgress: onSlow,
    onOutcome: (outcome) => {
      if (outcome.kind === "abandoned") {
        attemptAbort.abort();
        return;
      }
      if (outcome.kind === "timeout") {
        attemptAbort.abort();
        onResult("timeout", reconciled);
        return;
      }
      const value = outcome.value;
      if (
        typeof value === "object" &&
        value !== null &&
        "state" in value &&
        value.state === "UNRESOLVED"
      ) {
        attemptAbort.abort();
        onResult("timeout", reconciled);
        return;
      }
      onResult(value as TerminalReceipt | T, reconciled);
    },
  });
  return () => {
    waiting.stop();
    attemptAbort.abort();
  };
}

export function waitForStorageForm(
  principal: string,
  command: StorageFormSubmission,
  onSlow: () => void,
  onResult: (result: TerminalReceipt | "timeout", reconciled: boolean) => void,
  onSettled?: (
    result: TerminalReceipt | "timeout",
    reconciled: boolean,
  ) => void,
) {
  return waitForStorageSubmission<never>(
    principal,
    command.submissionId,
    (_signal, submit) => submit(() => submitStorageForm(principal, command)),
    onSlow,
    onResult,
    onSettled,
  );
}

interface StorageSaveFailureView extends StorageSaveNotice {
  readonly refreshAuthoritativeState: boolean;
}

/**
 * The operator-facing reason and next step for a rejected save.
 *
 * Only the allowlisted backend categories map to authored Chinese text; an
 * unknown or missing category gets a bounded fallback instead of echoing an
 * internal code or provider-authored prose.
 */
export function storageSaveFailure(
  code: string,
  details?: {
    readonly durableState?: string;
    readonly reason?: string;
    readonly failureCategory?: string;
    readonly affectedStorageId?: string;
    readonly affectedStorageName?: string;
    readonly nextAction?: string;
  },
  copying = false,
): StorageSaveFailureView {
  if (
    code === "configuration_unavailable" ||
    code === "runtime_not_configured"
  ) {
    if (
      details?.durableState === "no_active_configuration" ||
      details?.reason === "active_missing"
    ) {
      return {
        message:
          "保存失败:当前没有可用的存储配置,候选存储未保存;请先恢复或发布配置后重试。",
        refreshAuthoritativeState: true,
      };
    }
    return {
      message: "保存失败：生效配置不可用，本次未保存。请在系统设置中修复配置。",
      refreshAuthoritativeState: true,
    };
  }
  switch (code) {
    case "invalid_request":
      return {
        message:
          "保存失败:候选存储未保存。请修正名称、存储 ID、类型、根路径或连接参数后重试。",
        refreshAuthoritativeState: false,
      };
    case "storage_duplicate":
      return {
        message:
          "保存失败:该存储 ID 已存在于当前 Active 配置;旧 Active 仍在使用,请更换 ID 后重试。",
        refreshAuthoritativeState: false,
      };
    case "storage_copy_stale":
      return {
        message:
          "保存失败:复制源或当前 Active 已变化,本次未保存;输入已保留。请重新读取当前复制源,核对后明确保存。",
        refreshAuthoritativeState: true,
      };
    case "storage_disable_referenced":
      return {
        message:
          "未保存：仍有启用的库使用此存储，当前配置没有变化。请恢复启用，或先改绑／停用对应的库。",
        refreshAuthoritativeState: true,
      };
    case "storage_referenced":
      return {
        message:
          "移除未完成:仍有库引用此存储,包括已停用的库;当前配置和物理文件没有变化。请先解除全部库引用,再重新读取并确认。",
        refreshAuthoritativeState: true,
      };
    case "storage_remove_stale":
      return {
        message:
          "移除未完成:当前存储或 Active 已变化,本次未保存。请重新读取对应存储与引用后再确认。",
        refreshAuthoritativeState: true,
      };
    case "storage_not_found":
    case "not_found":
      return {
        message: copying
          ? "未保存：复制源已不在当前配置中。请关闭卡片后从清单重新选择。"
          : "未保存：要编辑的存储已不在当前配置中。请关闭卡片后从清单重新选择。",
        refreshAuthoritativeState: true,
      };
    case "storage_validation_failed":
      return {
        message:
          "保存失败:候选配置未通过完整校验,旧 Active 仍在使用;请检查该存储的启用、只读设置及引用它的资源库和媒体库，修正后重试。",
        refreshAuthoritativeState: false,
      };
    case "forbidden":
      return {
        message:
          "保存失败:当前账号没有管理与激活存储配置的权限,未执行任何更改;请使用有权限的账号。",
        refreshAuthoritativeState: false,
      };
    case "unauthorized":
      return {
        message: "保存失败:登录状态已失效,未执行任何更改;请重新连接后再试。",
        refreshAuthoritativeState: false,
      };
    case "submission_mismatch":
      return {
        message: "本次提交未生效。请关闭卡片后从原入口重新打开。",
        refreshAuthoritativeState: true,
      };
    case "configuration_conflict":
    case "configuration_version_conflict":
      return {
        message:
          details?.durableState === "active_winner_preserved"
            ? "保存失败:Active 已被其他变更替换,本次候选未保存;当前获胜的 Active 仍为权威。请刷新后核对再重试。"
            : "保存失败:Active 配置在打开表单后已变化,本次候选未保存;请刷新当前状态后重试。",
        refreshAuthoritativeState: true,
      };
    case "storage_persistence_failed":
      return {
        title: "保存失败",
        message:
          "新配置写入失败，本次未生效。请联系部署管理员检查配置数据库的写入权限和磁盘空间，修复后在此卡再次保存。",
        refreshAuthoritativeState: false,
      };
    case "storage_runtime_failed":
      return {
        message:
          "保存失败：新配置无法切换生效，原配置仍在使用。请重新读取当前配置后再决定是否保存。",
        refreshAuthoritativeState: true,
      };
    default:
      return {
        message:
          "保存失败:候选存储未保存,当前 Active 未被本次操作替换;请修正问题后重试或刷新状态。",
        refreshAuthoritativeState: false,
      };
  }
}

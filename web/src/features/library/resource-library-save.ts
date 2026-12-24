import type { SystemStorage } from "../../entities/library/system-status";
import type { ApiMutationFailureDetails } from "../../shared/api/api-mutation";
import type {
  ResourceLibraryScanRule,
  SaveResourceLibraryOptions,
} from "../../shared/api/library-configuration-api";
import {
  classifyLibrarySaveFailure,
  type LibrarySaveOutcome,
} from "./library-save-recovery";

export interface ResourceLibrarySaveFailureView {
  readonly message: string;
  readonly refreshAuthoritativeState: boolean;
  /** Proven refusal, unconfirmed outcome, or a lost competing-Active race. */
  readonly outcome: LibrarySaveOutcome;
}

export function resourceLibrarySaveFailure(
  code: string,
  details?: ApiMutationFailureDetails,
  status?: number,
): ResourceLibrarySaveFailureView {
  const outcome = classifyLibrarySaveFailure(code, status, details);
  if (outcome === "unknown") {
    return {
      message:
        "响应没有送达或无法解读，候选资源库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
      refreshAuthoritativeState: true,
      outcome,
    };
  }
  return { ...resourceLibraryRefusal(code, details), outcome };
}

function resourceLibraryRefusal(
  code: string,
  details?: ApiMutationFailureDetails,
): { message: string; refreshAuthoritativeState: boolean } {
  const durableState = details?.durableState;
  if (
    code === "configuration_unavailable" ||
    code === "runtime_not_configured"
  ) {
    if (
      durableState === "no_active_configuration" ||
      details?.reason === "active_missing"
    ) {
      return {
        message:
          "保存失败：当前没有可用的 Active 配置，候选资源库未保存；请先激活有效配置后重试。",
        refreshAuthoritativeState: true,
      };
    }
    return {
      message:
        "保存失败：当前 Active 配置不可用，候选资源库未保存；请先修复或替换有效配置后重试。",
      refreshAuthoritativeState: true,
    };
  }
  switch (code) {
    case "configuration_credential_missing":
      return {
        message: `未保存，原配置和输入已保留。${details?.nextAction ?? "请补齐部署凭据并重新加载服务环境后再次保存。"}`,
        refreshAuthoritativeState: false,
      };
    case "invalid_request":
      return {
        message:
          "保存失败：候选资源库未保存，请修正名称、ID、Storage 或根路径后重试。",
        refreshAuthoritativeState: false,
      };
    case "resource_library_duplicate":
      return {
        message:
          "保存失败：候选资源库未保存，资源库 ID 已存在；旧 Active 仍在使用，请更换 ID 后重试。",
        refreshAuthoritativeState: false,
      };
    case "forbidden":
      return {
        message:
          "保存失败：候选资源库未保存，当前账号没有保存并激活资源库所需权限，请切换有权限的账号。",
        refreshAuthoritativeState: false,
      };
    case "configuration_conflict":
    case "configuration_version_conflict":
      return {
        message:
          durableState === "active_winner_preserved"
            ? "保存失败：Active 已被其他变更替换，本次候选未保存；当前获胜的 Active 仍为权威。系统不会自动覆盖它；请核对当前配置后再决定是否保存。"
            : "保存失败：Active 配置已变化，本次候选未保存；请核对当前配置后再决定是否保存。",
        refreshAuthoritativeState: true,
      };
    case "resource_library_storage_unavailable":
    case "resource_library_storage_check_failed":
    case "resource_library_strategy_test_failed":
    case "resource_library_destination_check_failed":
    case "resource_library_evidence_failed":
      return {
        message:
          "保存失败：候选配置未发布，Storage 或只读检查未通过；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    case "resource_library_runtime_failed":
      return {
        message:
          "保存失败：候选配置无法绑定运行时，未发布；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    default:
      return {
        message:
          "保存失败：候选资源库未保存，当前 Active 未被本次操作替换；请修正问题后重试或刷新状态。",
        refreshAuthoritativeState: code === "transport_unavailable",
      };
  }
}

/** The exact card entry a pending Save belongs to. */
export function resourceLibrarySaveKey(
  editing: boolean,
  libraryId: string,
): string {
  return editing ? `edit:${libraryId}` : "add";
}

/** One Save whose publication still needs the operator's explicit read. */
export interface PendingResourceLibrarySave {
  readonly mode: "unknown" | "conflict";
  readonly message: string;
  readonly candidate: SaveResourceLibraryOptions;
  readonly editing: boolean;
  /** The binding the Edit form started from; `null` for an Add. */
  readonly baseline: {
    readonly storageId: string;
    readonly storagePath: string;
  } | null;
  /** The exact Storage options the submitted form was filled from. */
  readonly storages: readonly SystemStorage[];
}

/** Canonical rule text, so stored and submitted shapes compare by meaning. */
function resourceLibraryRulesKey(
  rules?: readonly (string | ResourceLibraryScanRule)[],
): string {
  if (rules === undefined) return "";
  return rules
    .map((rule) =>
      typeof rule === "string"
        ? `glob:${rule}`
        : `${rule.kind ?? "glob"}:${rule.pattern}`,
    )
    .join("\n");
}

/**
 * Whether the exact current Active already is the submitted candidate.
 *
 * Only fields the candidate actually published are compared: an untouched
 * hidden policy never turns a matching name-only edit into a mismatch, and a
 * differing visible field is never reported as the submitted value.
 */
export function resourceLibraryCandidateMatches(
  candidate: SaveResourceLibraryOptions,
  current: SaveResourceLibraryOptions,
): boolean {
  if (
    candidate.name !== current.name ||
    candidate.enabled !== current.enabled ||
    candidate.storageId !== current.storageId ||
    candidate.storagePath !== current.storagePath
  ) {
    return false;
  }
  if (
    candidate.includeRules !== undefined &&
    resourceLibraryRulesKey(candidate.includeRules) !==
      resourceLibraryRulesKey(current.includeRules)
  ) {
    return false;
  }
  if (
    candidate.excludeRules !== undefined &&
    resourceLibraryRulesKey(candidate.excludeRules) !==
      resourceLibraryRulesKey(current.excludeRules)
  ) {
    return false;
  }
  if (candidate.stability !== undefined) {
    const stability = current.stability ?? {};
    if (
      (candidate.stability.minimumAgeSeconds ?? 0) !==
        (stability.minimumAgeSeconds ?? 0) ||
      (candidate.stability.modifiedThresholdSeconds ?? 0) !==
        (stability.modifiedThresholdSeconds ?? 0) ||
      (candidate.stability.stableSizeDurationSeconds ?? 0) !==
        (stability.stableSizeDurationSeconds ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

/** The secret-free current values a verification read can actually prove. */
export function describeResourceLibrary(
  library: SaveResourceLibraryOptions,
  storages: readonly SystemStorage[],
): string {
  const storage = storages.find((item) => item.id === library.storageId);
  const storageLabel =
    storage === undefined || storage.name === library.storageId
      ? library.storageId
      : `${storage.name}（${library.storageId}）`;
  const root =
    library.storagePath === "" ? "/（Storage 根目录）" : library.storagePath;
  return `名称“${library.name}”，Storage ${storageLabel}，根路径“${root}”，状态${library.enabled ? "启用" : "停用"}`;
}

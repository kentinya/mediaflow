import type { SystemStorage } from "../../entities/library/system-status";
import type { ApiMutationFailureDetails } from "../../shared/api/api-mutation";
import type { SaveMediaLibraryOptions } from "../../shared/api/library-configuration-api";
import {
  classifyLibrarySaveFailure,
  type LibrarySaveOutcome,
} from "./library-save-recovery";

interface MediaLibrarySaveFailureView {
  readonly message: string;
  readonly refreshAuthoritativeState: boolean;
  /** Proven refusal, unconfirmed outcome, or a lost competing-Active race. */
  readonly outcome: LibrarySaveOutcome;
}

/**
 * Maps a MediaLibrary Save failure code to an action-oriented, secret-free
 * message and whether the authoritative Active state must be re-read.  It
 * mirrors the ResourceLibrary Save contract but names the MediaLibrary journey
 * and its own `media_library_*` code family.
 */
export function mediaLibrarySaveFailure(
  code: string,
  details?: ApiMutationFailureDetails,
  status?: number,
): MediaLibrarySaveFailureView {
  const outcome = classifyLibrarySaveFailure(code, status, details);
  if (outcome === "unknown") {
    return {
      message:
        "响应没有送达或无法解读，候选媒体库可能已经发布。系统不会自动重发；请核对当前 Active 中的实际配置后再决定下一步。",
      refreshAuthoritativeState: true,
      outcome,
    };
  }
  return { ...mediaLibraryRefusal(code, details), outcome };
}

function mediaLibraryRefusal(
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
          "保存失败：当前没有可用的 Active 配置，候选媒体库未保存；请先激活有效配置后重试。",
        refreshAuthoritativeState: true,
      };
    }
    return {
      message:
        "保存失败：当前 Active 配置不可用，候选媒体库未保存；请先修复或替换有效配置后重试。",
      refreshAuthoritativeState: true,
    };
  }
  switch (code) {
    case "configuration_object_referenced":
      return {
        message:
          "媒体库仍被已启用的识别配置引用。请在配置工具更新引用，或保留启用后保存。",
        refreshAuthoritativeState: false,
      };
    case "configuration_credential_missing":
      return {
        message: `未保存，原配置和输入已保留。${details?.nextAction ?? "请补齐部署凭据并重新加载服务环境后再次保存。"}`,
        refreshAuthoritativeState: false,
      };
    case "invalid_request":
      return {
        message:
          "保存失败：候选媒体库未保存，请修正名称、ID、Storage 或根路径后重试。",
        refreshAuthoritativeState: false,
      };
    case "media_library_duplicate":
      return {
        message:
          "保存失败：候选媒体库未保存，媒体库 ID 已存在；旧 Active 仍在使用，请更换 ID 后重试。",
        refreshAuthoritativeState: false,
      };
    case "forbidden":
      return {
        message:
          "保存失败：候选媒体库未保存，当前账号没有保存并激活媒体库所需权限，请切换有权限的账号。",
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
    case "media_library_storage_unavailable":
    case "media_library_storage_check_failed":
    case "media_library_strategy_test_failed":
    case "media_library_destination_check_failed":
    case "media_library_evidence_failed":
      return {
        message:
          "保存失败：候选配置未发布，Storage 或只读检查未通过；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    case "media_library_runtime_failed":
      return {
        message:
          "保存失败：候选配置无法绑定运行时，未发布；旧 Active 仍在使用，请修正后重试。",
        refreshAuthoritativeState: false,
      };
    default:
      return {
        message:
          "保存失败：候选媒体库未保存，当前 Active 未被本次操作替换；请修正问题后重试或刷新状态。",
        refreshAuthoritativeState: code === "transport_unavailable",
      };
  }
}

/** The exact card entry a pending Save belongs to. */
export function mediaLibrarySaveKey(
  editing: boolean,
  libraryId: string,
): string {
  return editing ? `edit:${libraryId}` : "add";
}

/** One Save whose publication still needs the operator's explicit read. */
export interface PendingMediaLibrarySave {
  readonly mode: "unknown" | "conflict";
  readonly message: string;
  readonly candidate: SaveMediaLibraryOptions;
  readonly editing: boolean;
  /** The binding the Edit form started from; `null` for an Add. */
  readonly baseline: {
    readonly storageId: string;
    readonly rootPath: string;
  } | null;
  /** The exact Storage options the submitted form was filled from. */
  readonly storages: readonly SystemStorage[];
}

/**
 * Whether the exact current Active already is the submitted candidate.  Only
 * the fields a MediaLibrary Save publishes are compared, so a matching
 * name-only edit is never reported as a mismatch.
 */
export function mediaLibraryCandidateMatches(
  candidate: SaveMediaLibraryOptions,
  current: SaveMediaLibraryOptions,
): boolean {
  return (
    candidate.name === current.name &&
    candidate.enabled === current.enabled &&
    candidate.storageId === current.storageId &&
    candidate.rootPath === current.rootPath
  );
}

/** The secret-free current values a verification read can actually prove. */
export function describeMediaLibrary(
  library: SaveMediaLibraryOptions,
  storages: readonly SystemStorage[],
): string {
  const storage = storages.find((item) => item.id === library.storageId);
  const storageLabel =
    storage === undefined || storage.name === library.storageId
      ? library.storageId
      : `${storage.name}（${library.storageId}）`;
  const root =
    library.rootPath === "" ? "/（Storage 根目录）" : library.rootPath;
  return `名称“${library.name}”，Storage ${storageLabel}，根路径“${root}”，状态${library.enabled ? "启用" : "停用"}`;
}

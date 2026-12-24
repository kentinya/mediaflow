import {
  ConfigurationApiError,
  ConfigurationConflictError,
  ConfigurationUnknownOutcomeError,
} from "../../shared/api/configuration-api";
import type { SettingGroup } from "./configuration-settings";
import { asRecord, numberValue, text } from "./configuration-revision-view";

export type MutationAction = "save-settings" | "export" | "import";

export interface ConfigurationMutationFailureView {
  readonly title: string;
  readonly message: string;
  /** The operator must re-verify durable state before another write. */
  readonly verifyRequired: boolean;
  /** The current Active sequence advertised by the conflict. */
  readonly currentVersion: number | null;
}

const ACTION_FAILURE_TITLES: Readonly<Record<MutationAction, string>> = {
  "save-settings": "设置未保存",
  export: "配置包未能导出",
  import: "配置未发布",
};

/**
 * Bounded, action-aware presentation of one failed configuration write.
 *
 * A known 4xx rejection is reported as a refusal with its durable state and
 * backend next action; a lost answer (transport abort, unexplained 5xx) is
 * reported as an unknown publication outcome that must be verified and is
 * never replayed automatically. A stale apply recovers from the conflict's
 * own current Active sequence instead of the first-setup message.
 */
export function configurationMutationFailure(
  error: unknown,
  action: MutationAction,
): ConfigurationMutationFailureView {
  const title = ACTION_FAILURE_TITLES[action];
  if (error instanceof ConfigurationUnknownOutcomeError) {
    return {
      title: "操作结果未知",
      message:
        "请求未收到服务器确认，本次操作可能已生效也可能未生效。系统不会自动重试；请先核实当前配置状态，再决定是否重试。",
      verifyRequired: true,
      currentVersion: null,
    };
  }
  if (error instanceof ConfigurationApiError) {
    const details = error.details ?? {};
    if (action === "export") {
      return {
        title,
        message: "导出配置包失败；配置未被改变，请刷新后重试。",
        verifyRequired: false,
        currentVersion: null,
      };
    }
    if (error instanceof ConfigurationConflictError) {
      const conflictVersion = numberValue(details.currentVersion);
      if (
        action === "save-settings" &&
        details.durableState === "active_preserved" &&
        conflictVersion !== null &&
        conflictVersion > 0
      ) {
        return {
          title,
          message: `另一会话已发布新的生效配置（序号 ${conflictVersion}）；本次没有发布，当前生效配置保持为该发布。您的输入已保留，表单会同步最新生效值，请核对后再次应用。`,
          verifyRequired: false,
          currentVersion: conflictVersion,
        };
      }
      if (action === "import") {
        return {
          title,
          message: "本次未发布，输入已保留。请核对当前生效配置后再应用。",
          verifyRequired: false,
          currentVersion: conflictVersion,
        };
      }
      const durable =
        details.durableState === "active_preserved" ||
        details.durableState === "active_winner_preserved"
          ? "并发发布出的生效配置已保留为权威。"
          : "配置冲突未执行本次更改。";
      return {
        title,
        message: `${durable}请刷新并重新载入当前生效配置后重试。`,
        verifyRequired: false,
        currentVersion: null,
      };
    }
    if (error.category === "unauthorized") {
      return {
        title,
        message: "登录状态已失效；请重新连接后再操作。",
        verifyRequired: false,
        currentVersion: null,
      };
    }
    if (error.category === "forbidden") {
      return {
        title,
        message: "当前账号没有执行该操作的权限。",
        verifyRequired: false,
        currentVersion: null,
      };
    }
    const errors = Array.isArray(details.errors) ? details.errors : [];
    if (errors.length > 0) {
      return {
        title,
        message: `设置未保存：后端有 ${errors.length} 项校验未通过，本次没有发布，当前生效配置保持不变。请修正标记的输入后重试。`,
        verifyRequired: false,
        currentVersion: null,
      };
    }
    if (error.category === "unavailable") {
      return {
        title,
        message:
          "配置服务暂不可用；本次结果未被确认，请先刷新核实当前配置状态。",
        verifyRequired: false,
        currentVersion: null,
      };
    }
    if (error.category === "malformed") {
      return {
        title,
        message:
          "后端返回的结果无法识别；请刷新核实当前配置状态，不要重复提交。",
        verifyRequired: false,
        currentVersion: null,
      };
    }
    return {
      title,
      message: "后端拒绝了本次操作；请核对当前配置后重试。",
      verifyRequired: false,
      currentVersion: null,
    };
  }
  return {
    title: "操作结果未知",
    message:
      "本次操作未收到可确认的结果。系统不会自动重试；请先核实当前配置状态，再决定是否重试。",
    verifyRequired: true,
    currentVersion: null,
  };
}

/**
 * Project the backend's bounded validation errors onto the fields this apply
 * submitted. The reason stays project-authored; no raw exception or backend
 * prose is echoed into the form.
 */
export function backendFieldValidationMessages(
  error: ConfigurationApiError,
  group: SettingGroup,
): Record<string, string> {
  const entries = Array.isArray(error.details?.errors)
    ? error.details.errors
    : [];
  const messages: Record<string, string> = {};
  for (const entry of entries) {
    const record = asRecord(entry);
    if (record === null) continue;
    const path = text(record.field, "");
    const field = group.fields.find((candidate) => candidate.path === path);
    if (field === undefined) continue;
    const code = text(record.code, "");
    if (
      code === "invalid_range" &&
      field.minimum !== null &&
      field.maximum !== null
    ) {
      messages[path] = `允许范围 ${field.minimum}–${field.maximum}。`;
    } else if (code === "invalid_timezone") {
      messages[path] = "请填写可识别的 IANA 时区，例如 Asia/Shanghai。";
    } else if (code === "invalid_locale") {
      messages[path] = "请填写标准语言标记，例如 zh-CN 或 en-US。";
    } else if (code === "unsafe_path") {
      messages[path] = "请填写不越出部署范围的安全相对路径。";
    } else if (code === "field_retired") {
      messages[path] = "该设置已退役，不能再通过设置页修改。";
    } else {
      messages[path] = "该值未通过后端检查，请核对后重试。";
    }
  }
  return messages;
}

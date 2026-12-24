import {
  RuleFormSection,
  listOf,
  policyFormFields,
  type PolicyFormProps,
} from "./rules-policy-form-fields";

/**
 * Operator-facing labels for the duplicate/cleanup mode enums. The submitted
 * value stays the untouched backend enum; the real value remains visible in
 * parentheses, so a translation never rewrites it.
 */
const HASH_MODE_LABELS: Readonly<Record<string, string>> = {
  none: "不重复比对 (none)",
  fast: "快速采样比对 (fast)",
  size_only: "按文件大小比对 (size_only)",
  sample_hash: "采样哈希比对 (sample_hash)",
  full: "完整哈希比对 (full)",
  full_hash: "完整哈希比对 (full_hash)",
};

const CLEANUP_MODE_LABELS: Readonly<Record<string, string>> = {
  none: "不清理 (none)",
  empty: "仅删除空目录 (empty)",
  empty_directories: "仅删除空目录 (empty_directories)",
  ignorable: "按忽略模式清理 (ignorable)",
  full_if_empty: "源目录为空时清理 (full_if_empty)",
  full: "完整清理 (full)",
};

export function OrganizePolicyFields(props: PolicyFormProps) {
  const { authority } = props;
  const { text, select, requiredHint } = policyFormFields(props);
  return (
    <>
      <RuleFormSection key="basic" title="基本信息" step={1}>
        {text("id", requiredHint("id"), true)}
      </RuleFormSection>
      <RuleFormSection key="operation" title="操作与冲突" step={2}>
        {select(
          "operation",
          authority.enums.organizeOperations,
          {
            move: "移动 (MOVE)",
            copy: "复制 (COPY)",
            hard_link: "硬链接 (HARD_LINK)",
            soft_link: "软链接 (SOFT_LINK)",
          },
          "整理操作按你选择的执行;硬链接或软链接不会静默降级为复制或移动,降级需要单独的显式配置。",
        )}
        {select(
          "conflictStrategy",
          authority.enums.conflictStrategies,
          {
            manual: "人工处理",
            skip: "跳过",
            rename: "重命名",
            overwrite: "覆盖 (高风险)",
          },
          undefined,
          true,
        )}
      </RuleFormSection>
      <OrganizeNested {...props} />
    </>
  );
}

function OrganizeNested({
  authority,
  values,
  issues,
  disabled,
  onChange,
}: PolicyFormProps) {
  const section = <T extends string>(field: T): Record<string, unknown> => {
    const raw = values[field];
    return raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  };
  const patch = (field: string, key: string, value: unknown) =>
    onChange(field, { ...section(field), [key]: value });

  const duplicate = section("duplicateDetection");
  const cleanup = section("sourceDirectoryCleanup");

  const flag = (group: string, key: string, label: string, hint?: string) => (
    <label key={`${group}.${key}`} className="mf-rules-flag">
      <input
        type="checkbox"
        checked={section(group)[key] === true}
        disabled={disabled}
        aria-invalid={issues.has(`${group}.${key}`) ? true : undefined}
        onChange={(event) => patch(group, key, event.target.checked)}
      />
      <span>{label}</span>
      {hint ? <small>{hint}</small> : null}
    </label>
  );

  const cleanupEnabled =
    typeof cleanup.mode === "string" && cleanup.mode !== "none";
  return (
    <>
      <RuleFormSection key="attachments" title="附件处理" step={3}>
        {flag("attachments", "enabled", "同时整理匹配附件")}
        {flag("attachments", "subtitles", "保留字幕")}
        {flag("attachments", "nfo", "保留 NFO")}
        {flag("attachments", "artwork", "保留海报和背景图")}
        {flag("attachments", "trailers", "保留预告片")}
        {flag("attachments", "otherSameStem", "保留同名其他文件")}
      </RuleFormSection>
      <RuleFormSection key="cleanup" title="重复检测与清理" step={4}>
        <label>
          重复检测
          <select
            value={typeof duplicate.mode === "string" ? duplicate.mode : "none"}
            disabled={disabled}
            onChange={(event) =>
              patch("duplicateDetection", "mode", event.target.value)
            }
          >
            {authority.enums.hashModes.map((mode) => (
              <option key={mode} value={mode}>
                {HASH_MODE_LABELS[mode] ?? mode}
              </option>
            ))}
          </select>
        </label>
        <label className="mf-rules-flag">
          <input
            type="checkbox"
            checked={cleanupEnabled}
            disabled={disabled}
            aria-invalid={
              issues.has("sourceDirectoryCleanup.mode") ? true : undefined
            }
            onChange={(event) =>
              patch(
                "sourceDirectoryCleanup",
                "mode",
                event.target.checked
                  ? (authority.enums.cleanupModes.find(
                      (mode) => mode !== "none",
                    ) ?? "none")
                  : "none",
              )
            }
          />
          <span>整理后清理空源目录</span>
          <small>
            清理会删除源侧目录,属破坏性授权;只有你显式勾选并配置非 none
            模式时才会生效,系统不会静默删除。
          </small>
        </label>
        <details className="mf-rules-field-full mf-rules-organize-advanced">
          <summary>高级重复检测与清理选项</summary>
          <div className="mf-rules-section-body">
            <div className="mf-rules-pair">
              <label>
                快速采样字节数
                <input
                  type="number"
                  min="1"
                  value={
                    typeof duplicate.fastSampleBytes === "number"
                      ? duplicate.fastSampleBytes
                      : ""
                  }
                  disabled={disabled}
                  onChange={(event) =>
                    patch(
                      "duplicateDetection",
                      "fastSampleBytes",
                      Number(event.target.value),
                    )
                  }
                />
              </label>
              <label>
                完整哈希最大文件字节数
                <input
                  type="number"
                  min="1"
                  value={
                    typeof duplicate.fullMaxFileSize === "number"
                      ? duplicate.fullMaxFileSize
                      : ""
                  }
                  disabled={disabled}
                  onChange={(event) =>
                    patch(
                      "duplicateDetection",
                      "fullMaxFileSize",
                      Number(event.target.value),
                    )
                  }
                />
              </label>
            </div>
            <label>
              哈希块字节数
              <input
                type="number"
                min="1"
                value={
                  typeof duplicate.chunkSize === "number"
                    ? duplicate.chunkSize
                    : ""
                }
                disabled={disabled}
                onChange={(event) =>
                  patch(
                    "duplicateDetection",
                    "chunkSize",
                    Number(event.target.value),
                  )
                }
              />
            </label>
            {flag("rollback", "enabled", "失败时回滚本次整理动作")}
            <label>
              清理模式
              <select
                value={typeof cleanup.mode === "string" ? cleanup.mode : "none"}
                disabled={disabled}
                onChange={(event) =>
                  patch("sourceDirectoryCleanup", "mode", event.target.value)
                }
              >
                {authority.enums.cleanupModes.map((mode) => (
                  <option key={mode} value={mode}>
                    {CLEANUP_MODE_LABELS[mode] ?? mode}
                  </option>
                ))}
              </select>
            </label>
            {flag(
              "rollback",
              "cleanupCreatedDirectories",
              "清理本次创建的目录",
            )}
            <div className="mf-rules-pair">
              <label>
                最多清理父目录层数
                <input
                  type="number"
                  min="0"
                  value={
                    typeof cleanup.maxParentDirectories === "number"
                      ? cleanup.maxParentDirectories
                      : ""
                  }
                  disabled={disabled}
                  onChange={(event) =>
                    patch(
                      "sourceDirectoryCleanup",
                      "maxParentDirectories",
                      Number(event.target.value),
                    )
                  }
                />
              </label>
              <label>
                最多清理条目数
                <input
                  type="number"
                  min="1"
                  value={
                    typeof cleanup.maxEntries === "number"
                      ? cleanup.maxEntries
                      : ""
                  }
                  disabled={disabled}
                  onChange={(event) =>
                    patch(
                      "sourceDirectoryCleanup",
                      "maxEntries",
                      Number(event.target.value),
                    )
                  }
                />
              </label>
            </div>
            <label>
              忽略模式
              <input
                type="text"
                value={listOf(cleanup.ignorePatterns).join(", ")}
                disabled={disabled}
                onChange={(event) =>
                  patch(
                    "sourceDirectoryCleanup",
                    "ignorePatterns",
                    event.target.value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean),
                  )
                }
              />
            </label>
          </div>
        </details>
      </RuleFormSection>
    </>
  );
}

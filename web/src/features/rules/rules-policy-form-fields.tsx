import type { ReactNode } from "react";
import type {
  RuleFormAuthority,
  RuleFormFamily,
  RuleFormValue,
} from "../../entities/rules/rules-form";
import { SectionTitle } from "./RecognitionConfigurationRead";

export type FormValues = Record<string, RuleFormValue>;

interface FieldProps {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly required?: boolean;
  readonly disabled: boolean;
  readonly full?: boolean;
  readonly children: ReactNode;
}

export function RuleField({
  id,
  label,
  hint,
  error,
  required,
  disabled,
  full = false,
  children,
}: FieldProps) {
  return (
    <div
      className={`mf-rules-field${full ? " mf-rules-field-full" : ""}${
        error ? " has-error" : ""
      }`}
      data-disabled={disabled || undefined}
    >
      {/* The required marker is drawn by CSS (`::after`) rather than a text
          node, so the control's accessible name stays exactly the label and
          the requirement itself is exposed through `aria-required`. The
          `mf-rules-field-label` class keeps this label's own inline marker from
          being re-laid-out by the section-wide label selector. */}
      <label
        className="mf-rules-field-label"
        htmlFor={id}
        data-required={required || undefined}
      >
        {label}
        {error ? <span className="mf-rules-field-error"> {error}</span> : null}
      </label>
      {children}
      {hint ? <small className="mf-rules-field-hint">{hint}</small> : null}
    </div>
  );
}

export function RuleFormSection({
  title,
  step,
  action,
  children,
}: {
  readonly title: string;
  readonly step: number;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="mf-unified-section" aria-label={title}>
      <div className="mf-unified-section-head">
        <SectionTitle step={String(step).padStart(2, "0")} title={title} />
        {action}
      </div>
      <div className="mf-rules-section-body">{children}</div>
    </section>
  );
}

export function textOf(value: RuleFormValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: RuleFormValue | undefined): string {
  return typeof value === "number" ? String(value) : "";
}

export function listOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

export const FIELD_LABELS: Readonly<Record<string, string>> = {
  outputRecognitionType: "识别类型",
  recognitionType: "识别类型",
  metadataPolicy: "元数据策略",
  namingPolicy: "命名规则",
  classificationPolicy: "分类规则",
  organizePolicy: "整理策略",
  condition: "匹配条件",
  score: "得分",
  stopOnMatch: "匹配后停止评估后续规则",
  id: "ID",
  name: "名称",
  description: "说明",
  enabled: "启用",
  providerId: "元数据服务",
  mediaType: "媒体类型",
  mediaQueryType: "查询类型",
  language: "语言",
  region: "地区",
  automaticThreshold: "自动接受分数",
  confirmationThreshold: "人工确认分数",
  minimumScoreGap: "最小候选分差",
  timeout: "超时（秒）",
  retryCount: "重试次数",
  maxCandidates: "最多候选数",
  maxSearchPages: "最多搜索页数",
  maxProviderRequests: "最多服务请求数",
  maxCandidateEnrichments: "最多候选补全数",
  mediaTypeMode: "应用方式",
  directoryTemplate: "电影目录模板",
  filenameTemplate: "电影文件名模板",
  seriesDirectoryTemplate: "剧集目录模板",
  seasonDirectoryTemplate: "季度目录模板",
  episodeFilenameTemplate: "单集文件名模板",
  multiEpisodeFileTemplate: "多集文件名模板",
  missingVariableStrategy: "缺失字段",
  maxComponentLength: "目录或文件名长度上限",
  priority: "优先级",
  operation: "整理操作",
  conflictStrategy: "冲突处理",
  confidence: "置信度",
  fastSampleBytes: "快速哈希采样字节数",
  fullMaxFileSize: "完整哈希最大文件字节数",
  chunkSize: "哈希块字节数",
  cleanupCreatedDirectories: "清理本次创建的目录",
  maxParentDirectories: "最多清理父目录层数",
  ignorePatterns: "忽略模式",
  maxEntries: "最多清理条目数",
};

export interface PolicyFormProps {
  readonly family: RuleFormFamily;
  readonly authority: RuleFormAuthority;
  readonly values: FormValues;
  readonly issues: ReadonlyMap<string, string>;
  readonly editing: boolean;
  readonly disabled: boolean;
  readonly onChange: (field: string, value: RuleFormValue) => void;
}

export function policyFormFields({
  family,
  authority,
  values,
  issues,
  editing,
  disabled,
  onChange,
}: PolicyFormProps) {
  const limits = authority.limits;
  const issue = (field: string) => issues.get(field);
  const id = (field: string) => `mf-rules-form-${family}-${field}`;

  const text = (
    field: string,
    hint?: string,
    required = false,
    multiline = false,
  ) => (
    <RuleField
      key={field}
      id={id(field)}
      label={FIELD_LABELS[field] ?? field}
      hint={hint}
      error={issue(field)}
      required={required}
      disabled={disabled}
      full={multiline}
    >
      {multiline ? (
        <textarea
          id={id(field)}
          rows={2}
          value={textOf(values[field])}
          maxLength={limits.description}
          disabled={disabled}
          aria-invalid={issue(field) ? true : undefined}
          aria-required={required || undefined}
          onChange={(event) => onChange(field, event.target.value)}
        />
      ) : (
        <input
          id={id(field)}
          type="text"
          value={textOf(values[field])}
          maxLength={
            field === "description"
              ? limits.description
              : field === "name"
                ? limits.name
                : field === "id"
                  ? limits.objectId
                  : undefined
          }
          disabled={disabled || (field === "id" && editing)}
          readOnly={field === "id" && editing}
          aria-readonly={field === "id" && editing ? true : undefined}
          aria-invalid={issue(field) ? true : undefined}
          aria-required={required || undefined}
          onChange={(event) => onChange(field, event.target.value)}
        />
      )}
    </RuleField>
  );

  const number = (
    field: string,
    min: number,
    max: number,
    hint?: string,
    required = false,
  ) => (
    <RuleField
      key={field}
      id={id(field)}
      label={FIELD_LABELS[field] ?? field}
      hint={hint}
      error={issue(field) ?? issue(`${field}[]`)}
      required={required}
      disabled={disabled}
    >
      <input
        id={id(field)}
        type="number"
        min={min}
        max={max}
        step="any"
        value={numberOf(values[field])}
        disabled={disabled}
        aria-invalid={issue(field) ? true : undefined}
        aria-required={required || undefined}
        onChange={(event) =>
          onChange(
            field,
            event.target.value === "" ? null : Number(event.target.value),
          )
        }
      />
    </RuleField>
  );

  const select = (
    field: string,
    options: readonly string[],
    labels?: Readonly<Record<string, string>>,
    hint?: string,
    required = false,
  ) => (
    <RuleField
      key={field}
      id={id(field)}
      label={FIELD_LABELS[field] ?? field}
      hint={hint}
      error={issue(field)}
      required={required}
      disabled={disabled}
    >
      <select
        id={id(field)}
        value={
          options.includes(textOf(values[field]))
            ? textOf(values[field])
            : options[0]
        }
        disabled={disabled}
        aria-invalid={issue(field) ? true : undefined}
        aria-required={required || undefined}
        onChange={(event) => onChange(field, event.target.value)}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {labels?.[option] ?? option}
          </option>
        ))}
      </select>
    </RuleField>
  );

  /**
   * The accessible labelled enable switch.
   *
   * It is rendered only for families whose backend family authority reports
   * `supportsEnabled`; OrganizePolicy has no enable state, so no switch is
   * invented for it. The native checkbox keeps keyboard Space behavior
   * while the reference track and the visible state text communicate the
   * draft value; Save remains the only command that publishes it.
   */
  const enableSwitch = () => {
    if (!authority.families[family].supportsEnabled) return null;
    const enabled = values.enabled !== false;
    return (
      <div
        key="enabled"
        className={`mf-rules-field mf-rules-flag-field mf-unified-policy-status${
          issue("enabled") ? " has-error" : ""
        }`}
        data-disabled={disabled || undefined}
      >
        <label className="mf-rules-switch mf-unified-enable">
          <input
            id={id("enabled")}
            type="checkbox"
            aria-label={FIELD_LABELS.enabled}
            aria-describedby={id("enabled-hint")}
            checked={enabled}
            disabled={disabled}
            aria-invalid={issue("enabled") ? true : undefined}
            onChange={(event) => onChange("enabled", event.target.checked)}
          />
          <span className="mf-rules-switch-text" aria-live="polite">
            {enabled ? "启用" : "停用"}
          </span>
        </label>
        {issue("enabled") ? (
          <span className="mf-rules-field-error">{issue("enabled")}</span>
        ) : null}
      </div>
    );
  };

  const enabledHint = authority.families[family].supportsEnabled ? (
    <small
      id={id("enabled-hint")}
      className="mf-rules-field-hint mf-rules-field-full"
    >
      停用后，启用的识别配置不能使用此策略。
    </small>
  ) : null;

  const requiredHint = (field: string) => {
    const limit =
      field === "name"
        ? limits.name
        : field === "description"
          ? limits.description
          : field === "id"
            ? limits.objectId
            : null;
    if (limit === null) return undefined;
    if (textOf(values[field]).length >= limit)
      return `已达 ${limit} 个字符上限`;
    return issue(field) ? `最多 ${limit} 个字符` : undefined;
  };

  return {
    limits,
    issue,
    id,
    text,
    number,
    select,
    enableSwitch,
    enabledHint,
    requiredHint,
  };
}

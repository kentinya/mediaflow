/**
 * The typed rules-object form.
 *
 * One form body serves the Add/Copy drawer and the dedicated full-page Edit
 * state, so the same field semantics, the same local validation and the same
 * correctable input survive whichever surface the operator used. Every control
 * is derived from the backend `/form-authority` model: field allowlists, enums,
 * defaults, configured MediaLibrary references, supported naming variables and
 * provider secret readiness. Nothing is invented client-side, and no credential
 * value is ever rendered — only a name and its SET/UNSET state.
 *
 * The form applies one consistent purpose-built language to all seven families:
 * a label above each control, backend-derived required markers and constraint
 * hints, a multiline description, per-field errors, paired controls where the
 * reference pairs them, and an accessible labelled enable switch only for the
 * families whose domain actually owns an enable state (OrganizePolicy does not,
 * so none is invented for it). All real domain fields remain available through
 * purposeful sections; nothing is dropped to match an image.
 */

import { createPortal } from "react-dom";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  type MediaLibraryReference,
  type RuleFormAuthority,
  type RuleFormFamily,
  type RuleFormValue,
} from "../../entities/rules/rules-form";
import { RULE_FAMILY_LABELS } from "../../entities/rules/rules-workspace";
import type { MediaLibraryFilesModel } from "../../entities/library/media-library-files";
import {
  fetchMediaLibraryFiles,
  type MediaLibraryFilesFailure,
} from "../../shared/api/api-client";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  MODAL_CARD_EXIT_MS,
  prefersReducedMotion,
} from "../../shared/ui/modal-card";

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

function Field({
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

/** One purposeful group of related controls, titled like the reference form. */
function Section({
  title,
  description,
  showTitle = true,
  children,
}: {
  readonly title: string;
  readonly description?: string;
  /**
   * The settings cards keep one field rhythm without repeating a visible
   * section heading. Only the design's visible small title and the gap it
   * occupied are removed; field labels and fieldset grouping remain.
   */
  readonly showTitle?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <fieldset className="mf-rules-section">
      {showTitle ? <legend>{title}</legend> : null}
      {description ? (
        <p className="mf-rules-section-note">{description}</p>
      ) : null}
      <div className="mf-rules-section-body">{children}</div>
    </fieldset>
  );
}

const EPISODE_TEMPLATE_VARIABLES = new Set([
  "season",
  "episode",
  "episodes",
  "episode_range",
  "episode_title",
]);
const TECHNICAL_TEMPLATE_VARIABLES = new Set([
  "provider",
  "provider_id",
  "resolution",
  "source",
  "video_codec",
  "audio",
  "audio_codec",
  "audio_channels",
  "hdr",
  "version",
  "release_group",
  "ext",
]);
const IDENTITY_TEMPLATE_VARIABLES = new Set([
  "title",
  "year",
  "original_title",
]);

function templateVariableTone(name: string): string {
  if (EPISODE_TEMPLATE_VARIABLES.has(name)) return "number";
  if (TECHNICAL_TEMPLATE_VARIABLES.has(name)) return "tech";
  if (IDENTITY_TEMPLATE_VARIABLES.has(name)) return "identity";
  return "other";
}

/**
 * One naming-template editor with in-place variable highlighting.
 *
 * The real editable control stays a textarea: selection, cursor movement,
 * copy/paste, IME composition, multiline input and long-template scrolling are
 * the platform's own behavior. A synchronized read-only mirror renders the
 * supported placeholders as coloured tokens underneath the transparent text.
 * During IME composition the mirror is hidden and the textarea shows its normal
 * text, so composition never renders against a hidden control.
 */
function NamingTemplateEditor({
  id,
  label,
  hint,
  error,
  required,
  disabled,
  value,
  variables,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint?: string;
  readonly error?: string;
  readonly required: boolean;
  readonly disabled: boolean;
  readonly value: string;
  readonly variables: readonly string[];
  readonly onChange: (next: string) => void;
}) {
  const [composing, setComposing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const supported = new Set(variables);
  const tokens: ReactNode[] = [];
  const pattern = /\{([A-Za-z_][A-Za-z0-9_]*)(?::([^{}]*))?\}/g;
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) tokens.push(value.slice(cursor, index));
    if (supported.has(match[1])) {
      tokens.push(
        <mark
          key={`${index}-${match[0]}`}
          className="mf-template-token"
          data-tone={templateVariableTone(match[1])}
          title={`可用变量 {${match[1]}}`}
        >
          {match[0]}
        </mark>,
      );
    } else {
      tokens.push(match[0]);
    }
    cursor = index + match[0].length;
  }
  if (cursor < value.length) tokens.push(value.slice(cursor));
  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      error={error}
      required={required}
      disabled={disabled}
    >
      <div
        className="mf-template-editor"
        data-composing={composing ? "true" : undefined}
      >
        <div
          className="mf-template-mirror"
          aria-hidden="true"
          ref={mirrorRef}
          data-hidden={composing ? "true" : undefined}
        >
          {tokens.length > 0 ? tokens : <span>&nbsp;</span>}
        </div>
        <textarea
          id={id}
          ref={textareaRef}
          rows={3}
          value={value}
          className="mf-template-input"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-required={required || undefined}
          onScroll={(event) => {
            const mirror = mirrorRef.current;
            if (mirror === null) return;
            mirror.scrollTop = event.currentTarget.scrollTop;
            mirror.scrollLeft = event.currentTarget.scrollLeft;
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>
    </Field>
  );
}

function textOf(value: RuleFormValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function numberOf(value: RuleFormValue | undefined): string {
  return typeof value === "number" ? String(value) : "";
}

type ConditionNode = Record<string, unknown>;
const NUMERIC_CONDITION_FIELDS = new Set(["year", "season", "episode"]);
const COLLECTION_CONDITION_FIELDS = new Set([
  "directory",
  "hdr_tag",
  "version_tag",
  "language_tag",
]);
const COLLECTION_OPERATORS = new Set([
  "in",
  "not_in",
  "between",
  "contains_any",
  "contains_all",
]);
const NUMERIC_OPERATORS = new Set([
  "equals",
  "not_equals",
  "greater_than",
  "greater_than_or_equal",
  "less_than",
  "less_than_or_equal",
  "between",
  "in",
]);
const STRING_OPERATORS = new Set([
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "in",
  "not_in",
  "regex",
]);
const COLLECTION_FIELD_OPERATORS = new Set([
  "contains",
  "not_contains",
  "contains_any",
  "contains_all",
]);

/** Operator-facing labels for the backend condition field enum. */
const CONDITION_FIELD_LABELS: Readonly<Record<string, string>> = {
  filename: "文件名",
  path: "路径",
  directory: "所在目录",
  extension: "文件扩展名",
  title_candidate: "标题候选",
  year: "年份",
  season: "季",
  episode: "集",
  resolution_tag: "分辨率标签",
  source_tag: "来源标签",
  video_codec_tag: "视频编码标签",
  audio_codec_tag: "音频编码标签",
  audio_channels_tag: "声道标签",
  hdr_tag: "HDR 标签",
  version_tag: "版本标签",
  release_group: "发布组",
  language_tag: "语言标签",
  resource_library_id: "资源库 ID",
};

const OPERATOR_LABELS: Readonly<Record<string, string>> = {
  equals: "等于",
  not_equals: "不等于",
  contains: "包含",
  not_contains: "不包含",
  starts_with: "以…开头",
  ends_with: "以…结尾",
  in: "属于",
  not_in: "不属于",
  regex: "匹配正则",
  greater_than: "大于",
  greater_than_or_equal: "大于等于",
  less_than: "小于",
  less_than_or_equal: "小于等于",
  between: "介于",
  contains_any: "包含任一",
  contains_all: "包含全部",
};

const LOGICAL_OPERATOR_LABELS: Readonly<Record<string, string>> = {
  and: "全部条件 (AND)",
  or: "任一条件 (OR)",
  not: "全部不满足 (NOT)",
  always: "始终匹配 (ALWAYS)",
};

/**
 * The typed nested condition editor.
 *
 * AND/OR/NOT, nested groups, per-condition case sensitivity and the atomic
 * field/operator/value controls stay exactly as the production condition engine
 * consumes them; only the surrounding presentation is unified.
 */
function ConditionBuilder({
  authority,
  value,
  disabled,
  depth = 0,
  onChange,
}: {
  readonly authority: RuleFormAuthority;
  readonly value: RuleFormValue | undefined;
  readonly disabled: boolean;
  readonly depth?: number;
  readonly onChange: (value: RuleFormValue) => void;
}) {
  const node: ConditionNode =
    value && typeof value === "object" && !Array.isArray(value)
      ? { ...(value as ConditionNode) }
      : { operator: "always", children: [] };
  const logical = Object.prototype.hasOwnProperty.call(node, "children");
  const children = Array.isArray(node.children) ? node.children : [];
  const field = String(node.field ?? authority.enums.conditionFields[0]);
  const allowedOperators = NUMERIC_CONDITION_FIELDS.has(field)
    ? authority.enums.conditionOperators.filter((item) =>
        NUMERIC_OPERATORS.has(item),
      )
    : COLLECTION_CONDITION_FIELDS.has(field)
      ? authority.enums.conditionOperators.filter((item) =>
          COLLECTION_FIELD_OPERATORS.has(item),
        )
      : authority.enums.conditionOperators.filter((item) =>
          STRING_OPERATORS.has(item),
        );
  const operator = String(node.operator ?? allowedOperators[0]);
  const collectionValue = COLLECTION_OPERATORS.has(operator);
  const numericValue = NUMERIC_CONDITION_FIELDS.has(field);
  const set = (key: string, next: unknown) =>
    onChange({ ...node, [key]: next } as RuleFormValue);
  const valueInput = collectionValue ? (
    <input
      disabled={disabled}
      type="text"
      aria-label="条件值（多个用逗号分隔）"
      value={Array.isArray(node.value) ? node.value.join(", ") : ""}
      onChange={(event) => {
        const parts = event.target.value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        set("value", numericValue ? parts.map(Number) : parts);
      }}
    />
  ) : (
    <input
      disabled={disabled}
      type={numericValue ? "number" : "text"}
      aria-label="条件值"
      value={
        typeof node.value === "string" || typeof node.value === "number"
          ? String(node.value)
          : ""
      }
      onChange={(event) =>
        set(
          "value",
          numericValue ? Number(event.target.value) : event.target.value,
        )
      }
    />
  );
  return (
    <div className="mf-rules-condition-builder" data-depth={depth}>
      <div className="mf-rules-condition-row">
        <label>
          条件类型
          <select
            disabled={disabled}
            value={logical ? "logical" : "atomic"}
            onChange={(event) => {
              if (event.target.value === "logical")
                onChange({ operator: "and", children: [] });
              else
                onChange({
                  field: authority.enums.conditionFields[0],
                  operator: authority.enums.conditionOperators[0],
                  value: "",
                });
            }}
          >
            <option value="logical">条件组</option>
            <option value="atomic">单个条件</option>
          </select>
        </label>
        {logical ? (
          <label>
            组合方式
            <select
              disabled={disabled}
              value={String(node.operator ?? "and")}
              onChange={(event) => {
                const operator = event.target.value;
                onChange({
                  ...node,
                  operator,
                  ...(operator === "always" ? { children: [] } : {}),
                } as RuleFormValue);
              }}
            >
              {authority.enums.logicalOperators.map((item) => (
                <option key={item} value={item}>
                  {LOGICAL_OPERATOR_LABELS[item] ?? item}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            <label>
              字段
              <select
                disabled={disabled}
                value={field}
                onChange={(event) => {
                  const nextField = event.target.value;
                  const nextNumeric = NUMERIC_CONDITION_FIELDS.has(nextField);
                  const nextOps = nextNumeric
                    ? authority.enums.conditionOperators.filter((item) =>
                        NUMERIC_OPERATORS.has(item),
                      )
                    : COLLECTION_CONDITION_FIELDS.has(nextField)
                      ? authority.enums.conditionOperators.filter((item) =>
                          COLLECTION_FIELD_OPERATORS.has(item),
                        )
                      : authority.enums.conditionOperators.filter((item) =>
                          STRING_OPERATORS.has(item),
                        );
                  onChange({
                    field: nextField,
                    operator: nextOps[0],
                    value: nextNumeric ? 0 : "",
                  });
                }}
              >
                {authority.enums.conditionFields.map((item) => (
                  <option key={item} value={item}>
                    {CONDITION_FIELD_LABELS[item] ?? item}
                  </option>
                ))}
              </select>
            </label>
            <label>
              运算符
              <select
                disabled={disabled}
                value={
                  allowedOperators.includes(operator)
                    ? operator
                    : allowedOperators[0]
                }
                onChange={(event) => {
                  const next = event.target.value;
                  set("operator", next);
                  if (
                    COLLECTION_OPERATORS.has(next) &&
                    !Array.isArray(node.value)
                  )
                    set("value", numericValue ? [0] : [""]);
                }}
              >
                {allowedOperators.map((item) => (
                  <option key={item} value={item}>
                    {OPERATOR_LABELS[item] ?? item}
                  </option>
                ))}
              </select>
            </label>
            <label className="mf-rules-condition-value">值{valueInput}</label>
            <label className="mf-rules-flag mf-rules-flag-inline">
              <input
                type="checkbox"
                disabled={disabled}
                checked={node.caseSensitive === true}
                onChange={(event) => set("caseSensitive", event.target.checked)}
              />
              <span>区分大小写</span>
            </label>
          </>
        )}
      </div>
      {logical && String(node.operator) !== "always" ? (
        <div className="mf-rules-condition-children">
          {children.map((child, index) => (
            <div className="mf-rules-condition-child" key={index}>
              <ConditionBuilder
                authority={authority}
                value={child as RuleFormValue}
                disabled={disabled}
                depth={depth + 1}
                onChange={(next) => {
                  const nextChildren = children.slice();
                  nextChildren[index] = next;
                  set("children", nextChildren);
                }}
              />
              <button
                type="button"
                className="mf-rules-condition-remove"
                disabled={disabled}
                aria-label={`删除条件 ${index + 1}`}
                onClick={() =>
                  set(
                    "children",
                    children.filter((_, item) => item !== index),
                  )
                }
              >
                删除条件
              </button>
            </div>
          ))}
          <button
            type="button"
            className="mf-rules-condition-add"
            disabled={disabled}
            onClick={() =>
              set("children", [
                ...children,
                {
                  field: authority.enums.conditionFields[0],
                  operator: authority.enums.conditionOperators[0],
                  value: "",
                },
              ])
            }
          >
            + 添加条件
          </button>
        </div>
      ) : null}
    </div>
  );
}

function listOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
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

const MOVIE_TEMPLATE_FIELDS = new Set([
  "directoryTemplate",
  "filenameTemplate",
]);
const TV_TEMPLATE_FIELDS = new Set([
  "seriesDirectoryTemplate",
  "seasonDirectoryTemplate",
  "episodeFilenameTemplate",
  "multiEpisodeFileTemplate",
]);

/**
 * Human label for one candidate field path used by a refusal summary.
 *
 * The operator must see the affected control's real name (for example
 * `分类规则 1 · 相对路径`), not the internal `rules[0].path` key, so the
 * summary and the form cannot disagree about what to correct.
 */
export function ruleFieldLabel(field: string): string {
  const nested = /^rules\[(\d+)\]\.(.+)$/.exec(field);
  if (nested !== null) {
    const index = Number(nested[1]) + 1;
    const suffix = nested[2];
    const condition = /^conditions\.(.+)$/.exec(suffix);
    if (condition !== null)
      return `分类规则 ${index} · ${
        CONDITION_LABELS[condition[1]] ?? condition[1]
      }`;
    if (suffix === "mediaLibraryId") return `分类规则 ${index} · 目标媒体库`;
    if (suffix === "path") return `分类规则 ${index} · 相对路径`;
    if (suffix === "id") return `分类规则 ${index} · 规则 ID`;
    if (suffix === "name") return `分类规则 ${index} · 规则名称`;
    if (suffix === "priority") return `分类规则 ${index} · 优先级`;
    return `分类规则 ${index} · ${suffix}`;
  }
  const group = /^([A-Za-z]+)\.(.+)$/.exec(field);
  if (group !== null) {
    const groupLabel =
      group[1] === "sourceDirectoryCleanup"
        ? "回滚与源目录清理"
        : group[1] === "duplicateDetection"
          ? "重复检测"
          : group[1] === "attachments"
            ? "附件处理"
            : group[1];
    return `${groupLabel} · ${FIELD_LABELS[group[2]] ?? group[2]}`;
  }
  return FIELD_LABELS[field] ?? field;
}

interface Props {
  readonly family: RuleFormFamily;
  readonly authority: RuleFormAuthority;
  readonly values: FormValues;
  readonly issues: ReadonlyMap<string, string>;
  readonly editing: boolean;
  readonly disabled: boolean;
  readonly onChange: (field: string, value: RuleFormValue) => void;
}

export function RulesObjectForm({
  family,
  authority,
  values,
  issues,
  editing,
  disabled,
  token,
  onChange,
  onSubdialogChange = () => {},
}: Props & {
  readonly token: string;
  readonly onSubdialogChange?: (open: boolean) => void;
}) {
  const limits = authority.limits;
  const issue = (field: string) => issues.get(field);
  const id = (field: string) => `mf-rules-form-${family}-${field}`;

  const text = (
    field: string,
    hint?: string,
    required = false,
    multiline = false,
  ) => (
    <Field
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
    </Field>
  );

  const template = (field: string, hint?: string, required = false) => (
    <NamingTemplateEditor
      key={field}
      id={id(field)}
      label={FIELD_LABELS[field] ?? field}
      hint={hint}
      error={issue(field)}
      required={required}
      disabled={disabled}
      value={textOf(values[field])}
      variables={authority.enums.namingVariables}
      onChange={(next) => onChange(field, next)}
    />
  );

  const number = (
    field: string,
    min: number,
    max: number,
    hint?: string,
    required = false,
  ) => (
    <Field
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
    </Field>
  );

  const select = (
    field: string,
    options: readonly string[],
    labels?: Readonly<Record<string, string>>,
    hint?: string,
    required = false,
  ) => (
    <Field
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
    </Field>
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
  const enableSwitch = (hint?: string) => {
    if (!authority.families[family].supportsEnabled) return null;
    const enabled = values.enabled !== false;
    return (
      <div
        key="enabled"
        className={`mf-rules-field mf-rules-flag-field${
          issue("enabled") ? " has-error" : ""
        }`}
        data-disabled={disabled || undefined}
      >
        <label className="mf-rules-switch">
          <input
            id={id("enabled")}
            type="checkbox"
            aria-label={FIELD_LABELS.enabled}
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
        {hint ? <small className="mf-rules-field-hint">{hint}</small> : null}
      </div>
    );
  };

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

  const body: ReactNode[] = [];

  if (family === "recognitionTypes") {
    body.push(
      <Section key="basic" title="基本信息" showTitle={false}>
        {text("id", requiredHint("id"), true)}
        {text("name", requiredHint("name"), true)}
        {text("description", requiredHint("description"), false, true)}
      </Section>,
      <Section key="state" title="状态" showTitle={false}>
        {enableSwitch("关闭后，该类型将不在识别结果中使用")}
      </Section>,
    );
  }

  if (family === "recognitionRules") {
    body.push(
      <Section key="basic" title="基本信息" showTitle={false}>
        {text("id", requiredHint("id"), true)}
        {text("name", requiredHint("name"), true)}
        {text("description", requiredHint("description"), false, true)}
      </Section>,
      <Section key="condition" title="匹配条件" showTitle={false}>
        <ConditionBuilder
          authority={authority}
          value={values.condition}
          disabled={disabled}
          onChange={(next) => onChange("condition", next)}
        />
        {issue("condition") ? (
          <p className="mf-rules-field-error mf-rules-field-full">
            {issue("condition")}
          </p>
        ) : null}
      </Section>,
      <Section key="output" title="识别输出" showTitle={false}>
        <Field
          key="outputRecognitionType"
          id={id("outputRecognitionType")}
          label={FIELD_LABELS.outputRecognitionType}
          hint="必须引用一个已启用的识别类型。"
          error={issue("outputRecognitionType")}
          required
          disabled={disabled}
        >
          <select
            id={id("outputRecognitionType")}
            disabled={disabled}
            value={textOf(values.outputRecognitionType)}
            aria-invalid={issue("outputRecognitionType") ? true : undefined}
            aria-required
            onChange={(event) =>
              onChange("outputRecognitionType", event.target.value)
            }
          >
            <option value="">请选择</option>
            {authority.catalogs.recognitionTypes.map((item) => (
              <option key={item.id} value={item.id} disabled={!item.enabled}>
                {item.name} ({item.id}){item.enabled ? "" : " · 已禁用"}
              </option>
            ))}
          </select>
        </Field>
        {number("priority", -1000000, 1000000, "越大越先匹配")}
        {number("score", 0, 1000000, "同一优先级下的比较依据")}
        <label className="mf-rules-flag">
          <input
            id={id("stopOnMatch")}
            type="checkbox"
            checked={values.stopOnMatch === true}
            disabled={disabled}
            onChange={(event) => onChange("stopOnMatch", event.target.checked)}
          />
          <span>{FIELD_LABELS.stopOnMatch}</span>
          <small>
            命中后停止继续识别;是否真的停止仍由后端按优先级与歧义规则判定。
          </small>
        </label>
      </Section>,
      <Section key="state" title="状态" showTitle={false}>
        {enableSwitch("关闭后，该规则不参与识别")}
      </Section>,
    );
  }

  if (family === "typeBindings") {
    body.push(
      <Section key="basic" title="基本信息" showTitle={false}>
        {text("id", requiredHint("id"), true)}
        {text("name", requiredHint("name"), true)}
      </Section>,
      <Section
        key="refs"
        title="识别类型与策略引用"
        description="复用下游策略不会改变识别类型。"
        showTitle={false}
      >
        {(
          [
            "recognitionType",
            "metadataPolicy",
            "namingPolicy",
            "classificationPolicy",
            "organizePolicy",
          ] as const
        ).map((field) => {
          const catalog =
            field === "recognitionType"
              ? "recognitionTypes"
              : field === "metadataPolicy"
                ? "metadataPolicies"
                : field === "namingPolicy"
                  ? "namingPolicies"
                  : field === "classificationPolicy"
                    ? "classificationPolicies"
                    : "organizePolicies";
          return (
            <Field
              key={field}
              id={id(field)}
              label={FIELD_LABELS[field]}
              error={issue(field)}
              required
              disabled={disabled}
            >
              <select
                id={id(field)}
                disabled={disabled}
                value={textOf(values[field])}
                aria-invalid={issue(field) ? true : undefined}
                aria-required
                onChange={(event) => onChange(field, event.target.value)}
              >
                <option value="">请选择</option>
                {authority.catalogs[catalog].map((item) => (
                  <option
                    key={item.id}
                    value={item.id}
                    disabled={!item.enabled}
                  >
                    {item.name} ({item.id}){item.enabled ? "" : " · 已禁用"}
                  </option>
                ))}
              </select>
            </Field>
          );
        })}
        {number("priority", -1000000, 1000000, "同一识别类型的解析顺序参考")}
      </Section>,
      <Section key="state" title="状态" showTitle={false}>
        {enableSwitch("关闭后该绑定不参与运行时解析")}
      </Section>,
    );
  }

  if (family === "metadataPolicies") {
    body.push(
      <Section key="basic" title="基本信息" showTitle={false}>
        {text("id", requiredHint("id"), true)}
        {text("name", requiredHint("name"), true)}
      </Section>,
      <Section key="provider" title="元数据服务与查询类型" showTitle={false}>
        {select(
          "providerId",
          authority.providers.map((item) => item.providerId),
          undefined,
          "仅列出本服务实际配置的 Provider;凭据始终以环境变量名引用,不会出现在页面上。",
          true,
        )}
        {select("mediaQueryType", authority.enums.mediaQueryTypes, {
          movie: "仅电影",
          tv: "仅电视剧",
          auto: "自动",
          none: "不查询",
        })}
      </Section>,
      <Section key="locale" title="语言与地区" showTitle={false}>
        {text("language", "例如 zh-CN")}
        {text("region", "例如 CN")}
      </Section>,
      <Section key="matching" title="候选接受与匹配" showTitle={false}>
        {number("automaticThreshold", 0, 100, "达到该分数自动接受")}
        {number("confirmationThreshold", 0, 100, "低于该分数直接拒绝")}
        {number(
          "minimumScoreGap",
          0,
          100,
          "第一与第二候选的最小分差,单位为分数",
        )}
      </Section>,
      <Section key="limits" title="请求限制" showTitle={false}>
        {number("timeout", 1, 120, "单次 Provider 请求超时,单位为秒")}
        {number("retryCount", 0, 10, "单次请求的最大重试次数")}
        {number("maxSearchPages", 1, 10, "最大搜索页数")}
        {number("maxCandidates", 1, 100, "返回的候选上限")}
        {number(
          "maxProviderRequests",
          1,
          100,
          "单次查询的最大 Provider 请求数",
        )}
        {number("maxCandidateEnrichments", 0, 100, "最大候选补全数")}
      </Section>,
      <Section key="state" title="状态" showTitle={false}>
        {enableSwitch("关闭后该元数据策略不被类型策略引用")}
      </Section>,
    );
    const readiness = authority.providers.find(
      (item) => item.providerId === textOf(values.providerId),
    );
    if (readiness && readiness.readiness.length > 0) {
      body.push(
        <div
          className="mf-rules-secret-readiness"
          key="secretReadiness"
          role="status"
        >
          <span>Provider 凭据状态</span>
          <ul>
            {readiness.readiness.map((entry) => (
              <li key={entry.field}>
                <code>{entry.field}</code>
                <span
                  className={
                    entry.state === "SET"
                      ? "mf-rule-enabled"
                      : "mf-rule-disabled"
                  }
                >
                  {entry.state === "SET" ? "已配置" : "未配置"}
                </span>
              </li>
            ))}
          </ul>
          {readiness.readiness.some((entry) => entry.state === "UNSET") ? (
            <small>
              未配置的凭据变量会让线上元数据测试无法运行;请在部署环境中设置后重试,页面不会替你保存任何密钥值。
            </small>
          ) : null}
        </div>,
      );
    }
  }

  if (family === "namingPolicies") {
    const templates = authority.enums.namingTemplates;
    const movieTemplates = templates.filter((item) =>
      MOVIE_TEMPLATE_FIELDS.has(item),
    );
    const tvTemplates = templates.filter((item) =>
      TV_TEMPLATE_FIELDS.has(item),
    );
    const otherTemplates = templates.filter(
      (item) =>
        !MOVIE_TEMPLATE_FIELDS.has(item) && !TV_TEMPLATE_FIELDS.has(item),
    );
    // One central variable reference below; repeating the whole variable list
    // under every template made long templates unreadable (Slice54 RO-2).
    body.push(
      <Section key="basic" title="基本信息" showTitle={false}>
        {text("id", requiredHint("id"), true)}
        {text("name", requiredHint("name"), true)}
        {text("description", requiredHint("description"), false, true)}
      </Section>,
      <Section key="apply" title="模板应用" showTitle={false}>
        {select("mediaTypeMode", authority.enums.namingMediaTypeModes, {
          auto: "自动 (按媒体类型)",
          movie: "电影模板",
          tv: "电视剧模板",
        })}
      </Section>,
      <Section key="movie" title="电影模板" showTitle={false}>
        {movieTemplates.map((field) => template(field, undefined, true))}
      </Section>,
      <Section key="tv" title="剧集模板" showTitle={false}>
        {tvTemplates.map((field) => template(field, undefined, true))}
      </Section>,
      ...(otherTemplates.length > 0
        ? [
            <Section key="other" title="其他模板" showTitle={false}>
              {otherTemplates.map((field) => template(field, undefined, true))}
            </Section>,
          ]
        : []),
      <Section key="variables" title="变量与缺失处理" showTitle={false}>
        <p className="mf-rules-variable-list mf-rules-field-full">
          可用变量:
          {authority.enums.namingVariables.map((item) => (
            <code key={item}>{`{${item}}`}</code>
          ))}
        </p>
        {select(
          "missingVariableStrategy",
          authority.enums.missingVariableStrategies,
          {
            omit_token: "省略该片段",
            empty: "替换为空",
            error: "保存时失败",
          },
        )}
        {number(
          "maxComponentLength",
          limits.maxComponentLength.minimum,
          limits.maxComponentLength.maximum,
          `允许 ${limits.maxComponentLength.minimum}–${limits.maxComponentLength.maximum} 个字符`,
        )}
      </Section>,
      <Section key="state" title="状态" showTitle={false}>
        {enableSwitch("关闭后该命名规则不被类型策略引用")}
      </Section>,
    );
  }

  if (family === "classificationPolicies") {
    body.push(
      <Section key="basic" title="基本信息" showTitle={false}>
        {text("id", requiredHint("id"), true)}
        {text("name", requiredHint("name"), true)}
        {text("description", requiredHint("description"), false, true)}
      </Section>,
      <Section key="rules" title="分类规则列表" showTitle={false}>
        {number("priority", -1000000, 1000000, "策略之间的解析顺序参考")}
        <div className="mf-rules-field-full">
          <ClassificationRules
            authority={authority}
            values={values}
            issues={issues}
            disabled={disabled}
            token={token}
            onChange={onChange}
            onSubdialogChange={onSubdialogChange}
          />
        </div>
      </Section>,
      <Section key="state" title="状态" showTitle={false}>
        {enableSwitch("关闭后该分类规则不被类型策略引用")}
      </Section>,
    );
  }

  if (family === "organizePolicies") {
    body.push(
      <Section key="basic" title="基本信息" showTitle={false}>
        {text("id", requiredHint("id"), true)}
      </Section>,
      <Section key="operation" title="操作与冲突" showTitle={false}>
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
      </Section>,
      <OrganizeNested
        key="nested"
        authority={authority}
        values={values}
        issues={issues}
        disabled={disabled}
        onChange={onChange}
      />,
    );
  }

  return (
    <div
      className="mf-rules-form"
      data-family={family}
      aria-label={`${RULE_FAMILY_LABELS[family]}表单`}
    >
      {body}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Classification rules: compact inventory + explicit inner create/edit
// ---------------------------------------------------------------------------

interface NestedProps {
  readonly authority: RuleFormAuthority;
  readonly values: FormValues;
  readonly issues: ReadonlyMap<string, string>;
  readonly disabled: boolean;
  readonly onChange: (field: string, value: RuleFormValue) => void;
}

type RuleRow = Record<string, unknown>;

function readRules(values: FormValues): readonly RuleRow[] {
  return Array.isArray(values.rules)
    ? (values.rules as readonly RuleRow[])
    : [];
}

function conditionsOfRule(rule: RuleRow): Record<string, unknown> {
  const conditions = rule.conditions;
  return conditions &&
    typeof conditions === "object" &&
    !Array.isArray(conditions)
    ? { ...(conditions as Record<string, unknown>) }
    : {};
}

const CONDITION_LABELS: Readonly<Record<string, string>> = {
  mediaType: "媒体类型",
  mediaTypes: "媒体类型",
  genres: "题材",
  countries: "国家/地区",
  languages: "语言",
  yearMin: "年份下限",
  yearMax: "年份上限",
  canonicalYear: "精确年份",
  keywords: "关键词",
};

/** One bounded, business-language summary of a rule's real conditions. */
function conditionSummary(conditions: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [field, raw] of Object.entries(conditions)) {
    const label = CONDITION_LABELS[field] ?? field;
    if (Array.isArray(raw)) {
      const values = raw.map((item) => String(item)).filter(Boolean);
      if (values.length === 0) continue;
      parts.push(`${label} = ${values.join(", ")}`);
    } else if (typeof raw === "number" || typeof raw === "string") {
      if (String(raw) === "") continue;
      parts.push(`${label} = ${raw}`);
    }
  }
  return parts.length > 0 ? parts.join("；") : "无条件（默认匹配）";
}

/** One bounded destination summary: selected library plus safe relative path. */
function destinationSummary(
  result: Record<string, unknown>,
  libraries: readonly MediaLibraryReference[],
): string {
  const libraryId =
    typeof result.mediaLibraryId === "string" ? result.mediaLibraryId : "";
  const library = libraries.find((item) => item.id === libraryId);
  const path = Array.isArray(result.path)
    ? result.path.join("/")
    : typeof result.path === "string"
      ? result.path
      : "";
  const target = path;
  const root = library?.rootPath ?? "";
  return [
    library ? `${library.name} (${library.id})` : "未选择媒体库",
    root,
    target,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One bounded explanation of the destination the current form will submit. */
function DestinationContractHint({
  result,
  libraries,
}: {
  readonly result: Readonly<Record<string, unknown>>;
  readonly libraries: readonly MediaLibraryReference[];
}) {
  const pathValue = Array.isArray(result.path)
    ? result.path.join("/")
    : typeof result.path === "string"
      ? result.path
      : "";
  const libraryId =
    typeof result.mediaLibraryId === "string" ? result.mediaLibraryId : "";
  const selected = libraries.find((item) => item.id === libraryId);
  const root = selected?.rootPath ?? "";
  return (
    <p className="mf-rules-field-hint" data-testid="destination-contract">
      目标 = 媒体库根目录{root ? ` (${root})` : ""} + 相对路径
      {pathValue ? ` (${pathValue})` : ""} + 命名规则。
    </p>
  );
}

/**
 * The compact Classification internal-rule inventory.
 *
 * The default state is the full-width list of the policy's own rules with
 * priority, ID/name, condition summary, selected destination and actions. Only
 * an explicit inner `添加规则` or a row's `编辑` opens the rule editor, which
 * exposes every supported condition and the canonical RO-3 destination fields.
 * The outer policy Add is a separate control owned by the workspace.
 */
interface ChipOption {
  readonly value: string;
  readonly label: string;
}

const MEDIA_TYPE_OPTIONS: readonly ChipOption[] = [
  { value: "movie", label: "电影" },
  { value: "tv", label: "剧集" },
];

export const GENRE_OPTIONS: readonly ChipOption[] = [
  { value: "Action", label: "动作" },
  { value: "Comedy", label: "喜剧" },
  { value: "Drama", label: "剧情" },
  { value: "Documentary", label: "纪录片" },
  { value: "Animation", label: "动画" },
  { value: "Science Fiction", label: "科幻" },
  { value: "Sci-Fi & Fantasy", label: "科幻与奇幻" },
  { value: "Crime", label: "犯罪" },
  { value: "Romance", label: "爱情" },
  { value: "Thriller", label: "惊悚" },
  { value: "Family", label: "家庭" },
];

const COUNTRY_OPTIONS: readonly ChipOption[] = [
  { value: "CN", label: "中国大陆" },
  { value: "HK", label: "中国香港" },
  { value: "TW", label: "中国台湾" },
  { value: "US", label: "美国" },
  { value: "GB", label: "英国" },
  { value: "JP", label: "日本" },
  { value: "KR", label: "韩国" },
  { value: "FR", label: "法国" },
];

const LANGUAGE_OPTIONS: readonly ChipOption[] = [
  { value: "zh", label: "中文" },
  { value: "en", label: "英语" },
  { value: "ja", label: "日语" },
  { value: "ko", label: "韩语" },
  { value: "yue", label: "粤语" },
  { value: "fr", label: "法语" },
];

interface ClassificationTemplate {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly mediaTypes: readonly string[];
  readonly conditions: Readonly<Record<string, readonly string[]>>;
  readonly priority: number;
  readonly suggestion: "cinema" | "series" | "archive";
  readonly path: string;
}

/** The eight operator templates, in the order the Task fixes them. */
const TEMPLATES: readonly ClassificationTemplate[] = [
  {
    id: "animation-movie",
    name: "动画电影",
    summary: "电影 · 动画 · 电影库/动画电影",
    mediaTypes: ["movie"],
    conditions: { genres: ["Animation"] },
    priority: 110,
    suggestion: "cinema",
    path: "动画电影",
  },
  {
    id: "mainland-tv",
    name: "国产剧",
    summary: "剧集 · 中国大陆 · 剧集库/国产剧",
    mediaTypes: ["tv"],
    conditions: { countries: ["CN"] },
    priority: 100,
    suggestion: "series",
    path: "国产剧",
  },
  {
    id: "mainland-animation",
    name: "国漫",
    summary: "剧集 · 中国大陆 · 动画 · 剧集库/国漫",
    mediaTypes: ["tv"],
    conditions: { countries: ["CN"], genres: ["Animation"] },
    priority: 120,
    suggestion: "series",
    path: "国漫",
  },
  {
    id: "chinese-movie",
    name: "华语电影",
    summary: "电影 · 中国大陆/香港/台湾 · 电影库/华语电影",
    mediaTypes: ["movie"],
    conditions: { countries: ["CN", "HK", "TW"] },
    priority: 90,
    suggestion: "cinema",
    path: "华语电影",
  },
  {
    id: "documentary",
    name: "纪录片",
    summary: "电影与剧集 · 纪录片 · 归档库/纪录片",
    mediaTypes: ["movie", "tv"],
    conditions: { genres: ["Documentary"] },
    priority: 130,
    suggestion: "archive",
    path: "纪录片",
  },
  {
    id: "western-tv",
    name: "欧美剧",
    summary: "剧集 · 美国/英国/法国 · 剧集库/欧美剧",
    mediaTypes: ["tv"],
    conditions: { countries: ["US", "GB", "FR"] },
    priority: 70,
    suggestion: "series",
    path: "欧美剧",
  },
  {
    id: "jp-kr-tv",
    name: "日韩剧",
    summary: "剧集 · 日本/韩国 · 剧集库/日韩剧",
    mediaTypes: ["tv"],
    conditions: { countries: ["JP", "KR"] },
    priority: 90,
    suggestion: "series",
    path: "日韩剧",
  },
  {
    id: "foreign-movie",
    name: "外语电影",
    summary: "电影 · 英语/日语/韩语/法语 · 电影库/外语电影",
    mediaTypes: ["movie"],
    conditions: { languages: ["en", "ja", "ko", "fr"] },
    priority: 50,
    suggestion: "cinema",
    path: "外语电影",
  },
];

const SUGGESTION_TOKENS: Readonly<Record<string, readonly string[]>> = {
  cinema: ["电影", "movie", "film", "cinema"],
  series: ["剧集", "电视剧", "tv", "series", "show"],
  archive: ["归档", "archive"],
};

/**
 * Resolve a template's suggested library from real configured targets only.
 * The operator's already selected target always wins; otherwise exactly one
 * enabled library whose name or root matches the suggestion is used. Anything
 * else stays undecided and is stated to the operator.
 */
function resolveTemplateLibrary(
  template: ClassificationTemplate,
  libraries: readonly MediaLibraryReference[],
  preferred: string,
): string {
  if (
    preferred !== "" &&
    libraries.some((item) => item.id === preferred && item.enabled)
  ) {
    return preferred;
  }
  const tokens = SUGGESTION_TOKENS[template.suggestion] ?? [];
  const matches = libraries.filter((item) => {
    if (!item.enabled) return false;
    const haystack = `${item.name} ${item.rootPath ?? ""}`.toLocaleLowerCase();
    return tokens.some((token) => haystack.includes(token.toLocaleLowerCase()));
  });
  return matches.length === 1 ? matches[0].id : "";
}

function makeUniqueRuleId(base: string, rules: readonly RuleRow[]): string {
  const ids = new Set(rules.map((rule) => String(rule.id ?? "")));
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** The effective media types, preserving the legacy precedence exactly. */
function mediaTypesOf(conditions: Record<string, unknown>): readonly string[] {
  const value =
    conditions.mediaType !== undefined
      ? conditions.mediaType
      : conditions.mediaTypes;
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === "string" && value !== "") return [value];
  return [];
}

/** A changed multi-select writes canonical `mediaType` and retires `mediaTypes`. */
function writeMediaTypes(
  conditions: Record<string, unknown>,
  next: readonly string[],
): Record<string, unknown> {
  const updated: Record<string, unknown> = {
    ...conditions,
    mediaType: [...next],
  };
  delete updated.mediaTypes;
  return updated;
}

function mediaLibraryFailureCopy(failure: MediaLibraryFilesFailure): string {
  const labels: Readonly<Record<string, string>> = {
    storage_unavailable: "Storage 暂时不可读",
    configuration_unavailable: "当前没有可用的 Active 配置",
    storage_not_found: "媒体库对应的 Storage 不存在",
    storage_disabled: "媒体库对应的 Storage 已停用",
    invalid_path: "路径不是安全的库内相对路径",
    not_found: "目录不存在",
    not_directory: "所选路径不是目录",
    invalid_cursor: "目录分页已失效，请重新读取",
    media_library_not_found: "媒体库不存在或当前不可用",
    rejected: "目录读取被拒绝",
  };
  return labels[failure.kind] ?? failure.title;
}

/** A path-bound failure may continue from the real library root. */
function canBrowseFromRoot(kind: MediaLibraryFilesFailure["kind"]): boolean {
  return (
    kind === "not_found" || kind === "not_directory" || kind === "invalid_path"
  );
}

/**
 * Make boundary whitespace visible without changing the directory identity.
 * The API returns the exact stored name; only this presentation substitutes a
 * visible marker for leading/trailing whitespace so two otherwise identical
 * rows remain distinguishable before the operator confirms one.
 */
function visibleDirectoryName(name: string): string {
  const leading = /^\s+/.exec(name)?.[0].length ?? 0;
  const trailing = /\s+$/.exec(name)?.[0].length ?? 0;
  if (leading === 0 && trailing === 0) return name;
  const core = name.slice(leading, name.length - trailing);
  return `${"\u2423".repeat(leading)}${core}${"\u2423".repeat(trailing)}`;
}

function hasBoundaryWhitespace(value: string): boolean {
  return value !== value.trim();
}

function pathHasBoundaryWhitespace(path: string): boolean {
  return path.split("/").some((part) => hasBoundaryWhitespace(part));
}

/**
 * One multi-select chip group. Suggested values are real checkboxes; stored
 * values outside the suggestion list stay visible and removable, and free
 * custom values can be added. Every group carries a distinct tone so media
 * type, genre, country and language selections remain distinguishable by more
 * than colour alone (each chip also shows its label).
 */
function MultiValueChips({
  label,
  tone,
  values,
  options,
  allowCustom,
  disabled,
  error,
  onChange,
}: {
  readonly label: string;
  readonly tone: "media" | "genre" | "country" | "language" | "keyword";
  readonly values: readonly string[];
  readonly options: readonly ChipOption[];
  readonly allowCustom: boolean;
  readonly disabled: boolean;
  readonly error?: string;
  readonly onChange: (next: readonly string[]) => void;
}) {
  const [custom, setCustom] = useState("");
  const known = new Set(options.map((option) => option.value));
  const customValues = values.filter((value) => !known.has(value));
  const toggle = (value: string, checked: boolean) => {
    onChange(
      checked ? [...values, value] : values.filter((item) => item !== value),
    );
  };
  const addCustom = () => {
    const value = custom.trim();
    if (value === "" || values.includes(value)) {
      setCustom("");
      return;
    }
    onChange([...values, value]);
    setCustom("");
  };
  return (
    <fieldset
      className="mf-rules-chip-field"
      data-tone={tone}
      aria-invalid={error ? true : undefined}
    >
      <legend>{label}</legend>
      <div className="mf-rules-chip-list">
        {options.map((option) => {
          const checked = values.includes(option.value);
          return (
            <label
              key={option.value}
              className="mf-rules-chip"
              data-value={option.value}
              data-selected={checked ? "true" : undefined}
            >
              <input
                type="checkbox"
                aria-label={option.label}
                checked={checked}
                disabled={disabled}
                onChange={(event) => toggle(option.value, event.target.checked)}
              />
              <span>{option.label}</span>
            </label>
          );
        })}
        {customValues.map((value) => (
          <span
            className="mf-rules-chip"
            data-custom="true"
            data-selected="true"
            key={value}
          >
            <span className="mf-rules-chip-label">{value}</span>
            <span className="mf-rules-chip-meta">
              <small>自定义</small>
              <button
                type="button"
                disabled={disabled}
                aria-label={`移除${label} ${value}`}
                onClick={() => toggle(value, false)}
              >
                ×
              </button>
            </span>
          </span>
        ))}
      </div>
      {allowCustom ? (
        <div className="mf-rules-chip-add">
          <input
            type="text"
            value={custom}
            disabled={disabled}
            aria-label={`添加${label}值`}
            placeholder="添加自定义值"
            onChange={(event) => setCustom(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              addCustom();
            }}
          />
          <button
            type="button"
            disabled={disabled}
            aria-label={`添加${label}值`}
            onClick={addCustom}
          >
            添加
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="mf-rules-field-error" role="alert">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

/**
 * Parse one manually typed MediaLibrary-relative directory. It mirrors the
 * persisted classification-path rule: 1–32 non-empty segments, never `.` or
 * `..`, no absolute prefix, no backslash and no control character. Legal
 * boundary whitespace is exact data and is preserved rather than trimmed.
 * Returns null for an unsafe value so the picker never writes it to the draft.
 */
function manualRelativePath(value: string): string[] | null {
  if (value === "" || value.startsWith("/") || value.includes("\\"))
    return null;
  if (/\p{Cc}/u.test(value)) return null;
  const parts = value.split("/");
  if (parts.length < 1 || parts.length > 32) return null;
  if (parts.some((part) => part.trim() === "" || part === "." || part === ".."))
    return null;
  return parts;
}

/**
 * The topmost directory picker inside one classification rule.
 *
 * It lists only directories below the selected MediaLibrary root through the
 * existing authorized MediaLibrary Files read, and accepts one manually typed
 * safe relative directory through the same confirmation. Root/subdirectory
 * selection writes the outer draft only; no directory is created and no media
 * operation is issued. A library switch increments the request generation and
 * closes the old listing, so a late response can never be applied to another
 * library. The layer is portalled so it owns focus, Tab and Escape over the
 * whole viewport even when the containing card still has an active transform.
 */
function DestinationEditor({
  token,
  libraries,
  result,
  disabled,
  mediaLibraryError,
  pathError,
  onLibraryChange,
  onPathChange,
  onOverlayChange,
}: {
  readonly token: string;
  readonly libraries: readonly MediaLibraryReference[];
  readonly result: Readonly<Record<string, unknown>>;
  readonly disabled: boolean;
  readonly mediaLibraryError?: string;
  readonly pathError?: string;
  readonly onLibraryChange: (libraryId: string) => void;
  readonly onPathChange: (path: readonly string[]) => void;
  /** Report the picker layer so the owning card can suspend its own Escape. */
  readonly onOverlayChange?: (open: boolean) => void;
}) {
  const libraryId =
    typeof result.mediaLibraryId === "string" ? result.mediaLibraryId : "";
  const path = Array.isArray(result.path)
    ? result.path.join("/")
    : typeof result.path === "string"
      ? result.path
      : "";
  const library = libraries.find((item) => item.id === libraryId);
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState<MediaLibraryFilesModel | null>(null);
  const [failure, setFailure] = useState<MediaLibraryFilesFailure | null>(null);
  const [loading, setLoading] = useState(false);
  const [pathIssue, setPathIssue] = useState<string | null>(null);
  // The exact path the current listing or failed read belongs to. It changes
  // only when a browse is requested, so a failed template/typed path can
  // continue from the library root while the outer draft keeps its value.
  const [browsePath, setBrowsePath] = useState(path);
  // The manual field is seeded from the target currently in the rule draft and
  // only replaces that draft through an explicit 确定目录 decision.
  const [manualPath, setManualPath] = useState(path);
  const [manualIssue, setManualIssue] = useState<string | null>(null);
  const pathCardRef = useRef<HTMLDivElement | null>(null);
  const browseButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(false);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const pathRef = useRef(path);

  const closePicker = () => {
    setOpen(false);
    onOverlayChange?.(false);
  };

  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      // The topmost layer owns focus as soon as it is visible.
      const card = pathCardRef.current;
      (
        card?.querySelector<HTMLElement>("button:not(:disabled)") ?? card
      )?.focus({ preventScroll: true });
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    // Esc or 取消 returns to the control that opened the picker; the outer
    // draft and the narrower add card are untouched.
    browseButtonRef.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(
    () => () => {
      mountedRef.current = false;
      onOverlayChange?.(false);
    },
    [onOverlayChange],
  );

  const pickerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePicker();
      return;
    }
    if (event.key !== "Tab") return;
    const card = pathCardRef.current;
    if (card === null) return;
    const focusables = Array.from(
      card.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !card.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !card.contains(active))) {
      event.preventDefault();
      first.focus();
    }
    event.stopPropagation();
  };
  useEffect(() => {
    pathRef.current = path;
  }, [path]);
  const previousLibrary = useRef(libraryId);
  // A library switch fences the old listing first, then revalidates the kept
  // relative path against the new library. The input is never silently changed.
  useEffect(() => {
    if (previousLibrary.current === libraryId) return;
    previousLibrary.current = libraryId;
    requestRef.current += 1;
    setOpen(false);
    onOverlayChange?.(false);
    setModel(null);
    setFailure(null);
    setPathIssue(null);
    setManualIssue(null);
    const keptPath = pathRef.current;
    if (libraryId === "" || keptPath === "") return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    void fetchMediaLibraryFiles(token, {
      mediaLibraryId: libraryId,
      path: keptPath,
    }).then((response) => {
      if (!mountedRef.current || requestRef.current !== requestId) return;
      if (!response.ok) {
        setPathIssue(
          `当前相对路径在新选择的媒体库中不可用：${mediaLibraryFailureCopy(response.failure)}。请重新选择目录或修正路径。`,
        );
        return;
      }
      if (response.model.path !== keptPath) {
        setPathIssue(
          "当前相对路径不在该媒体库的范围内，请重新选择该库内的目录。",
        );
      }
    });
  }, [libraryId, token, onOverlayChange]);

  const load = async (relativePath: string, cursor: string | null = null) => {
    if (libraryId === "") return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setBrowsePath(relativePath);
    setLoading(true);
    setFailure(null);
    try {
      const response = await fetchMediaLibraryFiles(token, {
        mediaLibraryId: libraryId,
        path: relativePath,
        cursor,
      });
      if (!mountedRef.current || requestRef.current !== requestId) return;
      if (!response.ok) {
        setFailure(response.failure);
        setModel(null);
        return;
      }
      setModel((current) =>
        cursor !== null && current !== null
          ? {
              ...response.model,
              entries: [...current.entries, ...response.model.entries],
            }
          : response.model,
      );
    } catch {
      if (!mountedRef.current || requestRef.current !== requestId) return;
      setFailure({
        kind: "rejected",
        title: "目录读取失败",
        nextAction: "检查网络与权限后重新读取该媒体库目录",
      });
      setModel(null);
    } finally {
      if (mountedRef.current && requestRef.current === requestId) {
        setLoading(false);
      }
    }
  };

  const openPicker = () => {
    setManualPath(path);
    setManualIssue(null);
    setPathIssue(null);
    setOpen(true);
    onOverlayChange?.(true);
    void load(path);
  };

  const choose = (relativePath: string) => {
    if (relativePath === "") {
      setPathIssue("库根只是浏览起点；请进入或选择库内子目录后再确认。");
      return;
    }
    setPathIssue(null);
    // The API already returned the exact safe components. Keep their literal
    // spelling, including boundary whitespace; trimming here would silently
    // replace a real directory (for example `B padded folder `) with a
    // different sibling that happens to share the trimmed name.
    onPathChange(relativePath.split("/"));
    closePicker();
  };

  const confirmManualPath = () => {
    const parts = manualRelativePath(manualPath);
    if (parts === null) {
      setManualIssue(
        "请填写安全的库内相对目录：1 到 32 个非空名称段，不能是 . 或 ..，也不支持反斜杠。",
      );
      return;
    }
    setManualIssue(null);
    setPathIssue(null);
    onPathChange(parts);
    closePicker();
  };

  return (
    <>
      <div className="mf-rules-rule-grid">
        <label>
          目标媒体库
          <select
            aria-label="目标媒体库"
            value={libraryId}
            disabled={disabled}
            aria-invalid={mediaLibraryError ? true : undefined}
            onChange={(event) => onLibraryChange(event.target.value)}
          >
            <option value="">请选择</option>
            {libraries.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.id}){item.enabled ? "" : " — 已停用"}
              </option>
            ))}
          </select>
          {mediaLibraryError ? (
            <span className="mf-rules-field-error">{mediaLibraryError}</span>
          ) : null}
        </label>
        <label className="mf-rules-path-field">
          相对路径
          <div className="mf-rules-path-input">
            <input
              type="text"
              aria-label="相对路径"
              value={path}
              placeholder="例如 电影/华语"
              disabled={disabled}
              aria-invalid={pathError ? true : undefined}
              onChange={(event) => {
                const raw = event.target.value;
                setPathIssue(null);
                onPathChange(
                  raw === "" ? [] : raw.split("/").map((part) => part.trim()),
                );
              }}
            />
            <button
              type="button"
              className="mf-button mf-button-secondary"
              aria-label="浏览目录"
              disabled={disabled || libraryId === ""}
              ref={browseButtonRef}
              onClick={openPicker}
            >
              浏览目录
            </button>
          </div>
          {pathError ? (
            <span className="mf-rules-field-error">{pathError}</span>
          ) : null}
          {path === "" && libraryId !== "" ? (
            <span className="mf-rules-field-hint">
              已选择媒体库根目录作为起点；请继续选择库内子目录或填写新的相对目录。
            </span>
          ) : null}
          {pathIssue ? (
            <span className="mf-rules-field-error" role="alert">
              {pathIssue}
            </span>
          ) : null}
        </label>
      </div>
      <DestinationContractHint result={result} libraries={libraries} />
      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              className="mf-rules-path-layer"
              role="presentation"
              onKeyDown={pickerKeyDown}
            >
              <div
                className="mf-rules-path-backdrop"
                aria-hidden="true"
                onMouseDown={closePicker}
              />
              <div
                className="mf-rules-directory-picker mf-rules-path-card"
                role="dialog"
                aria-modal="true"
                aria-labelledby="mf-rules-path-title"
                ref={pathCardRef}
                tabIndex={-1}
              >
                <header className="mf-rules-subdialog-head">
                  <div>
                    <h3 id="mf-rules-path-title">选择相对目录</h3>
                    <p>
                      {library?.name ?? "媒体库"} ·{" "}
                      {browsePath === "" ? "库根" : browsePath}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="关闭目录选择"
                    onClick={closePicker}
                  >
                    ×
                  </button>
                </header>
                <ScrollRegion
                  className="mf-rules-subdialog-body mf-rules-path-body"
                  frameClassName="mf-rules-subdialog-body-frame"
                  axis="y"
                  label="选择相对目录，可滚动"
                  focusable
                >
                  {pathHasBoundaryWhitespace(model?.path ?? browsePath) ? (
                    <p className="mf-rules-field-hint" role="status">
                      该路径包含首尾空格；浏览、手输与确认按原值保留，不会改名或裁掉空格。
                    </p>
                  ) : null}
                  {loading && model === null ? (
                    <p role="status">正在读取目录...</p>
                  ) : null}
                  {failure ? (
                    <div className="mf-rules-save-failure" role="alert">
                      <p>
                        {mediaLibraryFailureCopy(failure)}。当前草稿中的相对路径
                        {path === "" ? "仍为空" : `「${path}」保持不变`}。
                      </p>
                      <p className="mf-rules-durable">
                        下一步：{failure.nextAction}
                      </p>
                      <div className="mf-actions">
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          onClick={() => void load(browsePath)}
                        >
                          重新读取
                        </button>
                        {canBrowseFromRoot(failure.kind) &&
                        browsePath !== "" ? (
                          <button
                            type="button"
                            className="mf-button mf-button-secondary"
                            onClick={() => void load("")}
                          >
                            从库根开始浏览
                          </button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  {model ? (
                    <>
                      <div className="mf-rules-directory-breadcrumbs">
                        <button
                          type="button"
                          onClick={() => void load("")}
                          aria-current={model.path === "" ? "page" : undefined}
                        >
                          库根
                        </button>
                        {model.breadcrumbs
                          .filter(
                            (crumb) => !(crumb.isRoot || crumb.path === ""),
                          )
                          .map((crumb) => (
                            <button
                              type="button"
                              key={crumb.path}
                              onClick={() => void load(crumb.path)}
                              aria-current={
                                crumb.path === model.path ? "page" : undefined
                              }
                            >
                              {visibleDirectoryName(crumb.name)}
                            </button>
                          ))}
                      </div>
                      {model.path === "" && path !== "" ? (
                        <p className="mf-rules-field-hint" role="status">
                          正在从库根继续浏览；草稿中的相对路径「{path}
                          」保持不变， 选择库内子目录后才会替换。
                        </p>
                      ) : null}
                      <ScrollRegion
                        className="mf-rules-directory-list"
                        label="媒体库目录，可滚动"
                        focusable
                      >
                        {model.entries.filter(
                          (entry) => entry.isDirectory && entry.traversable,
                        ).length === 0 ? (
                          <p className="mf-rules-field-hint">
                            此目录下没有可选子目录；可直接选择当前目录。
                          </p>
                        ) : (
                          <ul>
                            {model.entries
                              .filter(
                                (entry) =>
                                  entry.isDirectory && entry.traversable,
                              )
                              .map((entry) => (
                                <li key={entry.path}>
                                  <button
                                    type="button"
                                    data-directory-path={entry.path}
                                    onClick={() => void load(entry.path)}
                                  >
                                    <span className="mf-rules-directory-name">
                                      {visibleDirectoryName(entry.name)}
                                    </span>
                                    {hasBoundaryWhitespace(entry.name) ? (
                                      <small className="mf-rules-directory-boundary">
                                        首尾空格，按原值选择
                                      </small>
                                    ) : null}
                                  </button>
                                </li>
                              ))}
                          </ul>
                        )}
                      </ScrollRegion>
                      {model.hasNext ? (
                        <button
                          type="button"
                          className="mf-button mf-button-secondary"
                          disabled={loading}
                          onClick={() =>
                            void load(model.path, model.nextCursor)
                          }
                        >
                          {loading ? "读取中..." : "加载更多目录"}
                        </button>
                      ) : null}
                      {model.path !== "" ? (
                        <div className="mf-actions">
                          <button
                            type="button"
                            className="mf-button mf-button-primary"
                            onClick={() => choose(model.path)}
                          >
                            选择当前目录
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : null}
                  <div className="mf-rules-path-manual">
                    <label htmlFor="mf-rules-path-selected">
                      要使用的相对目录
                      <input
                        id="mf-rules-path-selected"
                        type="text"
                        value={manualPath}
                        placeholder="例如 华语电影/经典"
                        disabled={disabled}
                        aria-invalid={manualIssue ? true : undefined}
                        onChange={(event) => {
                          setManualPath(event.target.value);
                          setManualIssue(null);
                        }}
                      />
                    </label>
                    <small className="mf-rules-field-hint">
                      可以填写尚未建立的目录。
                    </small>
                    {manualIssue ? (
                      <p className="mf-rules-field-error" role="alert">
                        {manualIssue}
                      </p>
                    ) : null}
                  </div>
                </ScrollRegion>
                <footer className="mf-rules-subdialog-footer">
                  {model?.path === "" ? (
                    <span className="mf-rules-field-hint" role="status">
                      库根只是浏览起点；请进入或选择库内子目录后再确认。
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    onClick={closePicker}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={confirmManualPath}
                  >
                    确定目录
                  </button>
                </footer>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/** One rule's complete editable fields, shared by inline edit and the smaller
 * Add-rule candidate card. Every mutation updates the caller's draft only;
 * nothing here publishes or touches Storage. */
function ClassificationRuleEditor({
  rule,
  libraries,
  token,
  disabled,
  issues,
  issuePrefix,
  onChange,
  onOverlayChange,
}: {
  readonly rule: RuleRow;
  readonly libraries: readonly MediaLibraryReference[];
  readonly token: string;
  readonly disabled: boolean;
  readonly issues: ReadonlyMap<string, string>;
  readonly issuePrefix: string;
  readonly onChange: (mutate: (rule: RuleRow) => RuleRow) => void;
  readonly onOverlayChange?: (open: boolean) => void;
}) {
  const resultOf = (item: RuleRow): Record<string, unknown> => {
    const result = item.result;
    return result && typeof result === "object" && !Array.isArray(result)
      ? { ...(result as Record<string, unknown>) }
      : {};
  };
  const conditionsOf = (item: RuleRow): Record<string, unknown> => {
    const conditions = item.conditions;
    return conditions &&
      typeof conditions === "object" &&
      !Array.isArray(conditions)
      ? { ...(conditions as Record<string, unknown>) }
      : {};
  };
  const issue = (field: string): string | undefined =>
    issuePrefix === "" ? undefined : issues.get(`${issuePrefix}.${field}`);
  const conditionIssue = (field: string): string | undefined => {
    const value = issue(`conditions.${field}`);
    return value;
  };
  const updateCondition = (
    field: string,
    value: unknown,
    mutate: (conditions: Record<string, unknown>) => Record<string, unknown> = (
      conditions,
    ) => ({ ...conditions, [field]: value }),
  ) =>
    onChange((item) => ({
      ...item,
      conditions: mutate(conditionsOf(item)),
    }));
  return (
    <>
      <h4 className="mf-rules-subhead">基本信息</h4>
      <div className="mf-rules-rule-grid">
        <label>
          名称
          <input
            type="text"
            value={typeof rule.name === "string" ? rule.name : ""}
            disabled={disabled}
            onChange={(event) =>
              onChange((item) => ({ ...item, name: event.target.value }))
            }
          />
        </label>
        <label>
          规则 ID
          <input
            type="text"
            value={typeof rule.id === "string" ? rule.id : ""}
            disabled={disabled}
            onChange={(event) =>
              onChange((item) => ({ ...item, id: event.target.value }))
            }
          />
        </label>
        <label>
          优先级
          <input
            type="number"
            value={typeof rule.priority === "number" ? rule.priority : 0}
            disabled={disabled}
            onChange={(event) =>
              onChange((item) => ({
                ...item,
                priority: Number(event.target.value),
              }))
            }
          />
        </label>
        <label>
          置信度
          <input
            type="number"
            min="0"
            max="100"
            value={typeof rule.confidence === "number" ? rule.confidence : ""}
            disabled={disabled}
            onChange={(event) =>
              onChange((item) => ({
                ...item,
                confidence:
                  event.target.value === "" ? null : Number(event.target.value),
              }))
            }
          />
        </label>
        <label>
          规则描述
          <input
            type="text"
            value={typeof rule.description === "string" ? rule.description : ""}
            disabled={disabled}
            onChange={(event) =>
              onChange((item) => ({ ...item, description: event.target.value }))
            }
          />
        </label>
        <label className="mf-rules-flag mf-rules-flag-inline">
          <input
            type="checkbox"
            checked={rule.enabled !== false}
            disabled={disabled}
            onChange={(event) =>
              onChange((item) => ({ ...item, enabled: event.target.checked }))
            }
          />
          <span>启用此规则</span>
        </label>
      </div>
      <h4 className="mf-rules-subhead">匹配条件</h4>
      <div className="mf-rules-chip-grid">
        <MultiValueChips
          label="媒体类型"
          tone="media"
          values={mediaTypesOf(conditionsOf(rule))}
          options={MEDIA_TYPE_OPTIONS}
          allowCustom={false}
          disabled={disabled}
          error={conditionIssue("mediaType")}
          onChange={(next) =>
            updateCondition("mediaType", next, (conditions) =>
              writeMediaTypes(conditions, next),
            )
          }
        />
        <MultiValueChips
          label="题材"
          tone="genre"
          values={listOf(conditionsOf(rule).genres)}
          options={GENRE_OPTIONS}
          allowCustom
          disabled={disabled}
          error={conditionIssue("genres")}
          onChange={(next) => updateCondition("genres", next)}
        />
        <MultiValueChips
          label="国家 / 地区"
          tone="country"
          values={listOf(conditionsOf(rule).countries)}
          options={COUNTRY_OPTIONS}
          allowCustom
          disabled={disabled}
          error={conditionIssue("countries")}
          onChange={(next) => updateCondition("countries", next)}
        />
        <MultiValueChips
          label="语言"
          tone="language"
          values={listOf(conditionsOf(rule).languages)}
          options={LANGUAGE_OPTIONS}
          allowCustom
          disabled={disabled}
          error={conditionIssue("languages")}
          onChange={(next) => updateCondition("languages", next)}
        />
        <MultiValueChips
          label="关键词"
          tone="keyword"
          values={listOf(conditionsOf(rule).keywords)}
          options={[]}
          allowCustom
          disabled={disabled}
          error={conditionIssue("keywords")}
          onChange={(next) => updateCondition("keywords", next)}
        />
      </div>
      <div className="mf-rules-rule-grid">
        {(["yearMin", "yearMax", "canonicalYear"] as const).map((field) => (
          <label key={field}>
            {CONDITION_LABELS[field] ?? field}
            <input
              type="number"
              value={
                typeof conditionsOf(rule)[field] === "number"
                  ? String(conditionsOf(rule)[field])
                  : ""
              }
              disabled={disabled}
              aria-invalid={conditionIssue(field) ? true : undefined}
              onChange={(event) =>
                onChange((item) => {
                  const conditions = conditionsOf(item);
                  const next = { ...conditions };
                  if (event.target.value === "") delete next[field];
                  else next[field] = Number(event.target.value);
                  return { ...item, conditions: next };
                })
              }
            />
          </label>
        ))}
      </div>
      <h4 className="mf-rules-subhead">目标位置</h4>
      <DestinationEditor
        token={token}
        libraries={libraries}
        result={resultOf(rule)}
        disabled={disabled}
        mediaLibraryError={issue("mediaLibraryId")}
        pathError={issue("path")}
        onOverlayChange={onOverlayChange}
        onLibraryChange={(libraryId) =>
          onChange((item) => ({
            ...item,
            result: { ...resultOf(item), mediaLibraryId: libraryId },
          }))
        }
        onPathChange={(path) =>
          onChange((item) => ({
            ...item,
            result: { ...resultOf(item), path },
          }))
        }
      />
      {Array.from(issues.entries())
        .filter(
          ([key]) =>
            issuePrefix !== "" && key.startsWith(`${issuePrefix}.conditions.`),
        )
        .map(([key, message]) => (
          <p className="mf-rules-field-error" role="alert" key={key}>
            {message}
          </p>
        ))}
    </>
  );
}

function buildClassificationRule(
  presetId: string,
  rules: readonly RuleRow[],
  libraries: readonly MediaLibraryReference[],
  preferredLibrary: string,
): RuleRow | null {
  const template = TEMPLATES.find((item) => item.id === presetId) ?? null;
  if (presetId !== "blank" && template === null) return null;
  const baseId = template?.id ?? `rule-${rules.length + 1}`;
  const id = makeUniqueRuleId(baseId, rules);
  const libraryId = template
    ? resolveTemplateLibrary(template, libraries, preferredLibrary)
    : preferredLibrary;
  return template
    ? {
        id,
        name: template.name,
        priority: template.priority,
        confidence: 100,
        description: "",
        enabled: true,
        conditions: {
          mediaType: [...template.mediaTypes],
          ...template.conditions,
        },
        result: {
          mediaLibraryId: libraryId,
          path: template.path.split("/").filter((part) => part !== ""),
        },
      }
    : {
        id,
        name: `规则 ${rules.length + 1}`,
        priority: (rules.length + 1) * 10,
        confidence: 100,
        description: "",
        enabled: true,
        conditions: { mediaType: [] },
        result: {
          mediaLibraryId: libraryId,
          path: libraryId === "" ? [] : ["未分类"],
        },
      };
}

function cloneRule(rule: RuleRow): RuleRow {
  return JSON.parse(JSON.stringify(rule)) as RuleRow;
}

function ClassificationRules({
  authority,
  values,
  issues,
  disabled,
  token,
  onChange,
  onSubdialogChange,
}: NestedProps & {
  readonly token: string;
  readonly onSubdialogChange: (open: boolean) => void;
}) {
  const rules = readRules(values);
  const libraries = authority.mediaLibraries;
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  // A refused Save must point at the exact rule that owns the retained error,
  // so opening the correction route also carries focus into that inline editor.
  const [focusRequest, setFocusRequest] = useState(0);
  const pendingFocus = useRef(false);
  const ruleEditorRef = useRef<HTMLDivElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const subdialogRef = useRef<HTMLDivElement | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogClosing, setDialogClosing] = useState(false);
  const [preset, setPreset] = useState<string>("blank");
  const [candidate, setCandidate] = useState<RuleRow | null>(null);
  const [candidateBaseline, setCandidateBaseline] = useState<RuleRow | null>(
    null,
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardButtonRef = useRef<HTMLButtonElement | null>(null);
  const [dialogNotice, setDialogNotice] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [openBaseline, setOpenBaseline] = useState<RuleRow | null>(null);
  // The directory picker is another topmost layer inside this card. It must
  // suspend the outer card's Escape too, whichever editor opened it.
  const [overlayOpen, setOverlayOpen] = useState(false);
  const dialogTimer = useRef<number | null>(null);
  const noIssues = new Map<string, string>();
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
      if (dialogTimer.current !== null)
        window.clearTimeout(dialogTimer.current);
      onSubdialogChange(false);
    },
    [onSubdialogChange],
  );
  useEffect(() => {
    onSubdialogChange(dialogOpen || overlayOpen);
  }, [dialogOpen, overlayOpen, onSubdialogChange]);

  const resultOf = (rule: RuleRow): Record<string, unknown> => {
    const result = rule.result;
    return result && typeof result === "object" && !Array.isArray(result)
      ? { ...(result as Record<string, unknown>) }
      : {};
  };

  const preferredLibrary = (() => {
    if (candidate !== null) {
      const current = resultOf(candidate).mediaLibraryId;
      if (typeof current === "string" && current !== "") return current;
    }
    if (openIndex !== null) {
      const current = resultOf(rules[openIndex]).mediaLibraryId;
      if (typeof current === "string" && current !== "") return current;
    }
    for (const rule of rules) {
      const value = resultOf(rule).mediaLibraryId;
      if (typeof value === "string" && value !== "") return value;
    }
    return "";
  })();

  const openRuleEditor = (index: number) => {
    pendingFocus.current = true;
    setOpenBaseline(cloneRule(rules[index]));
    setOpenIndex(index);
    setFocusRequest((value) => value + 1);
  };

  // Every retained issue that belongs to one of this policy's internal rules.
  const ruleIssueCounts = new Map<number, number>();
  for (const key of issues.keys()) {
    const match = /^rules\[(\d+)\]\./.exec(key);
    if (match === null) continue;
    const index = Number(match[1]);
    ruleIssueCounts.set(index, (ruleIssueCounts.get(index) ?? 0) + 1);
  }

  const write = (next: readonly RuleRow[]) => onChange("rules", next);

  const patch = (index: number, mutate: (rule: RuleRow) => RuleRow) => {
    write(
      rules.map((rule, position) => (position === index ? mutate(rule) : rule)),
    );
  };

  const move = (index: number, delta: number) => {
    const next = [...rules];
    const target = index + delta;
    [next[index], next[target]] = [next[target], next[index]];
    write(next);
    // Priority is an explicit stored value, so reordering the list never
    // rewrites which rule wins; the open editor follows the moved rule.
    if (openIndex === index) setOpenIndex(target);
    else if (openIndex === target) setOpenIndex(index);
  };

  const remove = (index: number) => {
    write(rules.filter((_, position) => position !== index));
    setOpenIndex(null);
    setOpenBaseline(null);
  };

  const cancelRuleEditor = () => {
    if (openIndex !== null && openBaseline !== null) {
      write(
        rules.map((rule, position) =>
          position === openIndex ? cloneRule(openBaseline) : rule,
        ),
      );
    }
    setOpenIndex(null);
    setOpenBaseline(null);
  };

  const applyRuleEditor = () => {
    setOpenIndex(null);
    setOpenBaseline(null);
  };

  const seedCandidate = (nextPreset: string) => {
    const next = buildClassificationRule(
      nextPreset,
      rules,
      libraries,
      preferredLibrary,
    );
    setCandidate(next);
    setCandidateBaseline(next === null ? null : cloneRule(next));
    setConfirmDiscard(false);
  };

  const openAddDialog = () => {
    setPreset("blank");
    seedCandidate("blank");
    setDialogError(null);
    setDialogNotice(null);
    setDialogClosing(false);
    setDialogOpen(true);
  };

  const candidateDirty =
    candidate !== null &&
    candidateBaseline !== null &&
    JSON.stringify(candidate) !== JSON.stringify(candidateBaseline);

  const finishCloseAddDialog = () => {
    setDialogOpen(false);
    setDialogClosing(false);
    setDialogError(null);
    setDialogNotice(null);
    setConfirmDiscard(false);
    setCandidate(null);
    setCandidateBaseline(null);
    window.setTimeout(() => addButtonRef.current?.focus(), 0);
  };

  const closeAddDialog = (force = false) => {
    if (dialogClosing) return;
    // Closing a card that owns an edited candidate asks for the same explicit
    // discard decision as the outer form; Add and Cancel are deliberate.
    if (!force && candidateDirty) {
      setConfirmDiscard(true);
      return;
    }
    if (prefersReducedMotion()) {
      finishCloseAddDialog();
      return;
    }
    setDialogClosing(true);
    dialogTimer.current = window.setTimeout(() => {
      dialogTimer.current = null;
      finishCloseAddDialog();
    }, MODAL_CARD_EXIT_MS);
  };

  const choosePreset = (nextPreset: string) => {
    setPreset(nextPreset);
    seedCandidate(nextPreset);
    setDialogError(null);
    setDialogNotice(null);
  };

  const addRule = (keepOpen: boolean) => {
    if (candidate === null) {
      setDialogError("请选择一种创建方式");
      return;
    }
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    if (id === "") {
      setDialogError("规则 ID 不能为空");
      return;
    }
    if (rules.some((rule) => String(rule.id) === id)) {
      setDialogError("规则 ID 已存在；请修改后再添加");
      return;
    }
    const next = cloneRule(candidate);
    next.id = id;
    const newRules = [...rules, next];
    write(newRules);
    const label =
      typeof next.name === "string" && next.name !== "" ? next.name : id;
    if (keepOpen) {
      setDialogNotice(`已添加「${label}」到外层草稿，可继续添加。`);
      const nextCandidate = buildClassificationRule(
        preset,
        newRules,
        libraries,
        preferredLibrary,
      );
      setCandidate(nextCandidate);
      setCandidateBaseline(
        nextCandidate === null ? null : cloneRule(nextCandidate),
      );
      setConfirmDiscard(false);
      setDialogError(null);
      window.setTimeout(() => {
        subdialogRef.current
          ?.querySelector<HTMLElement>("[data-preset]")
          ?.focus();
      }, 0);
      return;
    }
    setDialogNotice(`已添加「${label}」到外层草稿；外层保存后才发布。`);
    closeAddDialog(true);
  };

  // The editor is inside the exact row it belongs to; opening it moves focus
  // onto the retained error or the first editable control.
  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    const editor = ruleEditorRef.current;
    if (editor === null) return;
    const control =
      editor.querySelector<HTMLElement>(
        '[aria-invalid="true"]:not([disabled])',
      ) ??
      editor.querySelector<HTMLElement>(
        "input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
      );
    (control ?? editor).focus();
  }, [focusRequest]);

  // Sub-dialog keyboard behavior: Escape closes only this smaller card and Tab
  // stays inside it. The outer card suspends its own Escape through the
  // onSubdialogChange signal.
  useEffect(() => {
    if (!dialogOpen) return;
    if (confirmDiscard) {
      discardButtonRef.current?.focus();
      return;
    }
    subdialogRef.current?.querySelector<HTMLElement>("[data-preset]")?.focus();
  }, [dialogOpen, confirmDiscard]);

  const openRule = openIndex !== null ? rules[openIndex] : undefined;
  const selectedTemplate = TEMPLATES.find((item) => item.id === preset) ?? null;
  const candidateLibrary =
    candidate === null
      ? ""
      : typeof resultOf(candidate).mediaLibraryId === "string"
        ? (resultOf(candidate).mediaLibraryId as string)
        : "";

  return (
    <div className="mf-rules-nested">
      <div className="mf-rules-nested-head">
        <span className="mf-rules-field-hint">
          共 {rules.length} 条 · 外层保存后一起发布
        </span>
        <button
          type="button"
          className="mf-button mf-button-primary mf-rules-inner-add"
          disabled={disabled}
          ref={addButtonRef}
          onClick={openAddDialog}
        >
          <span aria-hidden="true">+</span> 添加规则
        </button>
      </div>
      {issues.get("rules") ? (
        <p className="mf-rules-field-error" role="alert">
          {issues.get("rules")}
        </p>
      ) : null}
      {ruleIssueCounts.size > 0 ? (
        <div className="mf-rules-nested-issues" role="alert">
          <p>
            {ruleIssueCounts.size === 1
              ? "有 1 条内部规则未通过校验,保存未生效:"
              : `有 ${ruleIssueCounts.size} 条内部规则未通过校验,保存未生效:`}
          </p>
          <ul>
            {Array.from(ruleIssueCounts.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([index, count]) => (
                <li key={index}>
                  <span>
                    规则 {index + 1}
                    {typeof rules[index]?.name === "string"
                      ? `(${rules[index].name as string})`
                      : ""}
                    :{count} 处待修正 —
                    {Array.from(issues.entries())
                      .filter(([key]) => key.startsWith(`rules[${index}].`))
                      .map(([, message]) => message)
                      .join(";")}
                  </span>
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    disabled={disabled}
                    aria-label={`修正规则 ${index + 1}`}
                    onClick={() => openRuleEditor(index)}
                  >
                    修正
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ) : null}
      {rules.length === 0 ? (
        <p className="mf-rules-field-hint">
          至少需要一条规则;每条规则都会引用一个已配置的媒体库和一条安全相对路径。
        </p>
      ) : (
        <ScrollRegion
          className="mf-rules-table-wrap mf-rules-rules-wrap"
          label="规则项目表格，可横向滚动"
          focusable
        >
          <table className="mf-rules-table mf-rules-rules-table">
            <colgroup>
              <col className="priority-col" />
              <col className="name-col" />
              <col className="condition-col" />
              <col className="target-col" />
              <col className="actions-col" />
            </colgroup>
            <thead>
              <tr>
                <th>优先级</th>
                <th>名称 / ID</th>
                <th>匹配条件</th>
                <th>目标位置</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((rule, index) => (
                <Fragment key={index}>
                  <tr
                    data-invalid={
                      ruleIssueCounts.has(index) ? "true" : undefined
                    }
                  >
                    <td>
                      {typeof rule.priority === "number" ? rule.priority : 0}
                    </td>
                    <td>
                      <span className="mf-rules-identity">
                        <strong>
                          {typeof rule.name === "string" ? rule.name : ""}
                        </strong>
                        <span
                          className="mf-rules-identity-separator"
                          aria-hidden="true"
                        >
                          {" / "}
                        </span>
                        <code>
                          {typeof rule.id === "string" ? rule.id : ""}
                        </code>
                      </span>
                      {ruleIssueCounts.has(index) ? (
                        <span className="mf-rules-row-error"> 待修正</span>
                      ) : null}
                    </td>
                    <td>{conditionSummary(conditionsOfRule(rule))}</td>
                    <td>{destinationSummary(resultOf(rule), libraries)}</td>
                    <td>
                      <div className="mf-rules-actions">
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`编辑规则 ${index + 1}`}
                          aria-expanded={openIndex === index}
                          onClick={() =>
                            openIndex === index
                              ? cancelRuleEditor()
                              : openRuleEditor(index)
                          }
                        >
                          {openIndex === index ? "收起" : "编辑"}
                        </button>
                        <button
                          type="button"
                          disabled={disabled || index === 0}
                          aria-label={`上移规则 ${index + 1}`}
                          onClick={() => move(index, -1)}
                        >
                          上移
                        </button>
                        <button
                          type="button"
                          disabled={disabled || index === rules.length - 1}
                          aria-label={`下移规则 ${index + 1}`}
                          onClick={() => move(index, 1)}
                        >
                          下移
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`删除规则 ${index + 1}`}
                          onClick={() => remove(index)}
                        >
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                  {openIndex === index && openRule !== undefined ? (
                    <tr className="mf-rules-inline-editor-row">
                      <td colSpan={5}>
                        <div
                          className="mf-rules-rule-editor"
                          role="group"
                          aria-label={`规则编辑 ${index + 1}`}
                          ref={ruleEditorRef}
                          tabIndex={-1}
                          data-rule-editor={index}
                        >
                          <ClassificationRuleEditor
                            rule={openRule}
                            libraries={libraries}
                            token={token}
                            disabled={disabled}
                            issues={issues}
                            issuePrefix={`rules[${index}]`}
                            onChange={(mutate) => patch(index, mutate)}
                            onOverlayChange={setOverlayOpen}
                          />
                          <div className="mf-actions">
                            <button
                              type="button"
                              className="mf-button mf-button-secondary"
                              onClick={cancelRuleEditor}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="mf-button mf-button-primary"
                              onClick={applyRuleEditor}
                            >
                              应用
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
      {dialogOpen && candidate !== null ? (
        <div
          className={`mf-rules-subdialog-layer${dialogClosing ? " mf-modal-layer-exiting" : ""}`}
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeAddDialog();
          }}
        >
          <div className="mf-rules-subdialog-backdrop" aria-hidden="true" />
          <div
            className="mf-rules-subdialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mf-rules-add-rule-title"
            ref={subdialogRef}
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeAddDialog();
                return;
              }
              if (event.key !== "Tab") return;
              const focusables = Array.from(
                subdialogRef.current?.querySelectorAll<HTMLElement>(
                  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
                ) ?? [],
              ).filter((element) => element.offsetParent !== null);
              if (focusables.length === 0) return;
              const first = focusables[0];
              const last = focusables[focusables.length - 1];
              if (
                event.shiftKey &&
                (document.activeElement === first ||
                  !subdialogRef.current?.contains(document.activeElement))
              ) {
                event.preventDefault();
                last.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }}
          >
            <header className="mf-rules-subdialog-head">
              <div>
                <h3 id="mf-rules-add-rule-title">添加规则</h3>
              </div>
              <button
                type="button"
                aria-label="关闭添加规则"
                onClick={() => closeAddDialog()}
              >
                ×
              </button>
            </header>
            <ScrollRegion
              className="mf-rules-subdialog-body"
              frameClassName="mf-rules-subdialog-body-frame"
              axis="y"
              label="添加规则表单，可滚动"
              focusable
            >
              <h4 className="mf-rules-subhead">创建方式</h4>
              <div className="mf-rules-template-set">
                <button
                  type="button"
                  data-preset="blank"
                  className="mf-rules-preset"
                  aria-pressed={preset === "blank"}
                  aria-label="空白规则"
                  onClick={() => choosePreset("blank")}
                >
                  <strong>空白规则</strong>
                  <small>自行填写条件和目录</small>
                </button>
                {TEMPLATES.map((template) => (
                  <button
                    key={template.id}
                    type="button"
                    data-preset={template.id}
                    className="mf-rules-preset"
                    aria-pressed={preset === template.id}
                    aria-label={template.name}
                    onClick={() => choosePreset(template.id)}
                  >
                    <strong>{template.name}</strong>
                    <small>{template.summary}</small>
                  </button>
                ))}
              </div>
              {selectedTemplate ? (
                <p className="mf-rules-field-hint" role="status">
                  {candidateLibrary
                    ? `建议目标：${libraries.find((item) => item.id === candidateLibrary)?.name ?? candidateLibrary} / ${selectedTemplate.path}`
                    : "当前没有唯一可确定的建议媒体库；添加后请在规则中明确选择目标媒体库。"}
                </p>
              ) : null}
              <ClassificationRuleEditor
                rule={candidate}
                libraries={libraries}
                token={token}
                disabled={disabled}
                issues={noIssues}
                issuePrefix=""
                onOverlayChange={setOverlayOpen}
                onChange={(mutate) =>
                  setCandidate((current) =>
                    current === null ? current : mutate(current),
                  )
                }
              />
              {dialogError ? (
                <p className="mf-rules-field-error" role="alert">
                  {dialogError}
                </p>
              ) : null}
              {dialogNotice ? (
                <p className="mf-rules-verified" role="status">
                  {dialogNotice}
                </p>
              ) : null}
            </ScrollRegion>
            <footer className="mf-rules-subdialog-footer">
              {confirmDiscard ? (
                <>
                  <p className="mf-rules-subdialog-discard-copy" role="alert">
                    有尚未添加到外层草稿的规则修改。放弃会丢失这些输入；已添加到外层草稿的内容不受影响。
                  </p>
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    ref={discardButtonRef}
                    onClick={() => setConfirmDiscard(false)}
                  >
                    继续编辑
                  </button>
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={() => closeAddDialog(true)}
                  >
                    放弃并关闭
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    onClick={() => closeAddDialog()}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="mf-button mf-button-secondary"
                    onClick={() => addRule(true)}
                    disabled={disabled || dialogClosing}
                  >
                    添加并继续
                  </button>
                  <button
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={() => addRule(false)}
                    disabled={disabled || dialogClosing}
                  >
                    添加
                  </button>
                </>
              )}
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Organize nested settings: explicit destructive effects, no invented switches
// ---------------------------------------------------------------------------

function OrganizeNested({
  authority,
  values,
  issues,
  disabled,
  onChange,
}: NestedProps) {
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
      <Section key="attachments" title="附件处理">
        {flag("attachments", "enabled", "同时整理匹配附件")}
        {flag("attachments", "subtitles", "保留字幕")}
        {flag("attachments", "nfo", "保留 NFO")}
        {flag("attachments", "artwork", "保留海报和背景图")}
        {flag("attachments", "trailers", "保留预告片")}
        {flag("attachments", "otherSameStem", "保留同名其他文件")}
      </Section>
      <Section key="cleanup" title="重复检测与清理" showTitle={false}>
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
      </Section>
    </>
  );
}

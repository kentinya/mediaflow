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

import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  namingTemplateValue,
  type RuleFormAuthority,
  type RuleFormFamily,
  type RuleFormValue,
} from "../../entities/rules/rules-form";
import { SectionTitle } from "./RecognitionConfigurationRead";
import { RULE_FAMILY_LABELS } from "../../entities/rules/rules-workspace";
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

function Section({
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
  onChange,
  onSubdialogChange = () => {},
}: Props & {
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
      value={namingTemplateValue(field, values, authority)}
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

  const body: ReactNode[] = [];

  if (family === "metadataPolicies") {
    const readiness = authority.providers.find(
      (item) => item.providerId === textOf(values.providerId),
    );
    const readinessState =
      readiness && readiness.readiness.length > 0 ? (
        <div
          className="mf-rules-secret-readiness mf-rules-field-full"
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
            <small>在线测试需要在部署环境中配置凭据。</small>
          ) : null}
        </div>
      ) : null;
    body.push(
      <Section key="basic" title="基本信息" step={1} action={enableSwitch()}>
        {text("name", requiredHint("name"), true)}
        {text("id", requiredHint("id"), true)}
        {enabledHint}
      </Section>,
      <Section key="provider" title="元数据服务与查询类型" step={2}>
        {select(
          "providerId",
          authority.providers.map((item) => item.providerId),
          undefined,
          "仅显示已配置的服务。",
          true,
        )}
        {select("mediaQueryType", authority.enums.mediaQueryTypes, {
          movie: "仅电影",
          tv: "仅电视剧",
          auto: "自动",
          none: "不查询",
        })}
        {readinessState}
      </Section>,
      <Section key="locale" title="语言与地区" step={3}>
        {text("language", "例如 zh-CN")}
        {text("region", "例如 CN")}
      </Section>,
      <Section key="matching" title="候选接受与匹配" step={4}>
        {number("automaticThreshold", 0, 100, "达到该分数自动接受")}
        {number("confirmationThreshold", 0, 100, "低于该分数直接拒绝")}
        {number(
          "minimumScoreGap",
          0,
          100,
          "第一与第二候选的最小分差,单位为分数",
        )}
      </Section>,
      <Section key="limits" title="请求限制" step={5}>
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
    );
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
      <Section key="basic" title="基本信息" step={1} action={enableSwitch()}>
        {text("name", requiredHint("name"), true)}
        {text("id", requiredHint("id"), true)}
        {text("description", requiredHint("description"), false, true)}
        {enabledHint}
      </Section>,
      <Section key="apply" title="模板应用" step={2}>
        {select("mediaTypeMode", authority.enums.namingMediaTypeModes, {
          auto: "自动 (按媒体类型)",
          movie: "电影模板",
          tv: "电视剧模板",
        })}
      </Section>,
      <Section key="movie" title="电影模板" step={3}>
        {movieTemplates.map((field) => template(field, undefined, true))}
      </Section>,
      <Section key="tv" title="剧集模板" step={4}>
        {tvTemplates.map((field) => template(field, undefined, true))}
      </Section>,
      ...(otherTemplates.length > 0
        ? [
            <Section key="other" title="其他模板" step={5}>
              {otherTemplates.map((field) => template(field, undefined, true))}
            </Section>,
          ]
        : []),
      <Section
        key="variables"
        title="变量与缺失处理"
        step={otherTemplates.length > 0 ? 6 : 5}
      >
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
    );
  }

  if (family === "classificationPolicies") {
    body.push(
      <Section key="basic" title="基本信息" step={1} action={enableSwitch()}>
        {text("name", requiredHint("name"), true)}
        {text("id", requiredHint("id"), true)}
        {text("description", requiredHint("description"), false, true)}
        {enabledHint}
      </Section>,
      <Section key="rules" title="分类规则列表" step={2}>
        {number("priority", -1000000, 1000000, "策略之间的解析顺序参考")}
        <div className="mf-rules-field-full">
          <ClassificationRules
            values={values}
            issues={issues}
            disabled={disabled}
            onChange={onChange}
            onSubdialogChange={onSubdialogChange}
          />
        </div>
      </Section>,
    );
  }

  if (family === "organizePolicies") {
    body.push(
      <Section key="basic" title="基本信息" step={1}>
        {text("id", requiredHint("id"), true)}
      </Section>,
      <Section key="operation" title="操作与冲突" step={2}>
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

function relativePathText(result: Readonly<Record<string, unknown>>): string {
  return Array.isArray(result.path)
    ? result.path.join("/")
    : typeof result.path === "string"
      ? result.path
      : "";
}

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
  readonly path: string;
}

/** The eight operator templates, in the order the Task fixes them. */
const TEMPLATES: readonly ClassificationTemplate[] = [
  {
    id: "animation-movie",
    name: "动画电影",
    summary: "电影 · 动画 · 动画电影",
    mediaTypes: ["movie"],
    conditions: { genres: ["Animation"] },
    priority: 110,
    path: "动画电影",
  },
  {
    id: "mainland-tv",
    name: "国产剧",
    summary: "剧集 · 中国大陆 · 国产剧",
    mediaTypes: ["tv"],
    conditions: { countries: ["CN"] },
    priority: 100,
    path: "国产剧",
  },
  {
    id: "mainland-animation",
    name: "国漫",
    summary: "剧集 · 中国大陆 · 动画 · 国漫",
    mediaTypes: ["tv"],
    conditions: { countries: ["CN"], genres: ["Animation"] },
    priority: 120,
    path: "国漫",
  },
  {
    id: "chinese-movie",
    name: "华语电影",
    summary: "电影 · 中国大陆/香港/台湾 · 华语电影",
    mediaTypes: ["movie"],
    conditions: { countries: ["CN", "HK", "TW"] },
    priority: 90,
    path: "华语电影",
  },
  {
    id: "documentary",
    name: "纪录片",
    summary: "电影与剧集 · 纪录片 · 纪录片",
    mediaTypes: ["movie", "tv"],
    conditions: { genres: ["Documentary"] },
    priority: 130,
    path: "纪录片",
  },
  {
    id: "western-tv",
    name: "欧美剧",
    summary: "剧集 · 美国/英国/法国 · 欧美剧",
    mediaTypes: ["tv"],
    conditions: { countries: ["US", "GB", "FR"] },
    priority: 70,
    path: "欧美剧",
  },
  {
    id: "jp-kr-tv",
    name: "日韩剧",
    summary: "剧集 · 日本/韩国 · 日韩剧",
    mediaTypes: ["tv"],
    conditions: { countries: ["JP", "KR"] },
    priority: 90,
    path: "日韩剧",
  },
  {
    id: "foreign-movie",
    name: "外语电影",
    summary: "电影 · 英语/日语/韩语/法语 · 外语电影",
    mediaTypes: ["movie"],
    conditions: { languages: ["en", "ja", "ko", "fr"] },
    priority: 50,
    path: "外语电影",
  },
];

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
  const customInput = useRef<HTMLInputElement>(null);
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
              data-compact={option.label.length <= 2 || undefined}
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
          <button
            type="button"
            className="mf-rules-chip"
            data-custom="true"
            data-selected="true"
            key={value}
            disabled={disabled}
            title={`点击移除：${value}`}
            aria-label={`移除${label} ${value}`}
            onClick={() => {
              toggle(value, false);
              customInput.current?.focus({ preventScroll: true });
            }}
          >
            <span className="mf-rules-chip-label">{value}</span>
          </button>
        ))}
      </div>
      {allowCustom ? (
        <div className="mf-rules-chip-add">
          <input
            ref={customInput}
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
function ClassificationRuleEditor({
  rule,
  disabled,
  issues,
  issuePrefix,
  onChange,
}: {
  readonly rule: RuleRow;
  readonly disabled: boolean;
  readonly issues: ReadonlyMap<string, string>;
  readonly issuePrefix: string;
  readonly onChange: (mutate: (rule: RuleRow) => RuleRow) => void;
}) {
  const pathId = useId();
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
      <div className="mf-rules-rule-grid">
        <label htmlFor={pathId}>
          相对路径
          <input
            id={pathId}
            value={relativePathText(resultOf(rule))}
            disabled={disabled}
            aria-invalid={issue("path") ? true : undefined}
            aria-describedby={issue("path") ? `${pathId}-error` : undefined}
            onChange={(event) => {
              const path = event.target.value;
              onChange((item) => ({ ...item, result: { path } }));
            }}
          />
        </label>
        {issue("path") ? (
          <p className="mf-rules-field-error" id={`${pathId}-error`}>
            {issue("path")}
          </p>
        ) : null}
      </div>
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
): RuleRow | null {
  const template = TEMPLATES.find((item) => item.id === presetId) ?? null;
  if (presetId !== "blank" && template === null) return null;
  const baseId = template?.id ?? `rule-${rules.length + 1}`;
  const id = makeUniqueRuleId(baseId, rules);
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
          path: [],
        },
      };
}

function cloneRule(rule: RuleRow): RuleRow {
  return JSON.parse(JSON.stringify(rule)) as RuleRow;
}

function ClassificationRules({
  values,
  issues,
  disabled,
  onChange,
  onSubdialogChange,
}: Omit<NestedProps, "authority"> & {
  readonly onSubdialogChange: (open: boolean) => void;
}) {
  const rules = readRules(values);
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
    onSubdialogChange(dialogOpen);
  }, [dialogOpen, onSubdialogChange]);

  const resultOf = (rule: RuleRow): Record<string, unknown> => {
    const result = rule.result;
    return result && typeof result === "object" && !Array.isArray(result)
      ? { ...(result as Record<string, unknown>) }
      : {};
  };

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
    const next = buildClassificationRule(nextPreset, rules);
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
      setDialogNotice(`已添加「${label}」，可继续添加。`);
      const nextCandidate = buildClassificationRule(preset, newRules);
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
    setDialogNotice(`已添加「${label}」。`);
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
  return (
    <div className="mf-rules-nested">
      <div className="mf-rules-nested-head">
        <span className="mf-rules-field-hint">共 {rules.length} 条</span>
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
        <p className="mf-rules-field-hint">至少添加一条规则并填写相对路径。</p>
      ) : (
        <div className="mf-rules-rules-wrap mf-classification-rule-list">
          <table
            className="mf-rules-table mf-rules-rules-table"
            role="table"
            aria-label="内部规则"
          >
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader" scope="col">
                  优先级
                </th>
                <th role="columnheader" scope="col">
                  名称 / ID
                </th>
                <th role="columnheader" scope="col">
                  匹配条件
                </th>
                <th role="columnheader" scope="col">
                  目标位置
                </th>
                <th role="columnheader" scope="col">
                  操作
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rules.map((rule, index) => (
                <Fragment key={index}>
                  <tr
                    role="row"
                    className="mf-classification-rule-row"
                    data-invalid={
                      ruleIssueCounts.has(index) ? "true" : undefined
                    }
                  >
                    <td role="cell" className="mf-classification-rule-priority">
                      {typeof rule.priority === "number" ? rule.priority : 0}
                    </td>
                    <td role="cell" className="mf-classification-rule-identity">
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
                    <td role="cell" className="mf-classification-rule-detail">
                      <span
                        className="mf-classification-cell-label"
                        aria-hidden="true"
                      >
                        匹配条件
                      </span>
                      <span>{conditionSummary(conditionsOfRule(rule))}</span>
                    </td>
                    <td role="cell" className="mf-classification-rule-detail">
                      <span
                        className="mf-classification-cell-label"
                        aria-hidden="true"
                      >
                        目标位置
                      </span>
                      <span className="mf-classification-path">
                        {relativePathText(resultOf(rule)) || "未填写"}
                      </span>
                    </td>
                    <td role="cell" className="mf-classification-rule-actions">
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
                    <tr role="row" className="mf-rules-inline-editor-row">
                      <td role="cell" colSpan={5}>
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
                            disabled={disabled}
                            issues={issues}
                            issuePrefix={`rules[${index}]`}
                            onChange={(mutate) => patch(index, mutate)}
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
        </div>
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
            className="mf-rules-subdialog mf-classification-add-dialog"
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
                  建议相对路径 {selectedTemplate.path}
                </p>
              ) : null}
              <ClassificationRuleEditor
                rule={candidate}
                disabled={disabled}
                issues={noIssues}
                issuePrefix=""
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
                    这条规则尚未添加。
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
      <Section key="attachments" title="附件处理" step={3}>
        {flag("attachments", "enabled", "同时整理匹配附件")}
        {flag("attachments", "subtitles", "保留字幕")}
        {flag("attachments", "nfo", "保留 NFO")}
        {flag("attachments", "artwork", "保留海报和背景图")}
        {flag("attachments", "trailers", "保留预告片")}
        {flag("attachments", "otherSameStem", "保留同名其他文件")}
      </Section>
      <Section key="cleanup" title="重复检测与清理" step={4}>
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

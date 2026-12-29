import { useId, useRef, useState } from "react";
import {
  CONDITION_LABELS,
  COUNTRY_OPTIONS,
  GENRE_OPTIONS,
  LANGUAGE_OPTIONS,
  MEDIA_TYPE_OPTIONS,
  type ChipOption,
} from "./classification-condition-options";
import {
  conditionsOfRule,
  relativePathText,
  resultOfRule,
  type RuleRow,
} from "./classification-rule-draft";
import { listOf } from "./rules-policy-form-fields";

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

export function ClassificationRuleEditor({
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
  const result = resultOfRule(rule);
  const grouped = result.groupByCatalogPrefix === true;
  const issue = (field: string): string | undefined =>
    issuePrefix === "" ? undefined : issues.get(`${issuePrefix}.${field}`);
  const conditionIssue = (field: string) => issue(`conditions.${field}`);
  const updateCondition = (
    field: string,
    value: unknown,
    mutate: (conditions: Record<string, unknown>) => Record<string, unknown> = (
      conditions,
    ) => ({ ...conditions, [field]: value }),
  ) =>
    onChange((item) => ({
      ...item,
      conditions: mutate(conditionsOfRule(item)),
    }));
  return (
    <>
      <div className="mf-classification-rule-basics">
        <h4 className="mf-rules-subhead">基本信息</h4>
        <label className="mf-rules-switch mf-unified-enable">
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
        <label className="mf-rules-field-full">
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
      </div>
      <h4 className="mf-rules-subhead">匹配条件</h4>
      <div className="mf-rules-chip-grid">
        <MultiValueChips
          label="媒体类型"
          tone="media"
          values={mediaTypesOf(conditionsOfRule(rule))}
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
          values={listOf(conditionsOfRule(rule).genres)}
          options={GENRE_OPTIONS}
          allowCustom
          disabled={disabled}
          error={conditionIssue("genres")}
          onChange={(next) => updateCondition("genres", next)}
        />
        <MultiValueChips
          label="国家 / 地区"
          tone="country"
          values={listOf(conditionsOfRule(rule).countries)}
          options={COUNTRY_OPTIONS}
          allowCustom
          disabled={disabled}
          error={conditionIssue("countries")}
          onChange={(next) => updateCondition("countries", next)}
        />
        <MultiValueChips
          label="语言"
          tone="language"
          values={listOf(conditionsOfRule(rule).languages)}
          options={LANGUAGE_OPTIONS}
          allowCustom
          disabled={disabled}
          error={conditionIssue("languages")}
          onChange={(next) => updateCondition("languages", next)}
        />
        <MultiValueChips
          label="关键词"
          tone="keyword"
          values={listOf(conditionsOfRule(rule).keywords)}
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
                typeof conditionsOfRule(rule)[field] === "number"
                  ? String(conditionsOfRule(rule)[field])
                  : ""
              }
              disabled={disabled}
              aria-invalid={conditionIssue(field) ? true : undefined}
              onChange={(event) =>
                onChange((item) => {
                  const conditions = conditionsOfRule(item);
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
            value={relativePathText(result)}
            disabled={disabled}
            aria-invalid={issue("path") ? true : undefined}
            aria-describedby={issue("path") ? `${pathId}-error` : undefined}
            onChange={(event) => {
              const path = event.target.value;
              onChange((item) => ({
                ...item,
                result: { ...resultOfRule(item), path },
              }));
            }}
          />
        </label>
        {issue("path") ? (
          <p className="mf-rules-field-error" id={`${pathId}-error`}>
            {issue("path")}
          </p>
        ) : null}
      </div>
      <label className="mf-rules-switch">
        <input
          type="checkbox"
          checked={grouped}
          disabled={disabled}
          aria-describedby={grouped ? `${pathId}-group-hint` : undefined}
          onChange={(event) => {
            const groupByCatalogPrefix = event.target.checked;
            onChange((item) => ({
              ...item,
              result: { ...resultOfRule(item), groupByCatalogPrefix },
            }));
          }}
        />
        <span>按番号前缀分组</span>
      </label>
      {grouped ? (
        <p className="mf-rules-field-hint" id={`${pathId}-group-hint`}>
          例如 ABC-123 归入 ABC，FC2-PPV-1234567 归入
          FC2。相对路径留空时，从媒体库根目录分组。
        </p>
      ) : null}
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

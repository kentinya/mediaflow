import { useState } from "react";
import type { RecognitionCondition } from "../../entities/rules/recognition-configuration";
import {
  CONDITION_FIELD_LABELS,
  LOGICAL_OPERATOR_LABELS,
  OPERATOR_LABELS,
} from "../../entities/rules/recognition-condition-labels";
import {
  RECOGNITION_REFERENCES,
  type RecognitionCandidate,
  type RecognitionEditorModel,
  type RecognitionMatchInput,
} from "../../entities/rules/recognition-editor";
import { Icon } from "../../shared/ui/Icons";
import { SectionTitle, conditionPreview } from "./RecognitionConfigurationRead";

const MULTIPLE = new Set([
  "in",
  "not_in",
  "between",
  "contains_any",
  "contains_all",
]);
const newCondition = (): RecognitionCondition => ({
  field: "filename",
  operator: "contains",
  value: "",
  caseSensitive: false,
});
const labelFor = (labels: Record<string, string>, value: string) =>
  labels[value] ?? value;

function ConditionEditor({
  condition,
  model,
  update,
  depth = 0,
}: {
  condition: RecognitionCondition;
  model: RecognitionEditorModel;
  update: (value: RecognitionCondition) => void;
  depth?: number;
}) {
  if ("field" in condition) {
    const field = model.conditionFields.find(
      (item) => item.field === condition.field,
    )!;
    const values = Array.isArray(condition.value)
      ? condition.value
      : [condition.value];
    const multiple = MULTIPLE.has(condition.operator);
    const defaultValue = field.numeric ? 0 : "";
    return (
      <div className="mf-rules-condition-builder">
        <div className="mf-rules-condition-row">
          <label>
            字段
            <select
              value={condition.field}
              onChange={(event) => {
                const next = model.conditionFields.find(
                  (item) => item.field === event.target.value,
                )!;
                const operator = next.operators.includes(condition.operator)
                  ? condition.operator
                  : next.operators[0]!;
                const value = next.numeric ? 0 : "";
                update({
                  ...condition,
                  field: next.field,
                  operator,
                  value:
                    operator === "between"
                      ? [value, value]
                      : MULTIPLE.has(operator)
                        ? [value]
                        : value,
                });
              }}
            >
              {model.conditionFields.map(({ field }) => (
                <option key={field} value={field}>
                  {labelFor(CONDITION_FIELD_LABELS, field)}
                </option>
              ))}
            </select>
          </label>
          <label>
            运算符
            <select
              value={condition.operator}
              onChange={(event) => {
                const operator = event.target.value;
                const first = values[0] ?? defaultValue;
                update({
                  ...condition,
                  operator,
                  value:
                    operator === "between"
                      ? [first, values[1] ?? first]
                      : MULTIPLE.has(operator)
                        ? values
                        : first,
                });
              }}
            >
              {field.operators.map((operator) => (
                <option key={operator} value={operator}>
                  {labelFor(OPERATOR_LABELS, operator)}
                </option>
              ))}
            </select>
          </label>
          <label className="mf-unified-check">
            <input
              type="checkbox"
              checked={condition.caseSensitive}
              onChange={(event) =>
                update({ ...condition, caseSensitive: event.target.checked })
              }
            />
            区分大小写
          </label>
        </div>
        <div className="mf-recognition-operands">
          {values.map((item, index) => (
            <div className="mf-rules-condition-row" key={index}>
              <label>
                {multiple ? `匹配值 ${index + 1}` : "匹配值"}
                <input
                  type={field.numeric ? "number" : "text"}
                  step={field.numeric ? "any" : undefined}
                  value={
                    typeof item === "number" && !Number.isFinite(item)
                      ? ""
                      : String(item ?? "")
                  }
                  onChange={(event) => {
                    const value = field.numeric
                      ? event.target.valueAsNumber
                      : event.target.value;
                    update({
                      ...condition,
                      value: multiple
                        ? values.map((old, at) => (at === index ? value : old))
                        : value,
                    });
                  }}
                />
              </label>
              {multiple &&
                condition.operator !== "between" &&
                values.length > 1 && (
                  <button
                    type="button"
                    className="mf-rules-condition-remove"
                    onClick={() =>
                      update({
                        ...condition,
                        value: values.filter((_, at) => at !== index),
                      })
                    }
                  >
                    移除此值
                  </button>
                )}
            </div>
          ))}
          {multiple && condition.operator !== "between" && (
            <button
              type="button"
              className="mf-rules-condition-add"
              onClick={() =>
                update({ ...condition, value: [...values, defaultValue] })
              }
            >
              添加匹配值
            </button>
          )}
        </div>
      </div>
    );
  }

  const { operator, children } = condition;
  return (
    <div className="mf-rules-condition-builder">
      <div className="mf-rules-condition-row">
        <label>
          条件关系
          <select
            value={operator}
            onChange={(event) => {
              const next = event.target.value as typeof operator;
              update({
                operator: next,
                children:
                  next === "always"
                    ? []
                    : next === "not"
                      ? [children[0] ?? newCondition()]
                      : children,
              });
            }}
          >
            {model.logicalOperators
              .filter((item) => depth < 16 || item === "always")
              .map((item) => (
                <option key={item} value={item}>
                  {labelFor(LOGICAL_OPERATOR_LABELS, item)}
                </option>
              ))}
          </select>
        </label>
        {operator !== "always" && operator !== "not" && depth < 16 && (
          <>
            <button
              type="button"
              className="mf-rules-condition-add"
              onClick={() =>
                update({
                  ...condition,
                  children: [...children, newCondition()],
                })
              }
            >
              添加条件
            </button>
            {depth < 15 && (
              <button
                type="button"
                className="mf-rules-condition-add"
                onClick={() =>
                  update({
                    ...condition,
                    children: [...children, { operator: "and", children: [] }],
                  })
                }
              >
                添加子组
              </button>
            )}
          </>
        )}
      </div>
      {children.length > 0 && (
        <div className="mf-rules-condition-children">
          {children.map((child, index) => (
            <div className="mf-rules-condition-child" key={index}>
              <ConditionEditor
                condition={child}
                model={model}
                depth={depth + 1}
                update={(value) =>
                  update({
                    ...condition,
                    children: children.map((old, at) =>
                      at === index ? value : old,
                    ),
                  })
                }
              />
              {operator !== "not" && (
                <button
                  type="button"
                  className="mf-rules-condition-remove"
                  onClick={() =>
                    update({
                      ...condition,
                      children: children.filter((_, at) => at !== index),
                    })
                  }
                >
                  移除此条件
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function RecognitionConfigurationForm({
  value,
  model,
  editing,
  disabled,
  onChange,
  fieldErrors = {},
  onFieldBlur,
}: {
  value: RecognitionCandidate;
  model: RecognitionEditorModel;
  editing: boolean;
  disabled: boolean;
  onChange: (value: RecognitionCandidate, field?: string) => void;
  fieldErrors?: Readonly<Record<string, string>>;
  onFieldBlur?: (field: string) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const patch = (fields: Partial<RecognitionCandidate>) =>
    onChange({ ...value, ...fields });
  const patchMatch = (id: string, fields: Partial<RecognitionMatchInput>) =>
    patch({
      matches: value.matches.map((match) =>
        match.id === id ? { ...match, ...fields } : match,
      ),
    });
  const move = (index: number, destination: number) => {
    const matches = [...value.matches];
    const [match] = matches.splice(index, 1);
    matches.splice(destination, 0, match!);
    patch({ matches });
  };
  const addMatch = () => {
    let number = value.matches.length + 1;
    while (value.matches.some(({ id }) => id === `group-${number}`))
      number += 1;
    const id = `group-${number}`;
    patch({
      matches: [
        ...value.matches,
        {
          id,
          condition: { operator: "and", children: [] },
          enabled: true,
          priority: 0,
          score: 0,
          stopOnMatch: false,
        },
      ],
    });
    setExpanded(id);
  };
  const reference = ([
    field,
    label,
    icon,
  ]: (typeof RECOGNITION_REFERENCES)[number]) => (
    <label key={field}>
      <span className="mf-unified-policy-label">
        <Icon name={icon} />
        {label}
      </span>
      <select
        value={value[field] ?? ""}
        onChange={(event) => patch({ [field]: event.target.value || null })}
      >
        <option value="">未选择</option>
        {model.referencesByField[field].map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
            {option.enabled ? "" : "（已停用）"}
          </option>
        ))}
      </select>
    </label>
  );
  const library = model.referencesByField.mediaLibraryId.find(
    (item) => item.id === value.mediaLibraryId,
  );
  return (
    <fieldset
      className="mf-unified-fields mf-recognition-form mf-recognition-editor-fields"
      disabled={disabled}
    >
      <section className="mf-unified-section">
        <div className="mf-unified-section-head">
          <SectionTitle step="01" title="基本信息" />
          <label className="mf-rules-switch mf-unified-enable">
            <input
              type="checkbox"
              checked={value.enabled}
              onChange={(event) => patch({ enabled: event.target.checked })}
            />
            启用配置
          </label>
        </div>
        <fieldset className="mf-unified-grid">
          <label>
            名称
            <input
              id="recognition-configuration-name"
              value={value.name}
              placeholder="例如：季集识别"
              aria-required="true"
              aria-invalid={fieldErrors.name ? true : undefined}
              maxLength={1024}
              onBlur={() => onFieldBlur?.("name")}
              onChange={(event) =>
                onChange({ ...value, name: event.target.value }, "name")
              }
            />
            {fieldErrors.name && (
              <p className="mf-rules-field-error" role="alert">
                {fieldErrors.name}
              </p>
            )}
          </label>
          <label>
            ID
            <input
              id="recognition-configuration-id"
              value={value.id}
              placeholder="例如：season-probe"
              aria-required="true"
              aria-invalid={fieldErrors.id ? true : undefined}
              disabled={editing}
              className="mf-unified-object-id"
              maxLength={128}
              onBlur={() => onFieldBlur?.("id")}
              onChange={(event) =>
                onChange({ ...value, id: event.target.value }, "id")
              }
            />
            {fieldErrors.id && (
              <p className="mf-rules-field-error" role="alert">
                {fieldErrors.id}
              </p>
            )}
          </label>
        </fieldset>
        <details className="mf-unified-description">
          <summary>描述（选填）</summary>
          <textarea
            aria-label="描述"
            value={value.description}
            rows={2}
            maxLength={2048}
            onChange={(event) => patch({ description: event.target.value })}
          />
        </details>
      </section>
      <section className="mf-unified-section">
        <div className="mf-unified-section-head">
          <SectionTitle
            step="02"
            title="匹配条件"
            note="任一条件组命中，都识别为当前配置。"
          />
          <button
            type="button"
            className="mf-button mf-button-secondary mf-recognition-add-group"
            onClick={addMatch}
          >
            <span aria-hidden="true">＋</span> 添加条件组
          </button>
        </div>
        {value.matches.length === 0 ? (
          <div className="mf-unified-empty">
            <Icon name="search-rule" />
            <p>还没有条件组。未添加时，不参与自动识别。</p>
          </div>
        ) : (
          <div className="mf-unified-match-list mf-recognition-match-list">
            {value.matches.map((match, index) => {
              const open = expanded === match.id;
              const contentId = `recognition-match-${index}`;
              return (
                <div className="mf-unified-entry" key={match.id}>
                  <div className="mf-unified-entry-head">
                    <button
                      type="button"
                      className="mf-unified-rule-toggle"
                      aria-expanded={open}
                      aria-controls={contentId}
                      onClick={() => setExpanded(open ? null : match.id)}
                    >
                      <strong>条件组 {index + 1}</strong>
                      {!match.enabled && (
                        <span className="mf-unified-match-disabled">
                          不参与匹配
                        </span>
                      )}
                      {!open && (
                        <span className="mf-unified-match-summary">
                          {conditionPreview(match.condition)}
                        </span>
                      )}
                    </button>
                    <div className="mf-recognition-order">
                      <button
                        type="button"
                        className="mf-button mf-button-secondary"
                        aria-label={`上移条件组 ${index + 1}`}
                        disabled={index === 0}
                        onClick={() => move(index, index - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="mf-button mf-button-secondary"
                        aria-label={`下移条件组 ${index + 1}`}
                        disabled={index === value.matches.length - 1}
                        onClick={() => move(index, index + 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="mf-button mf-button-secondary"
                        aria-label={`移除条件组 ${index + 1}`}
                        onClick={() =>
                          patch({
                            matches: value.matches.filter(
                              (item) => item !== match,
                            ),
                          })
                        }
                      >
                        移除
                      </button>
                    </div>
                  </div>
                  <div
                    className="mf-unified-match-editor"
                    id={contentId}
                    hidden={!open}
                  >
                    <div className="mf-recognition-root-condition">
                      <ConditionEditor
                        condition={match.condition}
                        model={model}
                        update={(condition) =>
                          patchMatch(match.id, { condition })
                        }
                      />
                    </div>
                    <details className="mf-recognition-match-settings" open>
                      <summary>匹配设置</summary>
                      <fieldset className="mf-unified-grid">
                        <label>
                          优先级
                          <input
                            type="number"
                            step={1}
                            value={
                              Number.isFinite(match.priority)
                                ? match.priority
                                : ""
                            }
                            onChange={(event) =>
                              patchMatch(match.id, {
                                priority: event.target.valueAsNumber,
                              })
                            }
                          />
                        </label>
                        <label>
                          得分
                          <input
                            type="number"
                            step="any"
                            value={
                              Number.isFinite(match.score) ? match.score : ""
                            }
                            onChange={(event) =>
                              patchMatch(match.id, {
                                score: event.target.valueAsNumber,
                              })
                            }
                          />
                        </label>
                        <label className="mf-unified-check">
                          <input
                            type="checkbox"
                            checked={match.stopOnMatch}
                            onChange={(event) =>
                              patchMatch(match.id, {
                                stopOnMatch: event.target.checked,
                              })
                            }
                          />
                          命中后停止
                        </label>
                        <label className="mf-unified-check">
                          <input
                            type="checkbox"
                            checked={match.enabled}
                            onChange={(event) =>
                              patchMatch(match.id, {
                                enabled: event.target.checked,
                              })
                            }
                          />
                          参与匹配
                        </label>
                      </fieldset>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section className="mf-unified-section">
        <div className="mf-unified-section-head">
          <SectionTitle
            step="03"
            title="命中后使用"
            note="启用前须选齐四项策略。"
          />
        </div>
        <fieldset className="mf-unified-grid mf-recognition-policy-grid">
          {RECOGNITION_REFERENCES.slice(0, 4).map(reference)}
        </fieldset>
      </section>
      <section className="mf-unified-section">
        <div className="mf-unified-section-head">
          <SectionTitle step="04" title="整理目标" />
        </div>
        <fieldset className="mf-unified-grid">
          {reference(RECOGNITION_REFERENCES[4])}
        </fieldset>
        <p className="mf-unified-destination-note">
          {library
            ? `库根目录由媒体库设置：${library.rootPath || "存储根目录"}`
            : "库根目录由媒体库设置。"}
        </p>
        <p className="mf-unified-destination-note">
          最终位置 = 媒体库根目录 + 分类相对路径 + 命名结果。
        </p>
      </section>
    </fieldset>
  );
}

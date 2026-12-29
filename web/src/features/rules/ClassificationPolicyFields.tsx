import { Fragment, useEffect, useRef, useState } from "react";
import { ClassificationRuleEditor } from "./ClassificationRuleEditor";
import {
  CATALOG_MATCH_LABEL,
  classificationModeLabel,
  cloneRule,
  conditionsOfRule,
  conditionSummary,
  readRules,
  relativePathText,
  resultOfRule,
  type RuleRow,
} from "./classification-rule-draft";
import {
  RuleFormSection,
  policyFormFields,
  type PolicyFormProps,
} from "./rules-policy-form-fields";
import { useClassificationRuleAddDialog } from "./use-classification-rule-add-dialog";

interface ClassificationFormActions {
  readonly onSubdialogChange: (open: boolean) => void;
  readonly onDraftRuleAdded: (name: string) => void;
}

export function ClassificationPolicyFields(
  props: PolicyFormProps & ClassificationFormActions,
) {
  const {
    values,
    issues,
    disabled,
    onChange,
    onSubdialogChange,
    onDraftRuleAdded,
  } = props;
  const { text, number, enableSwitch, enabledHint, requiredHint } =
    policyFormFields(props);
  return (
    <>
      <RuleFormSection
        key="basic"
        title="基本信息"
        step={1}
        action={enableSwitch()}
      >
        {text("name", requiredHint("name"), true)}
        {text("id", requiredHint("id"), true)}
        {text("description", requiredHint("description"), false, true)}
        {enabledHint}
      </RuleFormSection>
      <RuleFormSection key="rules" title="分类规则列表" step={2}>
        {number("priority", -1000000, 1000000, "策略之间的解析顺序参考")}
        <div className="mf-rules-field-full">
          <ClassificationRules
            values={values}
            issues={issues}
            disabled={disabled}
            onChange={onChange}
            onSubdialogChange={onSubdialogChange}
            onDraftRuleAdded={onDraftRuleAdded}
          />
        </div>
      </RuleFormSection>
    </>
  );
}

function ClassificationRules({
  values,
  issues,
  disabled,
  onChange,
  onSubdialogChange,
  onDraftRuleAdded,
}: Pick<PolicyFormProps, "values" | "issues" | "disabled" | "onChange"> &
  ClassificationFormActions) {
  const rules = readRules(values);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  // A refused Save must point at the exact rule that owns the retained error,
  // so opening the correction route also carries focus into that inline editor.
  const [focusRequest, setFocusRequest] = useState(0);
  const pendingFocus = useRef(false);
  const ruleEditorRef = useRef<HTMLDivElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const [openBaseline, setOpenBaseline] = useState<RuleRow | null>(null);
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

  const { openAddDialog, addDialog } = useClassificationRuleAddDialog({
    rules,
    disabled,
    addButtonRef,
    write,
    onSubdialogChange,
    onDraftRuleAdded,
  });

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
        'input[type="radio"]:checked:not([disabled])',
      );
    (control ?? editor).focus();
  }, [focusRequest]);

  const openRule = openIndex !== null ? rules[openIndex] : undefined;
  return (
    <div className="mf-rules-nested">
      <div className="mf-rules-nested-head">
        <span className="mf-rules-field-hint">共 {rules.length} 条</span>
        <button
          type="button"
          className="mf-button mf-rules-inner-add"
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
        <p className="mf-rules-field-hint">至少添加一条规则，选择归档方式。</p>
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
                  归档目录
                </th>
                <th role="columnheader" scope="col">
                  操作
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {rules.map((rule, index) => {
                const result = resultOfRule(rule);
                const grouped = result.groupByCatalogPrefix === true;
                const path = relativePathText(result);
                const additional = conditionSummary(
                  conditionsOfRule(rule),
                  grouped ? "" : "无条件（默认匹配）",
                );
                return (
                  <Fragment key={index}>
                    <tr
                      role="row"
                      className="mf-classification-rule-row"
                      data-invalid={
                        ruleIssueCounts.has(index) ? "true" : undefined
                      }
                    >
                      <td
                        role="cell"
                        className="mf-classification-rule-priority"
                      >
                        <span
                          className="mf-classification-cell-label"
                          aria-hidden="true"
                        >
                          优先级{" "}
                        </span>
                        {typeof rule.priority === "number" ? rule.priority : 0}
                      </td>
                      <td
                        role="cell"
                        className="mf-classification-rule-identity"
                      >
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
                        <small className="mf-classification-row-secondary">
                          {rule.enabled !== false ? "已启用" : "已停用"}
                        </small>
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
                        <div>
                          {grouped && <span>{CATALOG_MATCH_LABEL}</span>}
                          {additional && (
                            <span
                              className={
                                grouped
                                  ? "mf-classification-row-secondary"
                                  : undefined
                              }
                            >
                              {additional}
                            </span>
                          )}
                        </div>
                      </td>
                      <td role="cell" className="mf-classification-rule-detail">
                        <span
                          className="mf-classification-cell-label"
                          aria-hidden="true"
                        >
                          归档目录
                        </span>
                        <div>
                          <span>{classificationModeLabel(grouped)}</span>
                          <small className="mf-classification-row-secondary mf-classification-path">
                            {grouped
                              ? [path, "番号前缀"].filter(Boolean).join("/")
                              : path || "未填写"}
                          </small>
                        </div>
                      </td>
                      <td
                        role="cell"
                        className="mf-classification-rule-actions"
                      >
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
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {addDialog}
    </div>
  );
}

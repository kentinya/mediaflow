import {
  RULE_FAMILY_LABELS as LABELS,
  type RuleInventoryItem,
  type RulesPolicyFamily,
  type RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import type { RecognitionConfigurationRow } from "../../entities/rules/recognition-configuration";
import type { RecognitionEntry } from "../../entities/rules/recognition-editor";
import type { RuleFormFamily } from "../../entities/rules/rules-form";
import { rowHighlightClass } from "../../shared/ui/inventory-row-feedback";
import { RulesInventoryEmpty } from "./RulesInventoryEmpty";
import type { RulePolicyAction } from "./rules-policy-session";

export function PolicyInventory({
  family,
  items,
  model,
  canManage,
  highlightedId,
  onAdd,
  onCopy,
  onEdit,
  onLifecycle,
}: {
  readonly family: RulesPolicyFamily;
  readonly items: readonly RuleInventoryItem[];
  readonly model: RulesWorkspaceModel;
  readonly canManage: boolean;
  readonly highlightedId: string | null;
  readonly onAdd: (family: RuleFormFamily, focusEntry?: string) => void;
  readonly onCopy: (family: RuleFormFamily, objectId: string) => void;
  readonly onEdit: (family: RuleFormFamily, objectId: string) => void;
  readonly onLifecycle: (action: RulePolicyAction) => void;
}) {
  const actions = model.actions[family];
  const authored = actions.create && actions.edit;
  const showState = family !== "organizePolicies";
  if (items.length === 0) {
    return (
      <RulesInventoryEmpty
        label={LABELS[family]}
        listEntry="add:empty"
        onAdd={
          authored && canManage ? () => onAdd(family, "add:empty") : undefined
        }
      />
    );
  }
  return (
    <ul
      className="mf-workspace-card-list mf-workspace-list-surface"
      aria-label={`${LABELS[family]}清单`}
    >
      {items.map((item) => (
        <li
          key={item.id}
          aria-label={`${item.name} · ${item.id}`}
          data-rule-row={item.id}
          className={rowHighlightClass(
            "mf-workspace-card-row",
            item.id === highlightedId,
          )}
          data-updated={item.id === highlightedId ? "true" : undefined}
        >
          <div className="mf-workspace-card-identity">
            <h3 title={item.name}>{item.name}</h3>
            <code title={`ID ${item.id}`}>{item.id}</code>
          </div>
          {showState && (
            <span
              className={item.enabled ? "mf-rule-enabled" : "mf-rule-disabled"}
            >
              {item.enabled ? "已启用" : "已停用"}
            </span>
          )}
          <div className="mf-rules-actions mf-workspace-card-actions">
            {canManage && authored ? (
              <button
                type="button"
                data-edit-entry={item.id}
                data-rules-list-entry={`edit:${item.id}`}
                onClick={() => onEdit(family, item.id)}
              >
                编辑
              </button>
            ) : null}
            {canManage && actions.copy ? (
              <button
                type="button"
                data-rules-list-entry={`copy:${item.id}`}
                onClick={() => onCopy(family, item.id)}
              >
                复制
              </button>
            ) : null}
            {canManage && actions.toggle ? (
              <button
                type="button"
                id={`rules-toggle:${item.id}`}
                data-rules-list-entry={`toggle:${item.id}`}
                onClick={() =>
                  onLifecycle({
                    mode: item.enabled ? "disable" : "enable",
                    family,
                    objectId: item.id,
                    rowName: item.name,
                  })
                }
              >
                {item.enabled ? "停用" : "启用"}
              </button>
            ) : null}
            {canManage && actions.remove ? (
              <button
                type="button"
                data-rules-list-entry={`remove:${item.id}`}
                onClick={() =>
                  onLifecycle({
                    mode: "remove",
                    family,
                    objectId: item.id,
                    rowName: item.name,
                  })
                }
              >
                移除
              </button>
            ) : null}
            {!canManage ? <small>只读</small> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function RecognitionInventory({
  rows,
  canManage,
  highlightedId,
  onView,
  onAction,
}: {
  readonly rows: readonly RecognitionConfigurationRow[];
  readonly canManage: boolean;
  readonly highlightedId: string | null;
  readonly onView: (id: string) => void;
  readonly onAction?: (entry: RecognitionEntry) => void;
}) {
  if (rows.length === 0) {
    return (
      <RulesInventoryEmpty
        label="识别配置"
        listEntry="add:empty"
        onAdd={onAction ? () => onAction({ action: "create" }) : undefined}
      />
    );
  }
  return (
    <ul
      className="mf-workspace-card-list mf-workspace-list-surface"
      aria-label="识别配置清单"
    >
      {rows.map((item) => (
        <li
          className={rowHighlightClass(
            "mf-workspace-card-row",
            item.id === highlightedId,
          )}
          key={item.id}
          data-rule-row={item.id}
          data-updated={item.id === highlightedId ? "true" : undefined}
        >
          <div className="mf-workspace-card-identity">
            <h3 title={item.name}>{item.name}</h3>
            <code title={item.id}>{item.id}</code>
          </div>
          <span
            className={item.enabled ? "mf-rule-enabled" : "mf-rule-disabled"}
          >
            {item.enabled ? "已启用" : "已停用"}
          </span>
          <div className="mf-rules-actions mf-workspace-card-actions">
            <button
              type="button"
              aria-label={`查看 ${item.name} · ${item.id}`}
              data-rules-list-entry={`view:${item.id}`}
              onClick={() => onView(item.id)}
            >
              查看
            </button>
            {canManage &&
              onAction &&
              (
                [
                  ["edit", "编辑"],
                  ["copy", "复制"],
                  [
                    item.enabled ? "disable" : "enable",
                    item.enabled ? "停用" : "启用",
                  ],
                  ["remove", "移除"],
                ] as const
              ).map(([action, label]) => (
                <button
                  key={
                    action === "disable" || action === "enable"
                      ? "toggle"
                      : action
                  }
                  type="button"
                  data-rules-list-entry={`${action === "disable" || action === "enable" ? "toggle" : action}:${item.id}`}
                  aria-label={`${label} ${item.name} · ${item.id}`}
                  onClick={() =>
                    onAction(
                      action === "edit" || action === "copy"
                        ? { action, id: item.id }
                        : { action, id: item.id, rowName: item.name },
                    )
                  }
                >
                  {label}
                </button>
              ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

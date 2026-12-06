import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
  useSearch,
} from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { authStore } from "../../shared/api/auth-store";
import {
  useAuthAccount,
  useAuthGeneration,
  useAuthToken,
  useRejected,
} from "../../shared/api/auth-context";
import {
  fetchRuleActiveAuthority,
  fetchRuleImpact,
  fetchRulesInventory,
  reconcileRecognitionCommand,
  removeRuleObject,
  RulesWorkspaceApiError,
  setRuleObjectEnabled,
  type RulesCommandResult,
} from "../../shared/api/api-client";
import { ApiReadError } from "../../shared/api/api-errors";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { AuthStateBanner } from "../../shared/auth/AuthStateBanner";
import { ModalCardShell, useModalLayer } from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  isRulesPolicyFamily,
  RULES_POLICY_FAMILIES,
  RULE_FAMILY_CARD_DESCRIPTIONS,
  RULE_FAMILY_DEPENDENCY_GUIDANCE,
  RULE_FAMILY_INVENTORY_DESCRIPTIONS,
  RULE_FAMILY_LABELS as LABELS,
  RULES_WORKSPACE_TITLE,
  type RuleFamily,
  type RuleInventoryItem,
  type RulesWorkspaceModel,
  type RulesPolicyFamily,
} from "../../entities/rules/rules-workspace";
import {
  RULE_FORM_FAMILIES,
  ruleFailureCopy,
  ruleImpactFailureCopy,
  type RuleFormFamily,
} from "../../entities/rules/rules-form";
import {
  RecognitionConfigurationInventory,
  RecognitionConfigurationView,
} from "./RecognitionConfigurationRead";
import { readRecognitionViewId } from "../../entities/rules/recognition-configuration";
import {
  RECOGNITION_ACTION_LABELS,
  type RecognitionEntry,
} from "../../entities/rules/recognition-editor";
import {
  RecognitionConfigurationCard,
  type RecognitionNotice,
} from "./RecognitionConfigurationCard";
import {
  claimRefreshReads,
  clearRecognitionLoginRecovery,
  isRecognitionPending,
  isRecognitionPendingFromPreviousPage,
  recognitionLoginRecovery,
} from "./recognition-command-feedback";
import { readRecognitionInventoryCache } from "./recognition-inventory-cache";
import { createPortal } from "react-dom";
import { RulesObjectCard } from "./RulesObjectCard";
import { usePrincipalIdentity } from "../operations/principal-identity-query";
import {
  beginSectionNavigation,
  clearRulesList,
  endSectionNavigation,
  peekRulesList,
  readRulesDialogSession,
  rememberRulesList,
  rulesCardSubject,
  rulesDialogSearch,
  type RulesCardSession,
} from "./rules-card-session";
import { hasRuleDraft } from "./rules-workspace-labels";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { useReadReveal } from "../../shared/ui/read-reveal";

declare module "@tanstack/history" {
  interface HistoryState {
    rulesViewOpenedFromList?: boolean;
  }
}

type Section = "recognition" | RulesPolicyFamily;

const FORM_FAMILY_SET: ReadonlySet<string> = new Set(RULE_FORM_FAMILIES);

function isFormFamily(
  family: RuleFamily,
): family is RuleFamily & RuleFormFamily {
  return FORM_FAMILY_SET.has(family);
}

export function readRulesSection(
  search: Record<string, unknown> | null | undefined,
): Section {
  const value = search?.["section"];
  return isRulesPolicyFamily(value) ? value : "recognition";
}

export function rulesSectionSearch(
  section: Section,
): Record<string, string> | undefined {
  return section === "recognition" ? undefined : { section };
}

const SECTIONS = ["recognition", ...RULES_POLICY_FAMILIES] as const;
const RECOGNITION_LABEL = "识别配置";
const SECTION_ICONS: Readonly<
  Record<Section, Parameters<typeof Icon>[0]["name"]>
> = {
  recognition: "search-type",
  metadataPolicies: "database",
  namingPolicies: "cloud",
  classificationPolicies: "network",
  organizePolicies: "action",
};

function FamilyNavigation({
  section,
  onSelect,
}: {
  readonly section: Section;
  readonly onSelect: (next: Section) => void;
}) {
  return (
    <nav className="mf-rules-nav mf-rules-five-sections" aria-label="规则分类">
      {SECTIONS.map((family) => {
        const recognition = family === "recognition";
        const label = recognition ? RECOGNITION_LABEL : LABELS[family];
        return (
          <button
            key={family}
            type="button"
            className={`mf-rules-card${section === family ? " is-active" : ""}`}
            aria-label={label}
            aria-describedby={`mf-rules-card-${family}-desc`}
            aria-current={section === family ? "page" : undefined}
            onClick={() => onSelect(family)}
          >
            <Icon name={SECTION_ICONS[family]} />
            <span className="mf-rules-card-name">{label}</span>
            <small id={`mf-rules-card-${family}-desc`}>
              {recognition
                ? "匹配与目标"
                : RULE_FAMILY_CARD_DESCRIPTIONS[family]}
            </small>
          </button>
        );
      })}
    </nav>
  );
}

function Availability({ model }: { readonly model: RulesWorkspaceModel }) {
  if (model.available) return null;
  const noActive = model.reason === "no_active";
  return (
    <section className="mf-rules-state" aria-live="polite">
      <h2>
        {noActive
          ? "尚无 Active 配置"
          : model.reason === "malformed"
            ? "Active 配置无法读取"
            : "规则清单暂不可用"}
      </h2>
      <p>
        {noActive
          ? "默认配置尚未发布，请查看配置状态。"
          : "未更改配置。请在系统设置中查看状态。"}
      </p>
      <Link to="/configuration">前往系统设置查看配置状态</Link>
    </section>
  );
}

interface PendingListCommand {
  readonly kind: "toggle" | "remove";
  readonly family: RuleFormFamily;
  readonly objectId: string;
  readonly objectName: string;
  readonly enabled?: boolean;
  readonly impact?: {
    readonly total: number;
    readonly removalBlocked: boolean;
    readonly items: readonly {
      readonly section: string;
      readonly id: string;
      readonly label: string;
    }[];
  };
  readonly loadingImpact?: boolean;
  /**
   * The impact read itself failed (stale inventory after a concurrent
   * removal, a denied permission, a transport failure, …). This is distinct
   * from a successful zero-reference read: no reference evidence exists, so
   * deletion stays unavailable and the recovery path is an explicit refresh
   * or reread, never a fabricated reference claim.
   */
  readonly impactFailed?: string;
  /** An unknown list command is reconciled by reading the current inventory. */
  readonly uncertain?: boolean;
}

/**
 * The centered removal confirmation shared by the policy inventories.
 *
 * Removal is a destructive configuration command, so the card first reads the
 * actual reference impact and only offers the danger action after a successful
 * zero-reference result. A failed read, a still-referenced object, a rejected
 * command and an unknown transport outcome each keep their own truthful state;
 * none of them turns into invented reference evidence or an automatic replay.
 */
function RemoveObjectCard({
  pending,
  busy,
  failure,
  onCancel,
  onConfirm,
  onReread,
  onVerify,
}: {
  readonly pending: PendingListCommand;
  readonly busy: boolean;
  readonly failure: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onReread: () => void;
  readonly onVerify: () => void;
}) {
  const layer = useModalLayer({
    onEscape: () => {
      if (!busy) onCancel();
    },
    escapeDisabled: () => busy,
    fallbackFocus: () =>
      document.querySelector<HTMLElement>('[data-rules-list-entry="add"]') ??
      document.getElementById("rules-family-title"),
  });
  const impact = pending.impact;
  const ready =
    failure === null &&
    !pending.uncertain &&
    pending.impactFailed === undefined &&
    pending.loadingImpact !== true &&
    impact !== undefined &&
    !impact.removalBlocked;
  const canReread =
    !pending.uncertain &&
    pending.loadingImpact !== true &&
    (failure !== null ||
      pending.impactFailed !== undefined ||
      impact?.removalBlocked === true);

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={false}
      busy={busy}
      title={`移除${LABELS[pending.family]}`}
      titleId="mf-rules-remove-title"
      description={`${pending.objectName} · ${pending.objectId}`}
      closeLabel="关闭移除确认"
      closeDisabled={busy}
      onRequestClose={onCancel}
      size="detail"
      cardClassName="mf-rules-remove-card"
      bodyClassName="mf-modal-body-scroll"
      footer={
        <>
          {canReread ? (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onReread}
              disabled={busy}
            >
              重新读取引用影响
            </button>
          ) : null}
          {pending.uncertain ? (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onVerify}
              disabled={busy}
            >
              {busy ? "正在核对当前清单..." : "读取当前清单核对结果"}
            </button>
          ) : null}
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onCancel}
            disabled={busy}
          >
            取消
          </button>
          {ready ? (
            <button
              type="button"
              className="mf-button mf-button-danger"
              onClick={onConfirm}
              disabled={busy}
              aria-busy={busy}
            >
              {busy ? "移除中…" : "确认移除"}
            </button>
          ) : null}
        </>
      }
    >
      {failure !== null ? (
        <p className="mf-rules-save-failure" role="alert">
          {failure}
        </p>
      ) : pending.loadingImpact ? (
        <p role="status">正在读取该对象的真实引用影响...</p>
      ) : pending.uncertain ? (
        <p>
          移除结果尚未确认，系统不会自动重放。请先读取当前清单，核对这个对象是否仍在当前
          Active，再决定下一步。
        </p>
      ) : pending.impactFailed !== undefined ? (
        <p role="alert">
          无法读取该对象的引用影响：{pending.impactFailed}
          清单可能已过期（例如该对象已被其他管理员移除），本次未做任何修改。请重新读取引用影响，再决定是否移除。
        </p>
      ) : impact?.removalBlocked ? (
        <>
          <p role="alert">
            该对象仍被 {impact.total} 处引用，不能移除；必须先处理：
            {impact.items
              .map((item) => `${item.label || item.id} (${item.section})`)
              .join("、") || "见服务端引用证据"}
            。
          </p>
          <p>
            引用影响来自当前 Active
            的只读读取；本次没有发送移除命令。处理依赖后，可重新读取引用影响。
          </p>
        </>
      ) : impact !== undefined ? (
        <p>
          确认移除 {pending.objectName}（ID {pending.objectId}
          ）？当前没有任何引用；这会发布不含该对象的新
          Active，媒体文件不受影响。
        </p>
      ) : null}
    </ModalCardShell>
  );
}

function DisableObjectCard({
  pending,
  busy,
  verifying,
  failure,
  onCancel,
  onConfirm,
  onVerify,
}: {
  readonly pending: PendingListCommand;
  readonly busy: boolean;
  readonly verifying: boolean;
  readonly failure: string | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onVerify: () => void;
}) {
  const layer = useModalLayer({
    onEscape: () => {
      if (!busy) onCancel();
    },
    escapeDisabled: () => busy,
    fallbackFocus: () =>
      document.querySelector<HTMLElement>('[data-rules-list-entry="add"]') ??
      document.getElementById("rules-family-title"),
  });

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={false}
      busy={busy}
      title={`停用${LABELS[pending.family]}`}
      titleId="mf-rules-disable-title"
      description={`${pending.objectName} · ${pending.objectId}`}
      closeLabel="关闭停用确认"
      closeDisabled={busy}
      onRequestClose={onCancel}
      size="detail"
      cardClassName="mf-rules-remove-card"
      bodyClassName="mf-modal-body-scroll"
      footer={
        <>
          {pending.uncertain || failure !== null ? (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onVerify}
              disabled={busy || pending.loadingImpact === true}
            >
              {verifying ? "正在核对当前清单..." : "读取当前清单核对结果"}
            </button>
          ) : null}
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onCancel}
            disabled={busy}
          >
            取消
          </button>
          {!pending.uncertain ? (
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={onConfirm}
              disabled={busy || pending.loadingImpact === true}
              aria-busy={busy && !verifying}
            >
              {busy && !verifying ? "发布中..." : "确认停用"}
            </button>
          ) : null}
        </>
      }
    >
      {failure !== null ? (
        <p className="mf-rules-save-failure" role="alert">
          {failure}
        </p>
      ) : pending.uncertain ? (
        <p>
          停用结果尚未确认，系统不会自动重放。请读取当前清单，核对对象的实际状态后再决定下一步。
        </p>
      ) : (
        <>
          <p>
            确认停用 {pending.objectName}（ID {pending.objectId}
            ）？确认后会发布将该对象标记为已停用的新 Active。
          </p>
          {busy ? <p role="status">正在发布停用配置...</p> : null}
        </>
      )}
      {pending.loadingImpact === true ? (
        <p role="status">正在读取当前 Active 的引用关系...</p>
      ) : null}
      {pending.impactFailed !== undefined && failure !== null ? (
        <p>{pending.impactFailed}</p>
      ) : null}
      {failure !== null &&
      pending.impact !== undefined &&
      pending.impact.items.length > 0 ? (
        <div>
          <p>当前 Active 中有以下引用。请先处理引用，再停用。</p>
          <ul>
            {pending.impact.items.map((item) => {
              const referenceFamily = item.section;
              const identity = `${item.label || item.id}（ID ${item.id}）`;
              return (
                <li key={`${item.section}:${item.id}`}>
                  {isRulesPolicyFamily(referenceFamily) ? (
                    <Link
                      to="/rules/edit/$family/$objectId"
                      params={{
                        family: referenceFamily,
                        objectId: item.id,
                      }}
                    >
                      整理规则 → {LABELS[referenceFamily]}：编辑 {identity}
                    </Link>
                  ) : referenceFamily === "recognitionConfigurations" ? (
                    <Link to="/rules" search={{ view: item.id }}>
                      识别配置 → {identity}
                    </Link>
                  ) : (
                    identity
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </ModalCardShell>
  );
}

function Inventory({
  family,
  items,
  model,
  canManage,
  onAdd,
  onCopy,
  onEdit,
  pending,
  setPending,
  onCommanded,
}: {
  readonly family: RuleFamily;
  readonly items: readonly RuleInventoryItem[];
  readonly model: RulesWorkspaceModel;
  readonly canManage: boolean;
  readonly onAdd: (family: RuleFormFamily, focusEntry?: string) => void;
  readonly onCopy: (family: RuleFormFamily, objectId: string) => void;
  readonly onEdit: (family: RuleFormFamily, objectId: string) => void;
  readonly pending: PendingListCommand | null;
  readonly setPending: Dispatch<SetStateAction<PendingListCommand | null>>;
  readonly onCommanded: (message: string) => void;
}) {
  const token = useAuthToken();
  const queryClient = useQueryClient();
  const actions = model.actions[family];
  const authored = isFormFamily(family) && actions.create && actions.edit;
  // OrganizePolicy has no enable state and must not carry a fabricated status.
  const showState = family !== "organizePolicies";
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const uncertainDisables = useRef(
    new Map<string, { command: PendingListCommand; failure: string }>(),
  );
  const disableKey = (command: PendingListCommand) =>
    `${command.family}:${command.objectId}`;

  const refreshInventory = () =>
    queryClient.invalidateQueries({ queryKey: ["rules-workspace", token] });

  /**
   * A successful destructive command may remove the row that opened the card,
   * so focus moves to a control that is guaranteed to remain on this list.
   */
  const focusListControl = () => {
    if (typeof window === "undefined") return;
    window.setTimeout(() => {
      const target =
        document.querySelector<HTMLElement>('[data-rules-list-entry="add"]') ??
        document.querySelector<HTMLElement>(
          '[data-rules-list-entry="add:empty"]',
        ) ??
        document.getElementById("rules-family-title");
      target?.focus({ preventScroll: true });
    }, 0);
  };

  const focusToggleControl = (command: PendingListCommand) => {
    if (typeof window === "undefined") return;
    window.setTimeout(() => {
      const expected = `toggle:${command.objectId}`;
      const entry = Array.from(
        document.querySelectorAll<HTMLElement>("[data-rules-list-entry]"),
      ).find(
        (element) => element.getAttribute("data-rules-list-entry") === expected,
      );
      const target =
        entry ??
        document.querySelector<HTMLElement>('[data-rules-list-entry="add"]') ??
        document.querySelector<HTMLElement>(
          '[data-rules-list-entry="add:empty"]',
        ) ??
        document.getElementById("rules-family-title");
      target?.focus({ preventScroll: true });
    }, 0);
  };

  const refreshAndFocusToggle = (command: PendingListCommand) => {
    void refreshInventory().finally(() => focusToggleControl(command));
  };

  const runCommand = async (command: PendingListCommand) => {
    setBusy(true);
    setVerifying(false);
    setFailure(null);
    const observed = await fetchRuleActiveAuthority(token);
    if (!observed.ok) {
      setBusy(false);
      const reason = ruleFailureCopy(observed.code);
      setFailure(
        command.kind === "toggle" && command.enabled === false
          ? `${reason} 停用命令尚未发送；请读取当前清单或恢复服务后重新确认。`
          : reason,
      );
      return;
    }
    const outcome: RulesCommandResult =
      command.kind === "toggle"
        ? await setRuleObjectEnabled(
            token,
            command.family,
            command.objectId,
            command.enabled === true,
            observed.model,
          )
        : await removeRuleObject(
            token,
            command.family,
            command.objectId,
            observed.model,
          );
    setBusy(false);
    if (outcome.ok) {
      if (command.kind === "toggle") {
        uncertainDisables.current.delete(disableKey(command));
      }
      setPending(null);
      if (command.kind === "toggle" && command.enabled === false) {
        refreshAndFocusToggle(command);
      } else {
        void refreshInventory();
      }
      onCommanded(
        command.kind === "toggle"
          ? `${LABELS[command.family]} ${command.objectId} 已${
              command.enabled ? "启用" : "停用"
            },新的 Active 已发布。`
          : `${LABELS[command.family]} ${command.objectId} 已移除,新的 Active 已发布。`,
      );
      if (command.kind === "remove") focusListControl();
      return;
    }
    if (
      command.kind === "remove" &&
      outcome.code === "rules_object_referenced"
    ) {
      // The server's authoritative refusal is newer reference evidence than
      // the card's first read: retain it in the same in-card blocked state.
      const items = outcome.details?.referenceItems ?? [];
      setPending((current: PendingListCommand | null) =>
        current && current.kind === "remove"
          ? {
              ...current,
              loadingImpact: false,
              impact: {
                total: outcome.details?.referenceItems?.length ?? 0,
                removalBlocked: true,
                items: items.map((item) => ({
                  section: item.section,
                  id: item.id,
                  label: item.label,
                })),
              },
              impactFailed: undefined,
              uncertain: false,
            }
          : current,
      );
      return;
    }
    if (
      [
        "transport_unavailable",
        "malformed_response",
        "internal_error",
        "service_unavailable",
        "rules_persistence_failed",
      ].includes(outcome.code)
    ) {
      // The mutation may or may not have happened. Keep the card open, never
      // resend, and make the inventory read the explicit next step.
      const message =
        command.kind === "toggle" && command.enabled === false
          ? `停用结果未确认：${ruleFailureCopy(outcome.code)} 本次不会自动重放，请先读取当前清单核对结果。`
          : `移除结果未确认：${ruleFailureCopy(outcome.code)} 本次不会自动重放，请先读取当前清单核对结果。`;
      if (command.kind === "toggle" && command.enabled === false) {
        const retained = { ...command, uncertain: true };
        uncertainDisables.current.set(disableKey(command), {
          command: retained,
          failure: message,
        });
      }
      setPending((current: PendingListCommand | null) =>
        current &&
        (current.kind === "remove" ||
          (current.kind === "toggle" && current.enabled === false))
          ? { ...current, uncertain: true }
          : current,
      );
      setFailure(message);
      return;
    }
    if (command.kind === "toggle" && command.enabled === false) {
      const reason =
        outcome.code === "rules_object_referenced"
          ? "该对象仍被引用，服务端拒绝停用；当前 Active 保持不变，请先处理引用关系。"
          : outcome.code === "rules_validation_failed"
            ? "完整配置校验未通过，服务端拒绝停用；当前 Active 保持不变。"
            : ruleFailureCopy(outcome.code);
      setFailure(
        `${reason} 请读取当前清单核对已发布状态，再决定是否重新确认停用。`,
      );
      if (outcome.code === "rules_object_referenced") {
        const items = outcome.details?.referenceItems ?? [];
        setPending((current: PendingListCommand | null) =>
          current?.kind === "toggle" && current.objectId === command.objectId
            ? {
                ...current,
                impact: {
                  total: items.length,
                  removalBlocked: items.length > 0,
                  items: items.map((item) => ({ ...item })),
                },
              }
            : current,
        );
      } else if (outcome.code === "rules_validation_failed") {
        setPending((current: PendingListCommand | null) =>
          current?.kind === "toggle" && current.objectId === command.objectId
            ? { ...current, loadingImpact: true, impactFailed: undefined }
            : current,
        );
        const impact = await fetchRuleImpact(
          token,
          command.family,
          command.objectId,
        );
        setPending((current: PendingListCommand | null) =>
          current?.kind === "toggle" && current.objectId === command.objectId
            ? {
                ...current,
                loadingImpact: false,
                impact: impact.ok
                  ? {
                      total: impact.model.references.total,
                      removalBlocked: impact.model.references.removalBlocked,
                      items: impact.model.references.items.map((item) => ({
                        section: item.section,
                        id: item.id,
                        label: item.label,
                      })),
                    }
                  : undefined,
                impactFailed: impact.ok
                  ? undefined
                  : "引用明细读取失败；请读取当前清单，或前往对应规则清单检查引用后再决定。",
              }
            : current,
        );
      }
      return;
    }
    if (outcome.code === "configuration_credential_missing") {
      setFailure(outcome.details?.nextAction ?? ruleFailureCopy(outcome.code));
      return;
    }
    setFailure(
      `${ruleFailureCopy(outcome.code)} 本次未自动重放；可重新读取引用影响后再决定。`,
    );
  };

  const requestToggle = (
    objectId: string,
    objectName: string,
    enabled: boolean,
  ) => {
    const command: PendingListCommand = {
      kind: "toggle",
      family: family as RuleFormFamily,
      objectId,
      objectName,
      enabled,
    };
    const retained = enabled
      ? undefined
      : uncertainDisables.current.get(disableKey(command));
    setFailure(retained?.failure ?? null);
    setPending(retained?.command ?? command);
  };

  const requestRemove = (objectId: string, objectName: string) => {
    setFailure(null);
    setPending({
      kind: "remove",
      family: family as RuleFormFamily,
      objectId,
      objectName,
      loadingImpact: true,
    });
    void fetchRuleImpact(token, family as RuleFormFamily, objectId).then(
      (outcome) => {
        if (outcome.ok) {
          const references = outcome.model.references;
          setPending((current: PendingListCommand | null) =>
            current &&
            current.kind === "remove" &&
            current.objectId === objectId
              ? {
                  ...current,
                  loadingImpact: false,
                  impact: {
                    total: references.total,
                    removalBlocked: references.removalBlocked,
                    items: references.items.map((item) => ({
                      section: item.section,
                      id: item.id,
                      label: item.label,
                    })),
                  },
                  impactFailed: undefined,
                  uncertain: false,
                }
              : current,
          );
        } else {
          setPending((current: PendingListCommand | null) =>
            current &&
            current.kind === "remove" &&
            current.objectId === objectId
              ? {
                  ...current,
                  loadingImpact: false,
                  // No reference evidence exists: this is a failed read, not a
                  // successful zero-reference result. Deletion stays
                  // unavailable and the recovery is an explicit reread; the
                  // card explains the stale inventory instead of inventing
                  // dependents.
                  impact: undefined,
                  impactFailed: ruleImpactFailureCopy(outcome.code),
                  uncertain: false,
                }
              : current,
          );
        }
      },
    );
  };

  /**
   * An unknown removal outcome is verified from durable state, never replayed:
   * the exact current inventory proves whether the object is still present.
   */
  const verifyRemoval = async (command: PendingListCommand) => {
    setBusy(true);
    setFailure(null);
    try {
      const next = await fetchRulesInventory(token);
      const stillPresent = next.sections[command.family].some(
        (item) => item.id === command.objectId,
      );
      setBusy(false);
      if (!stillPresent) {
        setPending(null);
        void refreshInventory();
        onCommanded(
          `核对当前清单：${LABELS[command.family]} ${command.objectId} 已不在当前 Active，移除已生效。`,
        );
        focusListControl();
        return;
      }
      setPending((current: PendingListCommand | null) =>
        current && current.kind === "remove"
          ? {
              ...current,
              uncertain: false,
              loadingImpact: false,
              impact: undefined,
              impactFailed: "核对当前清单：该对象仍在当前 Active，移除未生效。",
            }
          : current,
      );
      setFailure(
        "核对当前清单：该对象仍在当前 Active，移除未生效；系统没有自动重放。请重新读取引用影响后，再明确决定是否再次移除。",
      );
    } catch {
      setBusy(false);
      setFailure(
        "无法读取当前清单，移除结果仍未确认；本次没有重放移除命令，请确认服务可用后再次核对。",
      );
    }
  };

  const verifyDisable = async (command: PendingListCommand) => {
    const wasUncertain = command.uncertain === true;
    const previousReason = failure?.split(" 核对当前清单：")[0] ?? null;
    setBusy(true);
    setVerifying(true);
    setFailure(null);
    try {
      const next = await fetchRulesInventory(token);
      queryClient.setQueryData(["rules-workspace", token], next);
      const object = next.sections[command.family].find(
        (item) => item.id === command.objectId,
      );
      if (object === undefined || !object.enabled) {
        uncertainDisables.current.delete(disableKey(command));
        setPending(null);
        onCommanded(
          object === undefined
            ? `核对当前清单：${LABELS[command.family]} ${command.objectId} 已不在当前 Active，无需再次提交停用。`
            : `核对当前清单：${LABELS[command.family]} ${command.objectId} 当前为已停用，无需再次提交停用。`,
        );
        focusToggleControl(command);
        return;
      }
      uncertainDisables.current.delete(disableKey(command));
      setPending((current: PendingListCommand | null) =>
        current &&
        current.kind === "toggle" &&
        current.enabled === false &&
        current.objectId === command.objectId
          ? { ...current, uncertain: false }
          : current,
      );
      const readback = `核对当前清单：${LABELS[command.family]} ${command.objectId} 当前仍为已启用，未观察到停用结果；本次只读取清单，没有重放停用命令。请明确决定是否重新确认停用。`;
      setFailure(
        previousReason === null ? readback : `${previousReason} ${readback}`,
      );
    } catch {
      const readFailure = wasUncertain
        ? "无法读取当前清单，停用结果仍未确认；本次没有重放停用命令，请确认服务可用后再次核对。"
        : "无法读取当前清单；本次只尝试读取且没有重放停用命令，请确认服务可用后再次核对。";
      setFailure(
        previousReason === null || wasUncertain
          ? readFailure
          : `${previousReason} ${readFailure}`,
      );
    } finally {
      setBusy(false);
      setVerifying(false);
    }
  };

  // The removal card is its own layer, not part of whichever list
  // presentation happens to be behind it. A background inventory reread can
  // legitimately empty the inventory; an open verification card must outlive that update.
  const removalCard =
    pending?.kind === "remove" ? (
      <RemoveObjectCard
        pending={pending}
        busy={busy}
        failure={failure}
        onCancel={() => {
          setFailure(null);
          setPending(null);
        }}
        onConfirm={() => void runCommand(pending)}
        onReread={() => requestRemove(pending.objectId, pending.objectName)}
        onVerify={() => void verifyRemoval(pending)}
      />
    ) : null;
  const disableCard =
    pending?.kind === "toggle" && pending.enabled === false ? (
      <DisableObjectCard
        pending={pending}
        busy={busy}
        verifying={verifying}
        failure={failure}
        onCancel={() => {
          setFailure(null);
          setPending(null);
        }}
        onConfirm={() => void runCommand(pending)}
        onVerify={() => void verifyDisable(pending)}
      />
    ) : null;
  const commandCard = removalCard ?? disableCard;

  if (items.length === 0) {
    return (
      <>
        <div className="mf-rules-empty">
          <h2>尚无{LABELS[family]}配置</h2>
          <p>
            当前 Active 配置中未包含任何{LABELS[family]}。访问本页不会创建
            Draft,也没有改变任何配置。
          </p>
          <p>{RULE_FAMILY_DEPENDENCY_GUIDANCE[family]}</p>
          {authored && canManage ? (
            <div className="mf-actions">
              <button
                type="button"
                className="mf-button mf-button-primary"
                data-rules-list-entry="add:empty"
                onClick={() => onAdd(family as RuleFormFamily, "add:empty")}
              >
                添加{LABELS[family]}
              </button>
            </div>
          ) : (
            <p>
              {actions.blocker ??
                "当前身份只能查看;创建与修改需要配置管理与激活权限。"}
            </p>
          )}
        </div>
        {commandCard}
      </>
    );
  }
  return (
    <>
      <ScrollRegion
        className="mf-rules-table-wrap"
        label="规则表格，可横向滚动"
        focusable
      >
        {failure !== null &&
          pending?.kind !== "remove" &&
          !(pending?.kind === "toggle" && pending.enabled === false) && (
            <p className="mf-rules-save-failure" role="alert">
              {failure}
            </p>
          )}
        {pending?.kind === "toggle" && pending.enabled === true && (
          <div
            className="mf-rules-verified"
            role="group"
            aria-label="确认启用对象"
          >
            <p>
              {`确认${pending.enabled ? "启用" : "停用"}${LABELS[pending.family]} ${pending.objectId}?这会发布一个新的 Active。`}
            </p>
            <div className="mf-actions">
              <button
                type="button"
                className="mf-button mf-button-primary"
                disabled={busy}
                onClick={() => void runCommand(pending)}
              >
                {busy ? "发布中..." : "确认"}
              </button>
              <button type="button" onClick={() => setPending(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        <table
          className={
            showState
              ? "mf-rules-table"
              : "mf-rules-table mf-rules-table-organize"
          }
        >
          <colgroup>
            <col className="name-col" />
            <col className="summary-col" />
            {showState ? <col className="state-col" /> : null}
            <col className="reference-col" />
            <col className="actions-col" />
          </colgroup>
          <thead>
            <tr>
              <th>名称 / ID</th>
              <th>摘要</th>
              {showState ? <th>状态</th> : null}
              <th>引用影响</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} tabIndex={0}>
                <td>
                  <span className="mf-rules-identity">
                    <strong>{item.name}</strong>
                    <span
                      className="mf-rules-identity-separator"
                      aria-hidden="true"
                    >
                      {" / "}
                    </span>
                    <code title={`ID ${item.id}`}>{item.id}</code>
                  </span>
                </td>
                <td>{item.summary}</td>
                {showState ? (
                  <td>
                    <span
                      className={
                        item.enabled ? "mf-rule-enabled" : "mf-rule-disabled"
                      }
                    >
                      {item.enabled ? "已启用" : "已停用"}
                    </span>
                  </td>
                ) : null}
                <td>
                  {item.references.incoming > 0
                    ? `${item.references.incoming} 个引用`
                    : "暂无引用"}
                </td>
                <td>
                  <div className="mf-rules-actions">
                    {canManage && authored ? (
                      <button
                        type="button"
                        data-edit-entry={item.id}
                        data-rules-list-entry={`edit:${item.id}`}
                        onClick={() =>
                          onEdit(family as RuleFormFamily, item.id)
                        }
                      >
                        编辑
                      </button>
                    ) : null}
                    {canManage && actions.copy ? (
                      <button
                        type="button"
                        data-rules-list-entry={`copy:${item.id}`}
                        onClick={() =>
                          onCopy(family as RuleFormFamily, item.id)
                        }
                      >
                        复制
                      </button>
                    ) : null}
                    {canManage && actions.toggle ? (
                      <button
                        type="button"
                        data-rules-list-entry={`toggle:${item.id}`}
                        onClick={() =>
                          requestToggle(item.id, item.name, !item.enabled)
                        }
                      >
                        {item.enabled ? "停用" : "启用"}
                      </button>
                    ) : null}
                    {canManage && actions.remove ? (
                      <button
                        type="button"
                        onClick={() => requestRemove(item.id, item.name)}
                      >
                        移除
                      </button>
                    ) : null}
                    {!canManage ? <small>只读</small> : null}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      {commandCard}
    </>
  );
}

/**
 * A publication message waiting for its inventory to mount again (an Edit
 * card publishes across a route change). It is consumed exactly once by the
 * list that returns, so a truthful publish fact neither disappears with the
 * old instance nor resurfaces later. The list read itself stays independent:
 * a failed inventory reread reports that failure without touching the already
 * durable publication.
 */
let rulesNoticeMemory: string | null = null;

export function RulesWorkspacePage({
  editSession = null,
}: {
  /**
   * The pre-existing edit address renders this same inventory as the card
   * background and the default close destination (Slice54 RO-1); there is no
   * second full-page editor surface.
   */
  readonly editSession?: RulesCardSession | null;
} = {}) {
  const token = useAuthToken();
  const cachePrincipal = useAuthAccount()?.principalId ?? null;
  const authGeneration = useAuthGeneration();
  const rejected = useRejected();
  const navigate = useNavigate();
  const router = useRouter();
  const queryClient = useQueryClient();
  const principal = usePrincipalIdentity();
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const rawSearch = useLocation({ select: (location) => location.searchStr });
  const viewOpenedFromList = useLocation({
    select: ({ state }) => state.rulesViewOpenedFromList === true,
  });
  const section: Section = isRulesPolicyFamily(editSession?.family)
    ? editSession.family
    : readRulesSection(searchParams);
  // Read the raw parameter to preserve IDs such as "123" or "true", which
  // the router's generic JSON search parser would treat as another type.
  const viewId =
    section === "recognition"
      ? readRecognitionViewId(new URLSearchParams(rawSearch))
      : null;
  const recognitionEditId =
    section === "recognition" && viewId === null
      ? readRecognitionViewId(new URLSearchParams(rawSearch), "recognitionEdit")
      : null;
  const [recognitionCard, setRecognitionCard] = useState<{
    entry: RecognitionEntry;
    generation: number;
  } | null>(null);
  const [recognitionFeedback, setRecognitionNotice] = useState<
    (RecognitionNotice & { generation: number }) | null
  >(null);
  const recognitionNotice =
    recognitionFeedback?.generation === authGeneration
      ? recognitionFeedback
      : null;
  const principalId = principal.resolved ? principal.principalId : null;
  const recovery = recognitionLoginRecovery(principalId);
  const addressedEdit: RecognitionEntry | null =
    recognitionEditId === null
      ? null
      : { action: "edit", id: recognitionEditId };
  const editPending =
    principalId !== null &&
    addressedEdit !== null &&
    isRecognitionPendingFromPreviousPage(principalId, addressedEdit);
  const recognitionEntry =
    section === "recognition" && viewId === null
      ? (addressedEdit ??
        (recognitionCard?.generation === authGeneration
          ? recognitionCard.entry
          : (recovery?.entry ?? null)))
      : null;

  useEffect(() => {
    if (recognitionNotice === null) return;
    const timer = setTimeout(() => setRecognitionNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [recognitionNotice]);

  // A reload during a submission must not recreate the edit form.
  useEffect(() => {
    if (!editPending) return;
    void navigate({
      to: "/rules",
      search: undefined,
      replace: true,
      resetScroll: false,
    });
  }, [editPending, navigate]);

  useEffect(() => {
    if (principalId === null || token === null || editPending) return;
    for (const previous of claimRefreshReads(principalId)) {
      void reconcileRecognitionCommand(token, previous.submissionId).then(
        (result) => {
          if (result.state === "UNRESOLVED") return;
          if (authStore.getGeneration() !== authGeneration) return;
          setRecognitionNotice({
            generation: authGeneration,
            message:
              result.state === "COMMITTED"
                ? previous.action === "edit" ||
                  previous.action === "create" ||
                  previous.action === "copy"
                  ? "识别配置已保存。"
                  : `识别配置已${RECOGNITION_ACTION_LABELS[previous.action]}。`
                : "已确认：本次操作未生效，已舍弃。",
            ...(result.state === "NOT_COMMITTED"
              ? { tone: "warning" as const }
              : {}),
          });
          void queryClient.invalidateQueries({
            queryKey: ["rules-recognition-configurations", token],
          });
          void queryClient.invalidateQueries({
            queryKey: ["rules-workspace", token],
          });
        },
      );
    }
  }, [principalId, token, authGeneration, queryClient, editPending]);
  const [pending, setPending] = useState<PendingListCommand | null>(null);
  const [notice, setNotice] = useState<string | null>(() => {
    const value = rulesNoticeMemory;
    rulesNoticeMemory = null;
    return value;
  });
  // Same-key reads cannot overlap in TanStack Query, but an older response
  // may still settle after a newer one if a transport ignores cancellation.
  // The generation guard keeps that late snapshot from replacing the current
  // Active read.
  const inventoryReadGeneration = useRef(0);
  const query = useQuery({
    queryKey: ["rules-workspace", token],
    queryFn: async () => {
      const generation = inventoryReadGeneration.current + 1;
      inventoryReadGeneration.current = generation;
      const next = await fetchRulesInventory(token);
      if (generation !== inventoryReadGeneration.current) {
        return (
          queryClient.getQueryData<RulesWorkspaceModel>([
            "rules-workspace",
            token,
          ]) ?? next
        );
      }
      return next;
    },
    enabled: token !== null,
    retry: false,
    // Another session can publish a new Active at any time. While this page is
    // visible it rereads the inventory; the form and scroll position
    // survive because the read updates the same query data in place.
    refetchOnWindowFocus: true,
    refetchInterval: () =>
      typeof document !== "undefined" && document.visibilityState === "visible"
        ? 5000
        : false,
  });
  // Becoming visible again is a real automatic-entry signal, not a one-off
  // mount read: the operator returns to find the actual current Active.
  const refetchInventory = query.refetch;
  useEffect(() => {
    if (token === null || typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refetchInventory();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [token, refetchInventory]);
  // A background reread can fail while an earlier exact Active is still in
  // hand. That old snapshot is never presented as the current Active: it is
  // labelled with a retry entry and the latest successful read, while the
  // inventory itself stays readable.
  const hasCurrentReadAccess = !(
    query.error instanceof ApiReadError &&
    (query.error.category === "unauthorized" ||
      query.error.category === "forbidden")
  );
  const quietRecognitionRead =
    section === "recognition" &&
    cachePrincipal !== null &&
    query.error instanceof RulesWorkspaceApiError &&
    query.error.connectionFailed &&
    readRecognitionInventoryCache(cachePrincipal) !== undefined;
  const staleRead =
    query.isError &&
    query.data !== undefined &&
    hasCurrentReadAccess &&
    !quietRecognitionRead;
  const boundaryQuery =
    staleRead || quietRecognitionRead ? { ...query, isError: false } : query;
  // Slice52 RO-3: the header above is the stable chrome; the Active-rules
  // status line inside it appears only when the inventory read is genuinely
  // slow, so a fast or cached return starts directly on the workspace body.
  const showInventoryWait = useReadReveal(
    query.data === undefined && !query.isError,
  );

  // The one open card subject, strictly bounded by mode + family + ID.
  const dialogSession: RulesCardSession | null =
    editSession ??
    (section === "recognition"
      ? null
      : readRulesDialogSession(searchParams, section));

  // Restore the remembered scroll before the first paint of this inventory
  // instance, and — only when a plain list return consumes the memory — hand
  // focus back to the exact row entry that opened the card.
  useLayoutEffect(() => {
    const snapshot = peekRulesList();
    if (snapshot === null) return;
    if (snapshot.scrollY > 0) {
      try {
        window.scrollTo({ top: snapshot.scrollY, left: 0 });
      } catch {
        // A DOM-only test environment may not implement scrolling.
      }
    }
    if (
      editSession !== null ||
      searchParams["dialog"] === "create" ||
      searchParams["dialog"] === "copy"
    )
      return;
    clearRulesList();
    const focusEntry = snapshot.focusEntry ?? null;
    const focusObjectId = snapshot.focusObjectId;
    if (focusEntry === null && focusObjectId === null) return;
    const timer = window.setTimeout(() => {
      if (focusEntry !== null) {
        const entries = document.querySelectorAll<HTMLElement>(
          "[data-rules-list-entry]",
        );
        for (const entry of Array.from(entries)) {
          if (entry.getAttribute("data-rules-list-entry") === focusEntry) {
            entry.focus({ preventScroll: true });
            return;
          }
        }
      }
      if (focusObjectId !== null) {
        const entries =
          document.querySelectorAll<HTMLElement>("[data-edit-entry]");
        for (const entry of Array.from(entries)) {
          if (entry.getAttribute("data-edit-entry") === focusObjectId) {
            entry.focus({ preventScroll: true });
            return;
          }
        }
      }
      document
        .getElementById("rules-family-title")
        ?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Add/Copy close within the same list instance, so the mount-only restore
  // above never runs for them. The remembered exact entry still gets focus
  // back once the card is gone; a return from the Edit route consumed it in
  // the layout effect above.
  useEffect(() => {
    if (dialogSession !== null) return;
    const snapshot = peekRulesList();
    const focusEntry = snapshot?.focusEntry ?? null;
    if (snapshot === null || focusEntry === null) return;
    clearRulesList();
    const timer = window.setTimeout(() => {
      const entries = document.querySelectorAll<HTMLElement>(
        "[data-rules-list-entry]",
      );
      for (const entry of Array.from(entries)) {
        if (entry.getAttribute("data-rules-list-entry") === focusEntry) {
          entry.focus({ preventScroll: true });
          return;
        }
      }
      document
        .getElementById("rules-family-title")
        ?.focus({ preventScroll: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [dialogSession]);

  // Leaving a family is a navigation, never a silent discard: an open card's
  // own blocker owns the Continue/Discard decision, and whatever the operator
  // typed stays in the correctable session draft for that exact family.
  // Clicking a tab never opens a card either.
  const goToSection = (next: Section) => {
    setPending(null);
    setRecognitionCard(null);
    setRecognitionNotice(null);
    setNotice(null);
    clearRulesList();
    // A section switch is a workspace navigation, never a discard: the open
    // card for the leaving family closes only in the sense that the route
    // changes, and its correctable draft stays in the session store. The
    // blocker's Continue/Discard decision stays reserved for the real close
    // gestures and for browser Back on the open-card URL.
    beginSectionNavigation();
    void navigate({
      to: "/rules",
      search: rulesSectionSearch(next),
      resetScroll: false,
    }).finally(endSectionNavigation);
  };

  // Preserve the list and exact invoking control across a policy card.
  const rememberListPosition = (
    focusEntry: string,
    focusObjectId: string | null,
  ) => {
    rememberRulesList({
      scrollY: typeof window === "undefined" ? 0 : window.scrollY,
      focusObjectId,
      focusEntry,
    });
  };

  const openCreate = (family: RuleFormFamily, focusEntry = "add") => {
    setNotice(null);
    rememberListPosition(focusEntry, null);
    void navigate({
      to: "/rules",
      search: rulesDialogSearch({ mode: "create", family }),
      resetScroll: false,
    });
  };

  const openCopy = (family: RuleFormFamily, sourceId: string) => {
    setNotice(null);
    rememberListPosition(`copy:${sourceId}`, null);
    void navigate({
      to: "/rules",
      search: rulesDialogSearch({ mode: "copy", family, sourceId }),
      resetScroll: false,
    });
  };

  const openEdit = (family: RuleFormFamily, objectId: string) => {
    setNotice(null);
    rememberListPosition(`edit:${objectId}`, objectId);
    void navigate({
      to: "/rules/edit/$family/$objectId",
      params: { family, objectId },
      resetScroll: false,
    });
  };

  /** Every close route returns to the exact list the card came from. */
  const closeCard = () => {
    void navigate({
      to: "/rules",
      search: rulesSectionSearch(section),
      replace: true,
      resetScroll: false,
    });
  };

  const openRecognition = (entry: RecognitionEntry) => {
    if (principalId === null) return;
    if (
      entry.action !== "create" &&
      entry.action !== "copy" &&
      isRecognitionPending(principalId, entry)
    ) {
      setRecognitionNotice({
        generation: authGeneration,
        message: "上次提交仍未确认，不能重复提交。",
        tone: "warning",
      });
      return;
    }
    setRecognitionNotice(null);
    if (entry.action === "edit") {
      void navigate({
        to: "/rules",
        search: { recognitionEdit: entry.id },
        resetScroll: false,
      });
    } else {
      setRecognitionCard({ entry, generation: authGeneration });
    }
  };

  const closeRecognition = () => {
    clearRecognitionLoginRecovery(principalId);
    setRecognitionCard(null);
    if (recognitionEditId !== null) closeCard();
  };

  const onRecognitionOutcome = (
    message: RecognitionNotice,
    reread: boolean,
    removed?: boolean,
  ) => {
    setRecognitionNotice({ ...message, generation: authGeneration });
    if (reread) {
      void queryClient.invalidateQueries({
        queryKey: ["rules-workspace", token],
      });
      void queryClient.invalidateQueries({
        queryKey: ["rules-recognition-configurations", token],
      });
    }
    if (removed)
      requestAnimationFrame(() =>
        document
          .getElementById("rules-family-title")
          ?.focus({ preventScroll: true }),
      );
  };

  const openView = (id: string) => {
    void navigate({
      to: "/rules",
      search: { view: id },
      state: {
        rulesViewOpenedFromList: viewId === null || viewOpenedFromList,
      },
      replace: viewId !== null,
      resetScroll: false,
    });
  };

  const closeView = () => {
    if (viewOpenedFromList && router.history.canGoBack()) {
      router.history.back();
      return;
    }
    closeCard();
  };

  const handlePublished = (message: string) => {
    if (editSession !== null) {
      // The return crosses a route change: hand the publish fact to the list
      // that mounts next instead of losing it with this instance.
      rulesNoticeMemory = message;
    } else {
      setNotice(message);
    }
    setPending(null);
    closeCard();
    void queryClient.invalidateQueries({
      queryKey: ["rules-workspace", token],
    });
  };

  const handleCommanded = (message: string) => {
    setNotice(message);
    setPending(null);
  };

  // A correctable draft that belongs to a family other than the one on screen
  // is stated explicitly, so navigating away never looks like it silently threw
  // the input away. Drafts are principal-scoped; an unresolved identity shows
  // nothing it cannot prove belongs to this session.
  const draftFamilies = RULES_POLICY_FAMILIES.filter(
    (family) =>
      family !== section &&
      principal.resolved &&
      hasRuleDraft(principal.principalId, family),
  );

  const entryNotice = rejected ? authStore.getEntryNotice() : null;
  if (entryNotice?.title === "登录已过期") {
    return (
      <AuthStateBanner
        variant="unauthorized"
        title={entryNotice.title}
        message={`${entryNotice.message}${entryNotice.nextAction}`}
      />
    );
  }

  return (
    <section className="mf-rules-page mf-rules-workspace">
      {recognitionNotice &&
        createPortal(
          <div className="mf-recognition-toast-position">
            <div
              className={`mf-recognition-toast ${recognitionNotice.tone ?? ""}`}
              role={recognitionNotice.tone === "error" ? "alert" : "status"}
            >
              {recognitionNotice.tone !== "warning" && (
                <span aria-hidden="true">
                  {recognitionNotice.tone === "error" ? "×" : "✓"}
                </span>
              )}
              {recognitionNotice.message}
            </div>
          </div>,
          document.body,
        )}
      {/* The publish fact survives an inventory reread failure: it is visible
          next to the bounded retry, and recovering the list repeats only the
          read — it never re-publishes or rolls back. */}
      {notice !== null && (
        <p className="mf-rules-verified" role="status">
          {notice}
        </p>
      )}
      {staleRead && (
        <div className="mf-rules-save-unknown" role="alert">
          <p>
            最近一次自动读取失败，当前显示的是上次成功读取的规则快照，它不是当前
            Active，不能作为生效依据。
          </p>
          <p className="mf-rules-durable">
            读取失败不会改变配置，也不会重放任何保存。确认服务可用后重新读取即可回到
            当前 Active。
          </p>
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              {query.isFetching ? "重新读取中..." : "重新读取当前 Active"}
            </button>
          </div>
        </div>
      )}
      <AuthorizedReadBoundary
        query={boundaryQuery}
        unavailableTitle="整理规则暂不可用"
      >
        {({ data, isPending }) => {
          const header = (
            <PageHeader
              className="mf-rules-header"
              title={RULES_WORKSPACE_TITLE}
              headingLevel={1}
              description="配置媒体识别与整理策略。"
            />
          );
          if ((isPending || data === undefined) && !quietRecognitionRead)
            return (
              <>
                {header}
                {showInventoryWait ? (
                  <div className="mf-rules-state mf-wait-reveal" role="status">
                    正在读取 Active 规则...
                  </div>
                ) : null}
              </>
            );
          if (data !== undefined && !data.available)
            return (
              <>
                {header}
                <FamilyNavigation section={section} onSelect={goToSection} />
                <Availability model={data} />
              </>
            );
          return (
            <>
              {header}
              <FamilyNavigation section={section} onSelect={goToSection} />
              {draftFamilies.length > 0 && (
                <p className="mf-rules-verified" role="status">
                  仍有未保存的输入保存在本次会话中:
                  {draftFamilies.map((item) => LABELS[item]).join("、")}
                  。再次打开对应的添加或编辑表单即可继续修正。
                </p>
              )}
              <section
                className="mf-rules-family"
                aria-labelledby="rules-family-title"
              >
                <div
                  className={`mf-rules-family-head${section === "recognition" ? " mf-recognition-family-head" : ""}`}
                >
                  <h2 id="rules-family-title" tabIndex={-1}>
                    {section === "recognition"
                      ? RECOGNITION_LABEL
                      : LABELS[section]}
                  </h2>
                  <p>
                    {section === "recognition"
                      ? "设置匹配条件、使用策略和目标媒体库。"
                      : RULE_FAMILY_INVENTORY_DESCRIPTIONS[section]}
                  </p>
                  {section === "recognition" && data?.canManage && (
                    <button
                      type="button"
                      className="mf-button mf-button-primary mf-rules-add"
                      disabled={principalId === null}
                      onClick={() => openRecognition({ action: "create" })}
                    >
                      <span aria-hidden="true">+</span> 添加识别配置
                    </button>
                  )}
                </div>
                {section === "recognition" ? (
                  <RecognitionConfigurationInventory
                    cachePrincipal={cachePrincipal}
                    onView={openView}
                    onAction={
                      data?.canManage && principalId !== null
                        ? openRecognition
                        : undefined
                    }
                  />
                ) : data !== undefined ? (
                  <>
                    {data.canManage && data.actions[section].create && (
                      <div className="mf-rules-family-actions">
                        <button
                          type="button"
                          className="mf-button mf-button-primary mf-rules-add"
                          data-rules-list-entry="add"
                          onClick={() => openCreate(section)}
                        >
                          <span aria-hidden="true">+</span> 添加
                          {LABELS[section]}
                        </button>
                      </div>
                    )}
                    <Inventory
                      family={section}
                      items={data.sections[section]}
                      model={data}
                      canManage={data.canManage}
                      onAdd={openCreate}
                      onCopy={openCopy}
                      onEdit={openEdit}
                      pending={pending}
                      setPending={setPending}
                      onCommanded={handleCommanded}
                    />
                  </>
                ) : null}
              </section>
              {viewId !== null && (
                <RecognitionConfigurationView
                  key={viewId}
                  objectId={viewId}
                  observedActive={data?.active ?? null}
                  onClose={closeView}
                />
              )}
              {recognitionEntry !== null &&
                principalId !== null &&
                data?.canManage &&
                !editPending && (
                  <RecognitionConfigurationCard
                    key={JSON.stringify([
                      authGeneration,
                      recognitionEntry.action,
                      recognitionEntry.id,
                    ])}
                    entry={recognitionEntry}
                    token={token}
                    principal={principalId}
                    canManage={data.canManage}
                    observedActive={data.active}
                    recovery={
                      recovery?.entry.action === recognitionEntry.action &&
                      recovery.entry.id === recognitionEntry.id
                        ? recovery
                        : null
                    }
                    onClose={closeRecognition}
                    onOutcome={onRecognitionOutcome}
                  />
                )}
              {dialogSession !== null && data !== undefined ? (
                <RulesObjectCard
                  key={rulesCardSubject(dialogSession)}
                  session={dialogSession}
                  canManage={data.canManage}
                  onClose={closeCard}
                  onPublished={handlePublished}
                  onNotice={setNotice}
                  observedActive={data.active}
                />
              ) : null}
            </>
          );
        }}
      </AuthorizedReadBoundary>
    </section>
  );
}

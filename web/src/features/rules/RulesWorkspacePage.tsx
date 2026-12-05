import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthToken } from "../../shared/api/auth-context";
import {
  fetchRuleActiveAuthority,
  fetchRuleImpact,
  fetchRulesInventory,
  removeRuleObject,
  setRuleObjectEnabled,
  type RulesCommandResult,
} from "../../shared/api/api-client";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { ModalCardShell, useModalLayer } from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  isRuleFamily,
  RULE_FAMILIES,
  RULE_FAMILY_CARD_DESCRIPTIONS,
  RULE_FAMILY_DEPENDENCY_GUIDANCE,
  RULE_FAMILY_INVENTORY_DESCRIPTIONS,
  RULE_FAMILY_LABELS as LABELS,
  RULE_FAMILY_SEARCH,
  RULES_OVERVIEW_CARD_DESCRIPTION,
  RULES_OVERVIEW_LABEL,
  RULES_WORKSPACE_TITLE,
  RULES_WORKSPACE_DESCRIPTION,
  type RuleFamily,
  type RuleInventoryItem,
  type RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import {
  RULE_FORM_FAMILIES,
  ruleFailureCopy,
  ruleImpactFailureCopy,
  type RuleFormFamily,
} from "../../entities/rules/rules-form";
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
import { settingsReturnSearch } from "../../shared/navigation/settings-return";
import { hasRuleDraft } from "./rules-workspace-labels";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { useReadReveal } from "../../shared/ui/read-reveal";

type Section = "overview" | RuleFamily;

const FORM_FAMILY_SET: ReadonlySet<string> = new Set(RULE_FORM_FAMILIES);

function isFormFamily(
  family: RuleFamily,
): family is RuleFamily & RuleFormFamily {
  return FORM_FAMILY_SET.has(family);
}

/**
 * The section is a closed allowlist carried in the URL search string, so a
 * family deep link, a tab change, browser Back/Forward, a refresh and an
 * authentication continuation all resolve to the same inventory. Anything that
 * is not one of the seven families falls back to the read-only Overview without
 * performing a configuration write.
 */
export function readRulesSection(
  search: Record<string, unknown> | null | undefined,
): Section {
  const value = search?.["section"];
  // The pre-existing type-binding address is an alias of the merged overview:
  // the real count summary and the binding list are one page, so a deep link
  // can never strand the operator on a narrower duplicate inventory.
  if (value === "typeBindings") return "overview";
  return isRuleFamily(value) ? value : "overview";
}

/**
 * The card family carried by a dialog URL. The merged overview's only list is
 * type bindings, so both `?section=typeBindings&dialog=create` and the older
 * `?section=typeBindings` entries open the same subject above the overview.
 */
export function readRulesDialogFamily(
  search: Record<string, unknown> | null | undefined,
): string | null {
  const value = search?.["section"];
  return isRuleFamily(value) ? value : null;
}

/** The bounded URL state for one rules section; Overview carries none. */
export function rulesSectionSearch(
  section: Section,
): Record<string, string> | undefined {
  return section === "overview" ? undefined : { section };
}

/**
 * The eight reference navigation cards.
 *
 * Each card is a pure navigation control: an icon, the business name and the
 * short description. The active card uses the light-blue/blue reference
 * treatment. The accessible name stays exactly the business label (the
 * description is associated separately), so a card can never be confused with
 * an inventory action or an editor.
 */
function FamilyNavigation({
  section,
  onSelect,
}: {
  readonly section: Section;
  readonly onSelect: (next: Section) => void;
}) {
  return (
    <nav className="mf-rules-nav" aria-label="规则分类">
      <button
        type="button"
        className={`mf-rules-card${section === "overview" ? " is-active" : ""}`}
        aria-label={RULES_OVERVIEW_LABEL}
        aria-describedby="mf-rules-card-overview-desc"
        aria-current={section === "overview" ? "page" : undefined}
        onClick={() => onSelect("overview")}
      >
        <Icon name="overview" />
        <span className="mf-rules-card-name">{RULES_OVERVIEW_LABEL}</span>
        <small id="mf-rules-card-overview-desc">
          {RULES_OVERVIEW_CARD_DESCRIPTION}
        </small>
      </button>
      {RULE_FAMILIES.filter((family) => family !== "typeBindings").map(
        (family) => (
          <button
            key={family}
            type="button"
            className={`mf-rules-card${section === family ? " is-active" : ""}`}
            aria-label={LABELS[family]}
            aria-describedby={`mf-rules-card-${family}-desc`}
            aria-current={section === family ? "page" : undefined}
            onClick={() => onSelect(family)}
          >
            <Icon name={RULE_FAMILY_ICONS[family]} />
            <span className="mf-rules-card-name">{LABELS[family]}</span>
            <small id={`mf-rules-card-${family}-desc`}>
              {RULE_FAMILY_CARD_DESCRIPTIONS[family]}
            </small>
          </button>
        ),
      )}
    </nav>
  );
}

/** Presentation-only glyph per family; no identity is derived from an icon. */
const RULE_FAMILY_ICONS: Readonly<
  Record<RuleFamily, Parameters<typeof Icon>[0]["name"]>
> = {
  typeBindings: "link",
  recognitionTypes: "search-type",
  recognitionRules: "search-rule",
  metadataPolicies: "database",
  namingPolicies: "cloud",
  classificationPolicies: "network",
  organizePolicies: "action",
};

function Availability({
  model,
  section,
}: {
  readonly model: RulesWorkspaceModel;
  readonly section: Section;
}) {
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
          ? "当前没有可供运行时消费的 Active 规则。访问本页没有创建 Draft,也没有改变任何配置。"
          : "当前 Active 仍保持原状;本页没有执行 Provider、Storage、任务或配置写入。"}
      </p>
      {/* The unavailable/first-setup branch uses the same allowlisted return
          contract as the normal header link: the originating family survives
          the handoff, so first-Active setup or the explicit return lands back
          on the exact inventory the operator left. */}
      <Link
        to="/configuration"
        search={settingsReturnSearch({
          target: "rules",
          ...(section === "overview" ? {} : { section }),
        })}
      >
        前往系统设置查看配置状态
      </Link>
    </section>
  );
}

/**
 * The overview's real policy inventory: the exact Active counts and enabled
 * totals. The type-binding list below this summary is the same typed inventory
 * used by its own section, so the overview can never present a second, derived
 * notion of what is configured.
 */
function OverviewCounts({ model }: { readonly model: RulesWorkspaceModel }) {
  return (
    <section className="mf-rules-overview">
      <section aria-labelledby="rules-counts-title">
        <h3 id="rules-counts-title">数量概况</h3>
        <div className="mf-rules-summary-grid">
          {RULE_FAMILIES.map((family) => (
            <article key={family}>
              <h3>
                <Link
                  to="/rules"
                  search={rulesSectionSearch(
                    family === "typeBindings" ? "overview" : family,
                  )}
                  aria-label={`查看${LABELS[family]}清单`}
                >
                  {LABELS[family]}
                </Link>
              </h3>
              <strong>{model.overview.counts[family]}</strong>
              <span>{model.overview.enabledCounts[family]} 已启用</span>
            </article>
          ))}
        </div>
      </section>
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

const REFERENCE_FAMILY_BY_SECTION: Readonly<Record<string, RuleFormFamily>> = {
  recognitionTypes: "recognitionTypes",
  recognitionRules: "recognitionRules",
  recognitionTypePolicies: "typeBindings",
  metadataPolicies: "metadataPolicies",
  namingPolicies: "namingPolicies",
  classificationPolicies: "classificationPolicies",
  organizePolicies: "organizePolicies",
};

/**
 * The one centered removal confirmation shared by all seven inventories.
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
      document.querySelector<HTMLElement>(".mf-rules-search input") ??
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
      document.querySelector<HTMLElement>(".mf-rules-search input") ??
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
          <p>
            当前 Active 中有以下引用。
            {pending.family === "recognitionTypes" &&
            pending.impact.items.some(
              (item) => item.section === "recognitionRules",
            )
              ? "编辑该识别规则，将输出类型改为另一个已启用的识别类型。"
              : "请从对应入口编辑依赖，改指另一个已启用的有效对象。"}
            再次停用仍由服务端校验。
          </p>
          <ul>
            {pending.impact.items.map((item) => {
              const referenceFamily = REFERENCE_FAMILY_BY_SECTION[item.section];
              const identity = `${item.label || item.id}（ID ${item.id}）`;
              return (
                <li key={`${item.section}:${item.id}`}>
                  {referenceFamily === undefined ? (
                    identity
                  ) : (
                    <Link
                      to="/rules/edit/$family/$objectId"
                      params={{
                        family: referenceFamily,
                        objectId: item.id,
                      }}
                    >
                      整理规则 → {LABELS[referenceFamily]}：编辑 {identity}
                    </Link>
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
  totalInFamily,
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
  readonly totalInFamily: number;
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
  // OrganizePolicy has no enable state: its inventory is filtered by keyword
  // only and must not carry a fabricated status column or filter.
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
        document.querySelector<HTMLElement>(".mf-rules-search input") ??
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
        document.querySelector<HTMLElement>(".mf-rules-search input") ??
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
  // legitimately turn the current rows into an empty inventory or an empty
  // search result; an open verification card still has to outlive that
  // update and keep offering its durable-state check.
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

  if (totalInFamily === 0) {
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
  if (items.length === 0) {
    return (
      <>
        <div className="mf-rules-empty">
          <h2>没有匹配结果</h2>
          <p>{showState ? "调整搜索或状态筛选。" : "调整搜索词。"}</p>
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
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const principal = usePrincipalIdentity();
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  // The URL search string is the single source of truth for the open section:
  // a deep link, a tab click, browser Back/Forward, a refresh and an
  // authentication continuation can never disagree about which inventory is
  // shown. Malformed input resolves to the read-only Overview; a direct edit
  // entry backgrounds the matching family.
  const section: Section =
    editSession !== null
      ? editSession.family === "typeBindings"
        ? "overview"
        : editSession.family
      : readRulesSection(searchParams);
  const dialogFamily =
    editSession !== null
      ? editSession.family
      : readRulesDialogFamily(searchParams);
  // The inventory's own presentation survives the one route change an Edit
  // card makes, so the return lands on the exact rows the operator left.
  const remembered = peekRulesList();
  const [search, setSearch] = useState(remembered?.keyword ?? "");
  const [enabled, setEnabled] = useState<"all" | "enabled" | "disabled">(
    remembered?.state ?? "all",
  );
  const [pending, setPending] = useState<PendingListCommand | null>(null);
  const [notice, setNotice] = useState<string | null>(() => {
    const value = rulesNoticeMemory;
    rulesNoticeMemory = null;
    return value;
  });
  const previousSection = useRef<Section>(section);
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
    // visible it rereads the inventory; the form, filters and scroll position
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
  const staleRead = query.isError && query.data !== undefined;
  const boundaryQuery = staleRead ? { ...query, isError: false } : query;
  // Slice52 RO-3: the header above is the stable chrome; the Active-rules
  // status line inside it appears only when the inventory read is genuinely
  // slow, so a fast or cached return starts directly on the workspace body.
  const showInventoryWait = useReadReveal(
    query.data === undefined && !query.isError,
  );

  // The one open card subject, strictly bounded by mode + family + ID.
  const dialogSession: RulesCardSession | null =
    editSession ??
    (dialogFamily === null
      ? null
      : readRulesDialogSession(searchParams, dialogFamily));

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

  // Leaving a family discards only the *keyword* scope: the correctable draft
  // for that family stays in its own session store, so the next explicit
  // Add/Edit restores it.
  useEffect(() => {
    if (previousSection.current === section) return;
    previousSection.current = section;
    setSearch("");
  }, [section, setSearch]);

  // Leaving a family is a navigation, never a silent discard: an open card's
  // own blocker owns the Continue/Discard decision, and whatever the operator
  // typed stays in the correctable session draft for that exact family.
  // Clicking a tab never opens a card either.
  const goToSection = (next: Section) => {
    setPending(null);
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
    }).finally(endSectionNavigation);
  };

  // The list's own filter, scroll and exact invoking control survive every
  // Add/Copy/Edit card, including the merged overview's type-binding entries.
  const rememberListPosition = (
    focusEntry: string,
    focusObjectId: string | null,
  ) => {
    rememberRulesList({
      keyword: search,
      state: enabled,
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
      search:
        section === "overview"
          ? undefined
          : rulesSectionSearch(dialogSession?.family ?? section),
      replace: true,
      resetScroll: false,
    });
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
  const draftFamilies = RULE_FORM_FAMILIES.filter(
    (family) =>
      family !== section &&
      principal.resolved &&
      hasRuleDraft(principal.principalId, family),
  );

  return (
    <section className="mf-rules-page">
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
              description={RULES_WORKSPACE_DESCRIPTION}
            />
          );
          if (isPending || data === undefined)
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
          if (!data.available)
            return (
              <>
                {header}
                <FamilyNavigation section={section} onSelect={goToSection} />
                <Availability model={data} section={section} />
              </>
            );
          // The overview owns the real type-binding inventory: counts first,
          // then the same searchable/filterable list and its add/edit/copy.
          const inventoryFamily: RuleFormFamily =
            section === "overview" ? "typeBindings" : section;
          const items = data.sections[inventoryFamily].filter((item) => {
            const needle = search.trim().toLocaleLowerCase();
            const matchesText =
              !needle ||
              [item.id, item.name, item.description ?? "", item.summary].some(
                (value) => value.toLocaleLowerCase().includes(needle),
              );
            // OrganizePolicy has no enable state: its list filters by keyword
            // only, so a remembered state filter can never hide its real rows.
            const matchesState =
              inventoryFamily === "organizePolicies" ||
              enabled === "all" ||
              item.enabled === (enabled === "enabled");
            return matchesText && matchesState;
          });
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
              {section === "overview" ? <OverviewCounts model={data} /> : null}
              <section
                className="mf-rules-family"
                aria-labelledby="rules-family-title"
              >
                <div className="mf-rules-family-head">
                  <h2 id="rules-family-title" tabIndex={-1}>
                    {section === "overview"
                      ? LABELS.typeBindings
                      : LABELS[section]}
                  </h2>
                  <p>
                    {section === "overview"
                      ? "为每个识别类型绑定对应的元数据、命名、分类和整理策略"
                      : RULE_FAMILY_INVENTORY_DESCRIPTIONS[section]}
                  </p>
                </div>
                <div className="mf-rules-family-actions">
                  {data.canManage ? (
                    <button
                      type="button"
                      className="mf-button mf-button-primary mf-rules-add"
                      data-rules-list-entry="add"
                      onClick={() => openCreate(inventoryFamily)}
                    >
                      <span aria-hidden="true">+</span> 添加
                      {LABELS[inventoryFamily]}
                    </button>
                  ) : (
                    <span />
                  )}
                  <div className="mf-rules-family-filters">
                    <span className="mf-rules-search">
                      <input
                        type="search"
                        aria-label={RULE_FAMILY_SEARCH[inventoryFamily].label}
                        placeholder={
                          RULE_FAMILY_SEARCH[inventoryFamily].placeholder
                        }
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                    </span>
                    {inventoryFamily === "organizePolicies" ? null : (
                      <span className="mf-rules-state-filter">
                        <select
                          aria-label="筛选状态"
                          value={enabled}
                          onChange={(event) =>
                            setEnabled(event.target.value as typeof enabled)
                          }
                        >
                          <option value="all">全部状态</option>
                          <option value="enabled">已启用</option>
                          <option value="disabled">已停用</option>
                        </select>
                      </span>
                    )}
                  </div>
                </div>
                <Inventory
                  family={inventoryFamily}
                  items={items}
                  totalInFamily={data.sections[inventoryFamily].length}
                  model={data}
                  canManage={data.canManage}
                  onAdd={openCreate}
                  onCopy={openCopy}
                  onEdit={openEdit}
                  pending={pending}
                  setPending={setPending}
                  onCommanded={handleCommanded}
                />
              </section>
              {dialogSession !== null ? (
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

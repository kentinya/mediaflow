import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import {
  useAuthGeneration,
  useAuthToken,
  useSessionStatus,
} from "../../shared/api/auth-context";
import { ApiReadError } from "../../shared/api/api-errors";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  isRulesPolicyFamily,
  RULES_POLICY_FAMILIES,
  RULE_FAMILY_CARD_DESCRIPTIONS,
  RULE_FAMILY_INVENTORY_DESCRIPTIONS,
  RULE_FAMILY_LABELS as LABELS,
  RULES_WORKSPACE_TITLE,
  type RuleInventoryItem,
  type RulesPolicyFamily,
  type RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import type { RuleFormFamily } from "../../entities/rules/rules-form";
import type { RecognitionConfigurationRow } from "../../entities/rules/recognition-configuration";
import type { RecognitionEntry } from "../../entities/rules/recognition-editor";
import { RecognitionConfigurationView } from "./RecognitionConfigurationRead";
import {
  RecognitionConfigurationCard,
  type RecognitionNotice,
} from "./RecognitionConfigurationCard";
import {
  clearRecognitionLoginRecovery,
  recognitionLoginRecovery,
} from "./recognition-command-feedback";
import { createPortal } from "react-dom";
import { RulesObjectCard } from "./RulesObjectCard";
import { RulesInventoryEmpty } from "./RulesInventoryEmpty";
import { usePrincipalIdentity } from "../operations/principal-identity-query";
import {
  clearRulesDirectCard,
  clearRulesList,
  readRulesDialogSession,
  peekRulesDirectCard,
  rememberRulesDirectCard,
  type RulesCardSession,
  type RulesConfirmedCallback,
  type RulesConfirmedEvidence,
  type RulesDirectCard,
} from "./rules-card-session";
import {
  clearPolicyDraft,
  discardOtherPrincipalPolicyDraft,
  isPolicyForm,
  otherPrincipalPolicySubject,
  policySubject,
  type RulePolicyAction,
} from "./rules-policy-session";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_LIST_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadHint,
  useReadReveal,
  useReservedReadWait,
} from "../../shared/ui/read-reveal";
import { ReadWaitStatus } from "../../shared/ui/read-wait-status";
import { historyEntryKeyFromState } from "../../shared/navigation/history-entry";
import { rowHighlightClass } from "../../shared/ui/inventory-row-feedback";
import {
  orderRulesRows,
  useRulesCatalog,
  type RulesReadbackTarget,
  type RulesSection,
  type RulesTabView,
} from "./rules-inventory-data";
import { readRecognitionViewId } from "../../entities/rules/recognition-configuration";

type Section = RulesSection;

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

function sectionLabel(section: Section): string {
  return section === "recognition" ? RECOGNITION_LABEL : LABELS[section];
}

function FamilyNavigation({
  section,
  disabled = false,
  onSelect,
}: {
  readonly section: Section;
  readonly disabled?: boolean;
  readonly onSelect: (next: Section) => void;
}) {
  return (
    <nav className="mf-rules-nav mf-rules-five-sections" aria-label="规则分类">
      {SECTIONS.map((family) => {
        const recognition = family === "recognition";
        const label = sectionLabel(family);
        return (
          <button
            key={family}
            type="button"
            className={`mf-rules-card${section === family ? " is-active" : ""}`}
            aria-label={label}
            aria-describedby={`mf-rules-card-${family}-desc`}
            aria-current={section === family ? "page" : undefined}
            disabled={disabled}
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

function FamilyHeading({
  section,
  children,
}: {
  readonly section: Section;
  readonly children?: ReactNode;
}) {
  const recognition = section === "recognition";
  return (
    <div className="mf-rules-family-head">
      <h2 id="rules-family-title" tabIndex={-1}>
        {sectionLabel(section)}
      </h2>
      <p>
        {recognition
          ? "设置匹配条件、使用策略和目标媒体库。"
          : RULE_FAMILY_INVENTORY_DESCRIPTIONS[section]}
      </p>
      {children}
    </div>
  );
}

function Availability({
  reason,
  onRefresh,
  refreshing,
}: {
  readonly reason: "no_active" | "unavailable" | "malformed";
  readonly onRefresh: () => void;
  readonly refreshing: boolean;
}) {
  const noActive = reason === "no_active";
  return (
    <section className="mf-rules-state" aria-live="polite">
      <h2>
        {noActive
          ? "尚无 Active 配置"
          : reason === "malformed"
            ? "Active 配置无法读取"
            : "规则清单暂不可用"}
      </h2>
      <p>
        {noActive
          ? "默认配置尚未发布，请查看配置状态。"
          : "未更改配置。请在系统设置中查看状态。"}
      </p>
      <div className="mf-actions">
        <button
          type="button"
          className="mf-button mf-button-secondary"
          disabled={refreshing}
          onClick={onRefresh}
        >
          刷新
        </button>
        <Link className="mf-button mf-button-secondary" to="/configuration">
          打开配置页面排查
        </Link>
      </div>
    </section>
  );
}

function Inventory({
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
    <ScrollRegion
      className="mf-rules-table-wrap"
      scrollMemoryKey={`rules-inventory:${family}`}
      label="规则表格，可横向滚动"
      focusable
    >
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
            <tr
              key={item.id}
              data-rule-row={item.id}
              className={rowHighlightClass(
                undefined,
                item.id === highlightedId,
              )}
              data-updated={item.id === highlightedId ? "true" : undefined}
            >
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
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function RecognitionInventory({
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
    <ul className="mf-recognition-inventory" aria-label="识别配置清单">
      {rows.map((item) => (
        <li
          className={rowHighlightClass(
            "mf-recognition-row",
            item.id === highlightedId,
          )}
          key={item.id}
          data-rule-row={item.id}
          data-updated={item.id === highlightedId ? "true" : undefined}
        >
          <div className="mf-recognition-row-identity">
            <h3 title={item.name}>{item.name}</h3>
            <code title={item.id}>{item.id}</code>
          </div>
          <span
            className={item.enabled ? "mf-rule-enabled" : "mf-rule-disabled"}
          >
            {item.enabled ? "已启用" : "已停用"}
          </span>
          <div className="mf-rules-actions">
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

function RulesContinuation({
  tab,
  onContinue,
  onRetryTail,
  onRetryRebuild,
}: {
  readonly tab: RulesTabView;
  readonly onContinue: () => void;
  readonly onRetryTail: () => void;
  readonly onRetryRebuild: () => void;
}) {
  const edge = useRef<HTMLDivElement | null>(null);
  const waiting = useReadReveal(
    tab.loadingMore,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    tab.kind,
  );
  useEffect(() => {
    if (
      !tab.hasMore ||
      tab.tailError ||
      tab.loadingMore ||
      tab.rebuilding ||
      tab.rebuildError ||
      typeof IntersectionObserver !== "function"
    ) {
      return undefined;
    }
    const node = edge.current;
    if (node === null) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onContinue();
      },
      { rootMargin: "0px 0px 600px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [
    onContinue,
    tab.hasMore,
    tab.loadingMore,
    tab.nextAfter,
    tab.rebuildError,
    tab.rebuilding,
    tab.tailError,
  ]);
  if (!tab.hasMore && !tab.tailError && !tab.rebuildError && !tab.rebuilding) {
    return null;
  }
  return (
    <div className="mf-storage-continuation" role="status" aria-live="polite">
      {tab.rebuildError ? (
        <>
          <p>清单重建失败，已读取的内容仍可查看。</p>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onRetryRebuild}
          >
            重新加载
          </button>
        </>
      ) : tab.rebuilding ? (
        <p>正在重新读取清单。</p>
      ) : tab.tailError ? (
        <>
          <p>后续内容读取失败，已读取的内容仍可查看。</p>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={onRetryTail}
          >
            重新加载
          </button>
        </>
      ) : waiting ? (
        <p className="mf-wait-reveal">正在加载更多…</p>
      ) : null}
      <div
        ref={edge}
        className="mf-storage-continuation-edge"
        aria-hidden="true"
      />
    </div>
  );
}

let policyReturnNotice: (RecognitionNotice & { generation: number }) | null =
  null;

export function RulesWorkspacePage({
  editSession = null,
}: {
  readonly editSession?: RulesCardSession | null;
} = {}) {
  const token = useAuthToken();
  const authGeneration = useAuthGeneration();
  const restoring = useSessionStatus() === "restoring";
  const navigate = useNavigate();
  const principal = usePrincipalIdentity();
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  const rawSearch = useLocation({ select: (location) => location.searchStr });
  const historyEntryKey = useLocation({
    select: (location) =>
      location.pathname === "/rules" || location.pathname.startsWith("/rules/")
        ? historyEntryKeyFromState(location.state)
        : null,
  });
  const initialSection: Section = isRulesPolicyFamily(editSession?.family)
    ? editSession.family
    : readRulesSection(searchParams);
  const [section, setSection] = useState<Section>(initialSection);
  const previousSectionRef = useRef(initialSection);
  const cardGuardRef = useRef({ busy: false, confirming: false });
  const principalId = principal.resolved ? principal.principalId : null;
  const catalog = useRulesCatalog(
    token,
    section,
    authGeneration,
    historyEntryKey,
  );
  const activeTab = catalog.tabs[section];
  const earlyInitialPending =
    activeTab.phase === "idle" || activeTab.phase === "loading";
  const pageInitialBlocked = restoring || earlyInitialPending;
  const [shellRevealed, setShellRevealed] = useState(!pageInitialBlocked);
  if (!shellRevealed && !pageInitialBlocked) setShellRevealed(true);
  const showShell = shellRevealed || !pageInitialBlocked;
  const [initialDirect] = useState<RulesDirectCard | null>(() => {
    if (editSession !== null) return null;
    return peekRulesDirectCard();
  });
  const [recognitionCard, setRecognitionCard] = useState<{
    entry: RecognitionEntry;
    generation: number;
  } | null>(() => {
    if (editSession !== null) return null;
    if (initialDirect?.kind === "recognition") {
      return {
        entry: initialDirect.entry,
        generation: authGeneration,
      };
    }
    const editId =
      initialSection === "recognition"
        ? readRecognitionViewId(
            new URLSearchParams(rawSearch),
            "recognitionEdit",
          )
        : null;
    return editId === null
      ? null
      : {
          entry: { action: "edit", id: editId },
          generation: authGeneration,
        };
  });
  const [recognitionNotice, setRecognitionNotice] = useState<
    (RecognitionNotice & { generation: number; corner?: boolean }) | null
  >(() => {
    const message = policyReturnNotice;
    policyReturnNotice = null;
    return message;
  });
  const [policyCard, setPolicyCard] = useState<{
    entry: RulePolicyAction;
    generation: number;
  } | null>(() => {
    if (editSession !== null) {
      return { entry: editSession, generation: authGeneration };
    }
    if (initialDirect?.kind === "policy") {
      return { entry: initialDirect.session, generation: authGeneration };
    }
    if (initialSection !== "recognition") {
      const dialog = readRulesDialogSession(searchParams, initialSection);
      if (dialog !== null) return { entry: dialog, generation: authGeneration };
    }
    return null;
  });
  const [recognitionViewId, setRecognitionViewId] = useState<string | null>(
    () =>
      initialDirect?.kind === "recognition-view" ? initialDirect.id : null,
  );
  const directConsumed = useRef(false);
  const recognitionRecovery = recognitionLoginRecovery(principalId);

  useEffect(() => {
    if (directConsumed.current || token === null) return;
    directConsumed.current = true;
    if (editSession !== null) {
      rememberRulesDirectCard({ kind: "policy", session: editSession });
      void navigate({
        to: "/rules",
        search: rulesSectionSearch(editSession.family),
        replace: true,
        resetScroll: false,
      });
      return;
    }
    if (initialDirect !== null) {
      clearRulesDirectCard();
      if (initialDirect.kind === "recognition-view") {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- A direct view entry selects its own family list.
        setSection("recognition");
        return;
      }
      const nextSection =
        initialDirect.kind === "recognition"
          ? "recognition"
          : initialDirect.session.family;
      setSection(nextSection);
      return;
    }
    const params = new URLSearchParams(rawSearch);
    const recognitionEditId = readRecognitionViewId(params, "recognitionEdit");
    const dialog =
      initialSection === "recognition"
        ? null
        : readRulesDialogSession(searchParams, initialSection);
    const hasView = params.has("view");
    if (recognitionEditId !== null) {
      setRecognitionCard({
        entry: { action: "edit", id: recognitionEditId },
        generation: authGeneration,
      });
      setSection("recognition");
      void navigate({
        to: "/rules",
        search: {},
        replace: true,
        resetScroll: false,
      });
    } else if (dialog !== null) {
      setPolicyCard({ entry: dialog, generation: authGeneration });
      void navigate({
        to: "/rules",
        search: rulesSectionSearch(initialSection),
        replace: true,
        resetScroll: false,
      });
    } else if (hasView) {
      params.delete("view");
      const search = Object.fromEntries(params.entries());
      void navigate({
        to: "/rules",
        search,
        replace: true,
        resetScroll: false,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const onCardGuardChange = useCallback(
    (state: { readonly busy: boolean; readonly confirming: boolean }) => {
      cardGuardRef.current = state;
    },
    [],
  );

  useEffect(() => {
    const previous = previousSectionRef.current;
    previousSectionRef.current = initialSection;
    if (previous === initialSection) return;
    setSection(initialSection);
    if (cardGuardRef.current.busy || cardGuardRef.current.confirming) return;
    if (policyCard !== null && principalId !== null) {
      if (isPolicyForm(policyCard.entry)) {
        clearPolicyDraft(principalId, policyCard.entry);
      }
    }
    clearRulesList();
    clearRulesDirectCard();
    setPolicyCard(null);
    setRecognitionCard(null);
    setRecognitionViewId(null);
    // The catalog/handlers are stable for this workspace session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSection]);

  useEffect(() => {
    if (recognitionNotice === null) return;
    const timer = window.setTimeout(() => setRecognitionNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [recognitionNotice]);

  useEffect(() => {
    if (principalId === null) return;
    const other = otherPrincipalPolicySubject(principalId);
    if (other === null) return;
    discardOtherPrincipalPolicyDraft(principalId);
    if (policyCard !== null && policySubject(policyCard.entry) === other) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- A foreign principal's retained card is discarded.
      setPolicyCard(null);
    }
  }, [principalId, policyCard]);

  const dismissNotice = useCallback(() => setRecognitionNotice(null), []);

  const goToSection = (next: Section) => {
    clearRulesList();
    clearRulesDirectCard();
    setPolicyCard(null);
    setRecognitionCard(null);
    setRecognitionViewId(null);
    setRecognitionNotice(null);
    setSection(next);
    void navigate({
      to: "/rules",
      search: rulesSectionSearch(next),
      resetScroll: false,
    });
  };

  const openPolicy = (entry: RulePolicyAction) => {
    dismissNotice();
    setRecognitionCard(null);
    setRecognitionViewId(null);
    setPolicyCard({ entry, generation: authGeneration });
  };

  const openCreate = (family: RuleFormFamily) => {
    openPolicy({ mode: "create", family });
  };

  const openCopy = (family: RuleFormFamily, sourceId: string) => {
    openPolicy({ mode: "copy", family, sourceId });
  };

  const openEdit = (family: RuleFormFamily, objectId: string) => {
    openPolicy({ mode: "edit", family, objectId });
  };

  const openRecognition = (entry: RecognitionEntry) => {
    if (principalId === null) return;
    dismissNotice();
    setPolicyCard(null);
    setRecognitionViewId(null);
    setRecognitionCard({ entry, generation: authGeneration });
  };

  const openView = (id: string) => {
    dismissNotice();
    setPolicyCard(null);
    setRecognitionCard(null);
    setRecognitionViewId(id);
  };

  const closeRecognition = () => {
    clearRecognitionLoginRecovery(principalId);
    setRecognitionCard(null);
    catalog.exitCompleteReadback();
  };

  const closePolicy = () => {
    setPolicyCard(null);
    catalog.exitCompleteReadback();
  };

  const closeView = () => {
    setRecognitionViewId(null);
    catalog.exitCompleteReadback();
  };

  const onRecognitionOutcome = (message: RecognitionNotice) => {
    setRecognitionNotice({
      ...message,
      generation: authGeneration,
      corner: message.tone !== undefined,
    });
  };

  const onPolicyOutcome = (
    message: RecognitionNotice,
    reread: boolean,
    removed?: boolean,
  ) => {
    if (editSession !== null)
      policyReturnNotice = { ...message, generation: authGeneration };
    void reread;
    void removed;
    onRecognitionOutcome(message);
  };

  const beginRulesReadback = useCallback(
    (
      resultSection: Section,
      target: {
        readonly id: string;
        readonly action:
          "create" | "edit" | "copy" | "enable" | "disable" | "remove";
        readonly sourceId?: string | null;
        readonly expected?: RulesConfirmedEvidence;
      },
      result: Parameters<RulesConfirmedCallback>[0],
      allowRefusalReadback: boolean,
    ) => {
      const success = result.state === "COMMITTED";
      const refusalReadback =
        allowRefusalReadback &&
        result.state === "NOT_COMMITTED" &&
        (result.code === "configuration_version_conflict" ||
          result.code === "configuration_unavailable" ||
          result.code === "rules_object_not_found");
      if (!success && !refusalReadback) return;
      const readbackTarget: RulesReadbackTarget = {
        section: resultSection,
        id: target.id,
        action: target.action,
        sourceId: target.sourceId ?? null,
        ...(target.expected === undefined
          ? {}
          : {
              expected: {
                ...(target.expected.name === undefined
                  ? {}
                  : { name: target.expected.name }),
                ...(target.expected.enabled === undefined
                  ? {}
                  : { enabled: target.expected.enabled }),
              },
            }),
      };
      catalog.beginReadback(readbackTarget);
    },
    [catalog],
  );

  const recognitionConfirmed: RulesConfirmedCallback = (result, target) => {
    const form =
      target.action === "create" ||
      target.action === "copy" ||
      target.action === "edit";
    beginRulesReadback(
      section,
      target,
      result,
      !form ||
        (result.state === "NOT_COMMITTED" &&
          result.code === "rules_object_not_found"),
    );
  };
  const policyConfirmed: RulesConfirmedCallback = (result, target) => {
    const form =
      target.action === "create" ||
      target.action === "copy" ||
      target.action === "edit";
    beginRulesReadback(
      section,
      target,
      result,
      !form ||
        (result.state === "NOT_COMMITTED" &&
          result.code === "rules_object_not_found"),
    );
  };
  const beginCatalogReadback = catalog.beginReadback;
  const beginMissingReadback = useCallback(
    (id: string) => {
      beginCatalogReadback({
        section,
        id,
        action: "refresh",
      });
    },
    [beginCatalogReadback, section],
  );
  const beginRecognitionMissing = useCallback(
    (target: { readonly id: string }) => beginMissingReadback(target.id),
    [beginMissingReadback],
  );
  const beginPolicyMissing = useCallback(
    (target: { readonly id: string }) => beginMissingReadback(target.id),
    [beginMissingReadback],
  );

  const authorityError =
    activeTab.phase === "error" &&
    activeTab.error instanceof ApiReadError &&
    (activeTab.error.category === "unauthorized" ||
      activeTab.error.category === "forbidden");
  const boundaryQuery = {
    data:
      activeTab.phase === "ready" || activeTab.phase === "error"
        ? activeTab
        : undefined,
    isPending:
      activeTab.phase === "idle" || activeTab.phase === "loading" || restoring,
    isError: authorityError,
    error: activeTab.error,
    isFetching:
      activeTab.phase === "loading" ||
      activeTab.retrying ||
      activeTab.loadingMore ||
      activeTab.rebuilding,
    refetch: async () => {
      catalog.retryMain(section);
    },
  };
  const initialPending =
    activeTab.phase === "idle" || activeTab.phase === "loading";
  const navigationLocked = restoring || initialPending;
  const pageWaitScope = `rules-page|${authGeneration}|${section}`;
  const pageWait = useReadHint(
    !showShell,
    READ_REVEAL_LIST_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    pageWaitScope,
  );
  const pageWaitRef = useRef<HTMLElement | null>(null);
  const pageWaitSlot = useReservedReadWait(
    pageWait.visible,
    pageWaitScope,
    pageWaitRef,
  );
  const sectionWaitScope = `${section}|${authGeneration}|section`;
  const sectionWait = useReadHint(
    showShell && initialPending,
    READ_REVEAL_LIST_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
    sectionWaitScope,
  );
  const sectionWaitRef = useRef<HTMLElement | null>(null);
  const sectionWaitSlot = useReservedReadWait(
    sectionWait.visible,
    sectionWaitScope,
    sectionWaitRef,
  );

  const readbackActive =
    catalog.readback.exitComplete && catalog.readback.phase !== "idle";
  const readbackWaiting =
    readbackActive &&
    catalog.readback.phase === "reading" &&
    catalog.readback.showWaiting;
  const readbackFailed = readbackActive && catalog.readback.phase === "failed";

  const displayRows = useMemo(() => {
    if (activeTab.kind === "policy") {
      return orderRulesRows(activeTab.rows, activeTab.placement);
    }
    return orderRulesRows(activeTab.rows, activeTab.placement);
  }, [activeTab]);

  const highlightedId =
    activeTab.phase === "ready" ? activeTab.highlightedId : null;

  const label = sectionLabel(section);
  const canManage =
    activeTab.kind === "recognition"
      ? activeTab.canManage === true && principalId !== null
      : (activeTab.model?.canManage ?? false);

  const blockActivation = catalog.readback.blockInteractions;
  const captureGuard = {
    onClickCapture: blockActivation
      ? (event: React.MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
        }
      : undefined,
    onKeyDownCapture: blockActivation
      ? (event: React.KeyboardEvent) => {
          if (
            event.key === "Enter" ||
            event.key === " " ||
            event.key === "Spacebar"
          ) {
            event.preventDefault();
            event.stopPropagation();
          }
        }
      : undefined,
  };

  const listReadbackRegion = readbackFailed ? (
    <div className="mf-rules-state" role="status">
      <StatusBanner variant="error" title="清单读取失败">
        <p>本次操作结果已确认；当前清单没有读回。</p>
        <div className="mf-actions">
          <button
            type="button"
            className="mf-button mf-button-secondary"
            onClick={catalog.retryReadback}
          >
            重新读取
          </button>
        </div>
      </StatusBanner>
    </div>
  ) : readbackWaiting ? (
    <div className="mf-rules-state" role="status">
      <StatusBanner variant="info" title="正在读回清单">
        <p>正在读取本次操作后的当前规则清单。</p>
      </StatusBanner>
    </div>
  ) : null;

  const unavailableReason =
    activeTab.kind === "policy" &&
    activeTab.phase === "ready" &&
    activeTab.model !== null &&
    !activeTab.model.available
      ? (activeTab.model.reason ?? "unavailable")
      : activeTab.phase === "error" &&
          activeTab.error instanceof ApiReadError &&
          (activeTab.error as { code?: string }).code ===
            "configuration_unavailable"
        ? "unavailable"
        : null;

  const mainFailure =
    activeTab.phase === "error" &&
    !authorityError &&
    unavailableReason === null;

  return (
    <section className="mf-rules-page mf-rules-workspace" {...captureGuard}>
      {recognitionNotice &&
        createPortal(
          <div
            className={`mf-storage-success-feedback${recognitionNotice.corner ? " is-corner" : ""}`}
          >
            <div
              className={`mf-storage-success-toast${recognitionNotice.tone ? " is-warning" : ""}`}
              role={recognitionNotice.tone === "error" ? "alert" : "status"}
            >
              {recognitionNotice.tone === "warning" ||
              recognitionNotice.tone === "error" ? null : (
                <span aria-hidden="true">✓</span>
              )}
              <span>{recognitionNotice.message}</span>
            </div>
          </div>,
          document.body,
        )}
      <ReadWaitStatus
        hint={pageWait}
        slot={pageWaitSlot}
        elementRef={pageWaitRef}
        title="正在读取 Active 规则..."
        className="mf-rules-entry-wait"
      >
        <p>读取当前 Active 配置中的规则清单。</p>
      </ReadWaitStatus>
      {showShell ? (
        <>
          <PageHeader
            className="mf-rules-header"
            title={RULES_WORKSPACE_TITLE}
            headingLevel={1}
            description="配置媒体识别与整理策略。"
          />
          <FamilyNavigation
            section={section}
            disabled={navigationLocked}
            onSelect={goToSection}
          />
          <AuthorizedReadBoundary
            query={boundaryQuery}
            unavailableTitle="整理规则暂不可用"
          >
            {() => {
              if (restoring) return null;
              if (initialPending) {
                return (
                  <section
                    className="mf-rules-family"
                    aria-labelledby="rules-family-title"
                  >
                    <FamilyHeading section={section} />
                    <ReadWaitStatus
                      hint={sectionWait}
                      slot={sectionWaitSlot}
                      elementRef={sectionWaitRef}
                      title="正在读取 Active 规则..."
                      className="mf-rules-entry-wait"
                    >
                      <p>读取当前 Active 配置中的规则清单。</p>
                    </ReadWaitStatus>
                  </section>
                );
              }
              if (unavailableReason !== null) {
                return (
                  <section
                    className="mf-rules-family"
                    aria-labelledby="rules-family-title"
                  >
                    <FamilyHeading section={section} />
                    <Availability
                      reason={unavailableReason}
                      onRefresh={() => catalog.retryMain(section)}
                      refreshing={activeTab.retrying}
                    />
                  </section>
                );
              }
              if (mainFailure) {
                return (
                  <section
                    className="mf-rules-family"
                    aria-labelledby="rules-family-title"
                  >
                    <FamilyHeading section={section}>
                      <button
                        type="button"
                        className="mf-button mf-button-primary mf-rules-add"
                        disabled
                        title="无法确认添加资格，请重新读取当前清单。"
                      >
                        <span aria-hidden="true">+</span> 添加{label}
                      </button>
                    </FamilyHeading>
                    <div className="mf-rules-state" role="alert">
                      <p>暂时无法读取{label}清单。</p>
                      <button
                        type="button"
                        className="mf-button mf-button-secondary"
                        disabled={activeTab.retrying}
                        onClick={() => catalog.retryMain(section)}
                      >
                        重新读取
                      </button>
                    </div>
                  </section>
                );
              }
              const canAdd = canManage;
              return (
                <section
                  className="mf-rules-family"
                  aria-labelledby="rules-family-title"
                >
                  <FamilyHeading section={section}>
                    {canAdd && (
                      <button
                        type="button"
                        className="mf-button mf-button-primary mf-rules-add"
                        data-rules-list-entry={
                          section === "recognition" ? "add" : "add"
                        }
                        onClick={() =>
                          section === "recognition"
                            ? openRecognition({ action: "create" })
                            : openPolicy({ mode: "create", family: section })
                        }
                      >
                        <span aria-hidden="true">+</span> 添加{label}
                      </button>
                    )}
                  </FamilyHeading>
                  {listReadbackRegion ? (
                    listReadbackRegion
                  ) : activeTab.kind === "recognition" ? (
                    <>
                      <RecognitionInventory
                        rows={
                          displayRows as readonly RecognitionConfigurationRow[]
                        }
                        canManage={canManage}
                        highlightedId={highlightedId}
                        onView={openView}
                        onAction={
                          canManage && principalId !== null
                            ? openRecognition
                            : undefined
                        }
                      />
                      <RulesContinuation
                        tab={activeTab}
                        onContinue={() => catalog.continueSection(section)}
                        onRetryTail={() => catalog.retryTail(section)}
                        onRetryRebuild={() => catalog.retryRebuild(section)}
                      />
                    </>
                  ) : (
                    <>
                      <Inventory
                        family={section as RulesPolicyFamily}
                        items={
                          displayRows as unknown as readonly RuleInventoryItem[]
                        }
                        model={
                          activeTab.model ??
                          ({
                            actions: {},
                          } as unknown as RulesWorkspaceModel)
                        }
                        canManage={canManage}
                        highlightedId={highlightedId}
                        onAdd={openCreate}
                        onCopy={openCopy}
                        onEdit={openEdit}
                        onLifecycle={openPolicy}
                      />
                      <RulesContinuation
                        tab={activeTab}
                        onContinue={() => catalog.continueSection(section)}
                        onRetryTail={() => catalog.retryTail(section)}
                        onRetryRebuild={() => catalog.retryRebuild(section)}
                      />
                    </>
                  )}
                </section>
              );
            }}
          </AuthorizedReadBoundary>
        </>
      ) : null}
      {recognitionViewId !== null && (
        <RecognitionConfigurationView
          key={recognitionViewId}
          objectId={recognitionViewId}
          observedActive={
            activeTab.active === null
              ? null
              : {
                  version: activeTab.active.version,
                  sequence: activeTab.active.sequence,
                }
          }
          onClose={closeView}
          onMissingOpen={beginMissingReadback}
        />
      )}
      {recognitionCard !== null &&
        recognitionCard.generation === authGeneration &&
        principalId !== null && (
          <RecognitionConfigurationCard
            key={JSON.stringify([
              authGeneration,
              recognitionCard.entry.action,
              recognitionCard.entry.id,
            ])}
            entry={recognitionCard.entry}
            token={token}
            principal={principalId}
            canManage={canManage}
            observedActive={
              activeTab.active === null
                ? null
                : {
                    status: "ACTIVE",
                    version: activeTab.active.version,
                    sequence: activeTab.active.sequence,
                  }
            }
            recovery={
              recognitionRecovery?.entry.action ===
                recognitionCard.entry.action &&
              recognitionRecovery.entry.id === recognitionCard.entry.id
                ? recognitionRecovery
                : null
            }
            onClose={closeRecognition}
            onConfirmed={recognitionConfirmed}
            onOpeningMissing={beginRecognitionMissing}
            onOutcome={onRecognitionOutcome}
            onGuardChange={onCardGuardChange}
          />
        )}
      {policyCard !== null && policyCard.generation === authGeneration && (
        <RulesObjectCard
          key={`${authGeneration}|${principalId ?? ""}|${policySubject(policyCard.entry)}`}
          session={policyCard.entry}
          token={token}
          principal={principalId ?? ""}
          canManage={canManage}
          onClose={closePolicy}
          onConfirmed={policyConfirmed}
          onOpeningMissing={beginPolicyMissing}
          onOutcome={onPolicyOutcome}
          onGuardChange={onCardGuardChange}
          onDraftRuleAdded={(name) =>
            setRecognitionNotice({
              message: `已添加「${name}」到草稿`,
              generation: authGeneration,
            })
          }
          observedActive={
            activeTab.active === null
              ? null
              : {
                  status: "ACTIVE",
                  version: activeTab.active.version,
                  sequence: activeTab.active.sequence,
                }
          }
        />
      )}
    </section>
  );
}

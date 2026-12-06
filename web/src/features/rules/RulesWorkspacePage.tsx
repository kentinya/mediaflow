import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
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
  useAuthGeneration,
  useAuthToken,
  useRejected,
  useSessionStatus,
} from "../../shared/api/auth-context";
import { fetchRulesInventory } from "../../shared/api/api-client";
import { ApiReadError } from "../../shared/api/api-errors";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { AuthStateBanner } from "../../shared/auth/AuthStateBanner";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  isRulesPolicyFamily,
  RULES_POLICY_FAMILIES,
  RULE_FAMILY_CARD_DESCRIPTIONS,
  RULE_FAMILY_INVENTORY_DESCRIPTIONS,
  RULE_FAMILY_LABELS as LABELS,
  RULES_WORKSPACE_TITLE,
  type RuleInventoryItem,
  type RulesWorkspaceModel,
  type RulesPolicyFamily,
} from "../../entities/rules/rules-workspace";
import type { RuleFormFamily } from "../../entities/rules/rules-form";
import {
  RecognitionConfigurationInventory,
  RecognitionConfigurationView,
  useRecognitionInventory,
} from "./RecognitionConfigurationRead";
import { readRecognitionViewId } from "../../entities/rules/recognition-configuration";
import type { RecognitionEntry } from "../../entities/rules/recognition-editor";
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
  clearRulesList,
  peekRulesList,
  readRulesDialogSession,
  rememberRulesList,
  rulesDialogSearch,
  rulesCardSubject,
  type RulesCardSession,
} from "./rules-card-session";
import {
  discardOtherPrincipalPolicyDraft,
  otherPrincipalPolicySubject,
  policySubject,
  type RulePolicyAction,
} from "./rules-policy-session";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { useReadReveal } from "../../shared/ui/read-reveal";

declare module "@tanstack/history" {
  interface HistoryState {
    rulesViewOpenedFromList?: boolean;
  }
}

type Section = "recognition" | RulesPolicyFamily;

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
  pending,
}: {
  readonly section: Section;
  readonly onSelect: (next: Section) => void;
  readonly pending: boolean;
}) {
  return (
    <nav
      className="mf-rules-nav mf-rules-five-sections"
      aria-label="规则分类"
      aria-hidden={pending || undefined}
    >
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
            disabled={pending}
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
  pending,
}: {
  readonly section: Section;
  readonly children?: ReactNode;
  readonly pending?: boolean;
}) {
  const recognition = section === "recognition";
  return (
    <div className="mf-rules-family-head" aria-hidden={pending || undefined}>
      <h2 id="rules-family-title" tabIndex={-1}>
        {recognition ? RECOGNITION_LABEL : LABELS[section]}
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

function Inventory({
  family,
  items,
  model,
  canManage,
  onAdd,
  onCopy,
  onEdit,
  onLifecycle,
}: {
  readonly family: RulesPolicyFamily;
  readonly items: readonly RuleInventoryItem[];
  readonly model: RulesWorkspaceModel;
  readonly canManage: boolean;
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
    <>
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
    </>
  );
}

let policyReturnNotice: (RecognitionNotice & { generation: number }) | null =
  null;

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
  const authGeneration = useAuthGeneration();
  const rejected = useRejected();
  const restoring = useSessionStatus() === "restoring";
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
    (RecognitionNotice & { generation: number; draftRule?: boolean }) | null
  >(() => {
    const message = policyReturnNotice;
    policyReturnNotice = null;
    return message;
  });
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

  const [policyCard, setPolicyCard] = useState<{
    entry: RulePolicyAction;
    generation: number;
  } | null>(null);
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
  const staleRead =
    query.isError && query.data !== undefined && hasCurrentReadAccess;
  const boundaryQuery = staleRead ? { ...query, isError: false } : query;
  const recognitionInventory = useRecognitionInventory(
    section === "recognition",
    hasCurrentReadAccess && query.data?.available ? query.data.active : null,
  );
  const recognitionReturnFocus = useRef<{
    generation: number;
    entry: string | null;
  } | null>(null);
  useEffect(() => {
    const pending = recognitionReturnFocus.current;
    if (pending === null) return;
    if (
      pending.generation !== authGeneration ||
      section !== "recognition" ||
      recognitionInventory.error
    ) {
      recognitionReturnFocus.current = null;
      return;
    }
    if (
      recognitionEntry !== null ||
      viewId !== null ||
      recognitionInventory.rows === undefined ||
      recognitionInventory.isFetching
    )
      return;
    // When a publication replaces the list during close, the modal's
    // immediate return falls back to the heading. Only hand it back from
    // there (or the body), not from a control the operator moved to.
    const frame = window.requestAnimationFrame(() => {
      if (recognitionReturnFocus.current !== pending) return;
      recognitionReturnFocus.current = null;
      const focused = document.activeElement;
      if (focused !== document.body && focused?.id !== "rules-family-title")
        return;
      const entry = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".mf-recognition-inventory [data-rules-list-entry]",
        ),
      ).find((entry) => entry.dataset.rulesListEntry === pending.entry);
      (entry ?? document.getElementById("rules-family-title"))?.focus({
        preventScroll: true,
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    authGeneration,
    section,
    recognitionEntry,
    viewId,
    recognitionInventory.rows,
    recognitionInventory.isFetching,
    recognitionInventory.error,
  ]);
  const showFrame = restoring || (token !== null && !boundaryQuery.isError);
  const opening = showFrame && (restoring || query.data === undefined);
  const showInventoryWait = useReadReveal(opening);

  // The one open card subject, strictly bounded by mode + family + ID.
  const addressedPolicy =
    editSession ??
    (section === "recognition"
      ? null
      : readRulesDialogSession(searchParams, section));
  const otherPolicySubject =
    principalId === null ? null : otherPrincipalPolicySubject(principalId);
  const foreignCard =
    addressedPolicy !== null &&
    rulesCardSubject(addressedPolicy) === otherPolicySubject;
  const policyEntry = foreignCard
    ? null
    : (addressedPolicy ??
      (policyCard?.generation === authGeneration &&
      policyCard.entry.family === section
        ? policyCard.entry
        : null));
  useEffect(() => {
    if (principalId === null || otherPolicySubject === null) return;
    discardOtherPrincipalPolicyDraft(principalId);
    if (foreignCard)
      void navigate({
        to: "/rules",
        search: rulesSectionSearch(section),
        replace: true,
        resetScroll: false,
      });
  }, [principalId, otherPolicySubject, foreignCard, navigate, section]);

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
    if (editSession !== null || policyEntry !== null) return;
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
    if (policyEntry !== null) return;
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
  }, [policyEntry]);

  const goToSection = (next: Section) => {
    recognitionReturnFocus.current = null;
    setPolicyCard(null);
    setRecognitionCard(null);
    setRecognitionNotice(null);
    clearRulesList();
    void navigate({
      to: "/rules",
      search: rulesSectionSearch(next),
      resetScroll: false,
    });
  };

  const rememberListPosition = (
    focusEntry: string,
    focusObjectId: string | null,
  ) => {
    rememberRulesList({ scrollY: window.scrollY, focusEntry, focusObjectId });
  };

  const openPolicy = (entry: RulePolicyAction) => {
    setRecognitionNotice(null);
    setPolicyCard({ entry, generation: authGeneration });
  };

  const openCreate = (family: RuleFormFamily, focusEntry = "add") => {
    setRecognitionNotice(null);
    rememberListPosition(focusEntry, null);
    void navigate({
      to: "/rules",
      search: rulesDialogSearch({ mode: "create", family }),
      resetScroll: false,
    });
  };

  const openCopy = (family: RuleFormFamily, sourceId: string) => {
    setRecognitionNotice(null);
    rememberListPosition(`copy:${sourceId}`, null);
    void navigate({
      to: "/rules",
      search: rulesDialogSearch({ mode: "copy", family, sourceId }),
      resetScroll: false,
    });
  };

  const openEdit = (family: RuleFormFamily, objectId: string) => {
    setRecognitionNotice(null);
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
    recognitionReturnFocus.current = null;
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

  const onRecognitionCardOutcome = (
    message: RecognitionNotice,
    reread: boolean,
    removed?: boolean,
  ) => {
    if (reread && recognitionEntry?.id !== undefined) {
      const { action, id } = recognitionEntry;
      recognitionReturnFocus.current = {
        generation: authGeneration,
        entry: removed
          ? null
          : `${action === "enable" || action === "disable" ? "toggle" : action}:${id}`,
      };
    }
    onRecognitionOutcome(message, reread, removed);
  };

  const openView = (id: string) => {
    recognitionReturnFocus.current = null;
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

  const closePolicy = () => {
    setPolicyCard(null);
    if (addressedPolicy !== null) closeCard();
  };

  const onPolicyOutcome = (
    message: RecognitionNotice,
    reread: boolean,
    removed?: boolean,
  ) => {
    if (editSession !== null)
      policyReturnNotice = { ...message, generation: authGeneration };
    onRecognitionOutcome(message, reread, removed);
  };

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
        (!recognitionNotice.draftRule || policyEntry !== null) &&
        createPortal(
          <div
            className={
              recognitionNotice.draftRule
                ? "mf-storage-success-feedback"
                : "mf-recognition-toast-position"
            }
          >
            <div
              className={
                recognitionNotice.draftRule
                  ? "mf-storage-success-toast"
                  : `mf-recognition-toast ${recognitionNotice.tone ?? ""}`
              }
              role={recognitionNotice.tone === "error" ? "alert" : "status"}
            >
              {recognitionNotice.tone !== "warning" && (
                <span aria-hidden="true">
                  {recognitionNotice.tone === "error" ? "×" : "✓"}
                </span>
              )}
              {recognitionNotice.draftRule ? (
                <span>{recognitionNotice.message}</span>
              ) : (
                recognitionNotice.message
              )}
            </div>
          </div>,
          document.body,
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
      {showFrame && (
        <>
          <PageHeader
            className="mf-rules-header"
            title={RULES_WORKSPACE_TITLE}
            headingLevel={1}
            description="配置媒体识别与整理策略。"
          />
          <FamilyNavigation
            section={section}
            onSelect={goToSection}
            pending={opening}
          />
        </>
      )}
      {opening && (
        <div className="mf-rules-family">
          <FamilyHeading section={section} pending />
          <div className="mf-rules-entry-wait">
            {showInventoryWait && (
              <p className="mf-wait-reveal" role="status">
                正在读取 Active 规则...
              </p>
            )}
          </div>
        </div>
      )}
      {!restoring && (
        <AuthorizedReadBoundary
          query={boundaryQuery}
          unavailableTitle="整理规则暂不可用"
        >
          {({ data, isPending }) => {
            if (isPending || data === undefined) return null;
            if (!data.available) return <Availability model={data} />;
            const recognition = section === "recognition";
            const label = recognition ? RECOGNITION_LABEL : LABELS[section];
            return (
              <>
                <section
                  className="mf-rules-family"
                  aria-labelledby="rules-family-title"
                >
                  <FamilyHeading section={section}>
                    {data.canManage &&
                      (recognition || data.actions[section].create) && (
                        <button
                          type="button"
                          className="mf-button mf-button-primary mf-rules-add"
                          data-rules-list-entry={
                            recognition ? undefined : "add"
                          }
                          disabled={recognition && principalId === null}
                          onClick={() =>
                            recognition
                              ? openRecognition({ action: "create" })
                              : openCreate(section)
                          }
                        >
                          <span aria-hidden="true">+</span> 添加{label}
                        </button>
                      )}
                  </FamilyHeading>
                  {recognition ? (
                    <RecognitionConfigurationInventory
                      query={recognitionInventory}
                      expectedRows={
                        data.sections.recognitionConfigurations.length
                      }
                      onView={openView}
                      onAction={
                        data.canManage && principalId !== null
                          ? openRecognition
                          : undefined
                      }
                    />
                  ) : (
                    <Inventory
                      family={section}
                      items={data.sections[section]}
                      model={data}
                      canManage={data.canManage}
                      onAdd={openCreate}
                      onCopy={openCopy}
                      onEdit={openEdit}
                      onLifecycle={openPolicy}
                    />
                  )}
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
                  data?.canManage && (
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
                      onOutcome={onRecognitionCardOutcome}
                    />
                  )}
              </>
            );
          }}
        </AuthorizedReadBoundary>
      )}
      {policyEntry !== null &&
        principalId !== null &&
        hasCurrentReadAccess &&
        query.data !== undefined && (
          <RulesObjectCard
            key={`${authGeneration}|${principalId}|${policySubject(policyEntry)}`}
            session={policyEntry}
            token={token}
            principal={principalId}
            canManage={query.data.canManage}
            onClose={closePolicy}
            onOutcome={onPolicyOutcome}
            onDraftRuleAdded={(name) =>
              setRecognitionNotice({
                message: `已添加「${name}」到草稿`,
                generation: authGeneration,
                draftRule: true,
              })
            }
            observedActive={query.data.active}
          />
        )}
    </section>
  );
}

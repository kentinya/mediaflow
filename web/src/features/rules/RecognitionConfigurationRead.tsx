/**
 * The read-only `查看` card of one published recognition configuration.
 *
 * The opening follows the approved Rules design: the first half second shows
 * nothing at all, a read that is ready inside that window opens the complete
 * card directly, a slow read opens one compact 424×194 loading card that stays
 * at least half a second and then grows into the real details on that same card,
 * and a read still outstanding after eight seconds reports 加载超时. One
 * opening produces exactly one outcome; closing cancels it, and any answer
 * that arrives afterwards is dropped instead of opening a stale card.
 *
 * Once the details are on screen the card keeps them. A newer Active observed
 * by the surrounding inventory rereads the same ID along the existing detail
 * GET; only that answer replaces the body, and the proven body stays labelled
 * as no longer current until it does. A read failure never rewrites the
 * configuration.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchRecognitionConfiguration,
  fetchRecognitionConfigurations,
} from "../../shared/api/recognition-configuration-api";
import { type RulesRead } from "../../shared/api/rules-api-request";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { ApiReadError } from "../../shared/api/api-errors";
import { useAuthorizedReadAuthorityRecovery } from "../../shared/auth/AuthorizedReadBoundary";
import { useExpiredSignIn } from "../../shared/auth/form-sign-in";
import { Icon } from "../../shared/ui/Icons";
import {
  ModalCardShell,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { ScrollRegion } from "../../shared/ui/scroll-area";
import {
  READ_REVEAL_DELAY_MS,
  READ_REVEAL_MINIMUM_MS,
  useReadReveal,
} from "../../shared/ui/read-reveal";
import { useSilentOpeningEscape } from "../../shared/ui/opening-escape";
import {
  RECOGNITION_POLICY_FIELDS,
  type RecognitionCondition,
  type RecognitionConfigurationDetail,
  type RecognitionConfigurationIndex,
  type RecognitionConfigurationView as RecognitionConfigurationRead,
} from "../../entities/rules/recognition-configuration";
import {
  RECOGNITION_ACTION_LABELS,
  type RecognitionAction,
  type RecognitionEntry,
} from "../../entities/rules/recognition-editor";
import {
  CONDITION_FIELD_LABELS,
  LOGICAL_OPERATOR_LABELS,
  OPERATOR_LABELS,
} from "../../entities/rules/recognition-condition-labels";
import {
  startCardOpening,
  type CardOpeningOutcome,
} from "../../shared/ui/card-opening";
import { RulesInventoryEmpty } from "./RulesInventoryEmpty";
import "./recognition-configuration.css";

/** How long the leaving loading mark stays for its own 240 ms exit. */
const OPENING_CROSSFADE_MS = 260;

class RecognitionReadError extends ApiReadError {
  constructor(readonly status: number) {
    super(
      status === 401
        ? "unauthorized"
        : status === 403
          ? "forbidden"
          : "unavailable",
    );
  }
}

function readModel<T>(result: RulesRead<T>): T {
  if (!result.ok) throw new RecognitionReadError(result.status);
  return result.model;
}

function EnabledState({ enabled }: { readonly enabled: boolean }) {
  return (
    <span className={enabled ? "mf-rule-enabled" : "mf-rule-disabled"}>
      {enabled ? "已启用" : "已停用"}
    </span>
  );
}

export function useRecognitionInventory(
  visible: boolean,
  observedActive: RecognitionConfigurationIndex["active"] | null,
) {
  const token = useAuthToken();
  const generation = useAuthGeneration();
  const workspaceId = useId();
  const enabled = token !== null && visible && observedActive !== null;
  const isOlder = (active: RecognitionConfigurationIndex["active"]) =>
    observedActive !== null &&
    (active.version < observedActive.version ||
      active.sequence < observedActive.sequence);
  const query = useQuery({
    // Tabs share the read, but a new workspace cannot join an old in-flight read.
    queryKey: [
      "rules-recognition-configurations",
      token,
      generation,
      workspaceId,
    ],
    queryFn: async () => {
      const index = readModel(await fetchRecognitionConfigurations(token));
      if (isOlder(index.active)) throw new RecognitionReadError(503);
      return index;
    },
    enabled,
    retry: false,
    gcTime: 0,
    refetchInterval: 5000,
  });
  useAuthorizedReadAuthorityRecovery(query);
  const obsolete = query.data !== undefined && isOlder(query.data.active);
  const { error, isFetching, refetch } = query;
  useEffect(() => {
    // The workspace can observe a publication while a list read is in flight.
    // Finish that read before requesting the newer revision.
    if (enabled && obsolete && !isFetching && error === null) void refetch();
  }, [enabled, obsolete, isFetching, error, refetch]);
  return {
    rows: obsolete ? undefined : query.data?.items,
    error,
    isFetching,
    refetch,
  };
}

export function RecognitionConfigurationInventory({
  query,
  expectedRows,
  onView,
  onAction,
}: {
  readonly query: ReturnType<typeof useRecognitionInventory>;
  readonly expectedRows: number;
  readonly onView: (id: string) => void;
  readonly onAction?: (entry: RecognitionEntry) => void;
}) {
  const { rows } = query;
  const showWait = useReadReveal(
    !query.error && rows === undefined,
    READ_REVEAL_DELAY_MS,
    READ_REVEAL_MINIMUM_MS,
  );
  if (query.error)
    return <InventoryReadFailure error={query.error} query={query} />;
  if (rows === undefined)
    return (
      <div
        className="mf-recognition-inventory-wait"
        style={
          { "--mf-recognition-expected-rows": expectedRows } as CSSProperties
        }
      >
        {showWait && (
          <p className="mf-wait-reveal" role="status">
            正在读取识别配置…
          </p>
        )}
      </div>
    );
  if (rows.length === 0)
    return (
      <RulesInventoryEmpty
        label="识别配置"
        onAdd={onAction ? () => onAction({ action: "create" }) : undefined}
      />
    );
  return (
    <ul className="mf-workspace-card-list" aria-label="识别配置清单">
      {rows.map((item) => (
        <li className="mf-workspace-card-row" key={item.id}>
          <div className="mf-workspace-card-identity">
            <h3 title={item.name}>{item.name}</h3>
            <code title={item.id}>{item.id}</code>
          </div>
          <EnabledState enabled={item.enabled} />
          <div className="mf-rules-actions mf-workspace-card-actions">
            <button
              type="button"
              aria-label={`查看 ${item.name} · ${item.id}`}
              data-rules-list-entry={`view:${item.id}`}
              onClick={() => onView(item.id)}
            >
              查看
            </button>
            {onAction &&
              (
                [
                  "edit",
                  "copy",
                  item.enabled ? "disable" : "enable",
                  "remove",
                ] as const satisfies readonly RecognitionAction[]
              ).map((action) => (
                <button
                  key={
                    action === "disable" || action === "enable"
                      ? "toggle"
                      : action
                  }
                  type="button"
                  data-rules-list-entry={`${action === "disable" || action === "enable" ? "toggle" : action}:${item.id}`}
                  aria-label={`${RECOGNITION_ACTION_LABELS[action]} ${item.name} · ${item.id}`}
                  onClick={() =>
                    onAction(
                      action === "edit" || action === "copy"
                        ? { action, id: item.id }
                        : { action, id: item.id, rowName: item.name },
                    )
                  }
                >
                  {RECOGNITION_ACTION_LABELS[action]}
                </button>
              ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

function InventoryReadFailure({
  error,
  query,
}: {
  readonly error: unknown;
  readonly query: {
    readonly refetch: () => unknown;
    readonly isFetching: boolean;
  };
}) {
  const forbidden =
    error instanceof ApiReadError && error.category === "forbidden";
  return (
    <div className="mf-rules-state" role="alert">
      <p>
        {forbidden ? "当前账号无权查看识别配置。" : "暂时无法读取识别配置。"}
      </p>
      {!forbidden && (
        <button
          type="button"
          className="mf-button mf-button-secondary"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          重新读取
        </button>
      )}
    </div>
  );
}

function ReadField({
  label,
  value,
  identity,
  objectId,
  type = "text",
}: {
  readonly label: ReactNode;
  readonly value: string;
  /**
   * The exact published identity behind a reference. The field reads the
   * design's name-only value while the title still names the real object, so a
   * shared name cannot hide which policy or library this configuration uses.
   */
  readonly identity?: string;
  readonly objectId?: boolean;
  readonly type?: "text" | "number";
}) {
  const title = identity === undefined ? value : `${value} · ${identity}`;
  return (
    <label>
      {label}
      <input
        className={objectId ? "mf-unified-object-id" : undefined}
        type={type}
        value={value}
        title={title}
        data-object-identity={identity}
        readOnly
      />
    </label>
  );
}

export function SectionTitle({
  step,
  title,
  note,
}: {
  readonly step: string;
  readonly title: string;
  readonly note?: string;
}) {
  return (
    <div className="mf-unified-section-title">
      <span className="mf-unified-step" aria-hidden="true">
        {step}
      </span>
      <div>
        <h3>{title}</h3>
        {note === undefined ? null : <p>{note}</p>}
      </div>
    </div>
  );
}

type Comparison = Extract<RecognitionCondition, { field: string }>;

function comparisonValue(condition: Comparison, separator: string): string {
  const operand = (item: string | number | boolean | null) =>
    item === null ? "空值" : item === "" ? "空字符串" : String(item);
  return typeof condition.value === "object" && condition.value !== null
    ? condition.value.map(operand).join(separator)
    : operand(condition.value);
}

export function conditionPreview(condition: RecognitionCondition): string {
  if ("field" in condition) {
    return `${CONDITION_FIELD_LABELS[condition.field]} ${OPERATOR_LABELS[condition.operator]} ${comparisonValue(condition, "、")}`;
  }
  const { operator, children } = condition;
  if (children.length === 0)
    return LOGICAL_OPERATOR_LABELS[operator] ?? operator;
  const preview = children
    .slice(0, 3)
    .map((child) =>
      "field" in child
        ? conditionPreview(child)
        : LOGICAL_OPERATOR_LABELS[child.operator],
    );
  if (children.length > 3) preview.push("…");
  return preview.join(" · ");
}

function ReadChoice({
  label,
  value,
  display,
}: {
  readonly label: string;
  readonly value: string;
  readonly display: string;
}) {
  return (
    <label>
      {label}
      <select value={value} title={display} disabled>
        <option value={value}>{display}</option>
      </select>
    </label>
  );
}

function ReadCheck({
  label,
  checked,
  className,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly className: string;
}) {
  return (
    <label className={className}>
      <input type="checkbox" checked={checked} disabled />
      <span>{label}</span>
    </label>
  );
}

function ReadCondition({
  condition,
}: {
  readonly condition: RecognitionCondition;
}) {
  const comparison = "field" in condition;
  return (
    <div className="mf-rules-condition-builder">
      <div className="mf-rules-condition-row">
        <ReadChoice
          label="条件类型"
          value={comparison ? "atomic" : "logical"}
          display={comparison ? "单个条件" : "条件组"}
        />
        {comparison ? (
          <>
            <ReadChoice
              label="字段"
              value={condition.field}
              display={CONDITION_FIELD_LABELS[condition.field]}
            />
            <ReadChoice
              label="运算符"
              value={condition.operator}
              display={OPERATOR_LABELS[condition.operator]}
            />
            <ReadField
              label="值"
              value={comparisonValue(condition, ", ")}
              type={typeof condition.value === "number" ? "number" : "text"}
            />
            <ReadCheck
              label="区分大小写"
              checked={condition.caseSensitive}
              className="mf-rules-flag mf-rules-flag-inline"
            />
          </>
        ) : (
          <ReadChoice
            label="组合方式"
            value={condition.operator}
            display={LOGICAL_OPERATOR_LABELS[condition.operator]}
          />
        )}
      </div>
      {!comparison && condition.children.length > 0 && (
        <div className="mf-rules-condition-children">
          {condition.children.map((child, index) => (
            <ReadCondition key={index} condition={child} />
          ))}
        </div>
      )}
    </div>
  );
}

const DESTINATION_LABELS = {
  unconfigured: "未选择媒体库",
  unavailable: "目标媒体库不可用",
} as const;

/**
 * The read that produced the card body, paired with the Active identity it was
 * read from. `syncing` covers the automatic read after the inventory observed a
 * newer Active; `stale` keeps the last proven version labelled until the
 * operator rereads it.
 */
interface Provenance {
  readonly active: RecognitionConfigurationRead["active"];
  readonly state: "current" | "syncing" | "stale";
  readonly failure: string | null;
}

function PreviousVersionNotice({
  provenance,
  retrying,
  onReread,
}: {
  readonly provenance: Provenance;
  readonly retrying: boolean;
  readonly onReread: () => void;
}) {
  if (provenance.state === "current") return null;
  const syncing = provenance.state === "syncing";
  return (
    <div
      className={`mf-recognition-version-notice ${syncing ? "mf-recognition-syncing" : "mf-rules-save-unknown"}`}
      role={syncing ? "status" : "alert"}
    >
      <p>
        {`当前卡片仍是 Active 版本 ${provenance.active.version}（序号 ${provenance.active.sequence}）的内容，`}
        {syncing ? "正在按同一 ID 重新读取。" : "它已不是当前 Active。"}
      </p>
      <p className="mf-rules-durable">
        {syncing
          ? "读取期间卡片保持原位置，不会写入配置或启动媒体工作。"
          : `${provenance.failure ?? "当前 Active 已更新，卡片内容尚未重新读到。"}本次只读取，没有改写配置。`}
      </p>
      {!syncing && (
        <div className="mf-actions">
          <button
            type="button"
            className="mf-button mf-button-secondary"
            disabled={retrying}
            onClick={onReread}
          >
            {retrying ? "重新读取中..." : "重新读取"}
          </button>
        </div>
      )}
    </div>
  );
}

function RecognitionViewSections({
  configuration,
  provenance,
  retrying,
  onReread,
}: {
  readonly configuration: RecognitionConfigurationDetail;
  readonly provenance: Provenance;
  readonly retrying: boolean;
  readonly onReread: () => void;
}) {
  const { destination } = configuration;
  return (
    <ScrollRegion
      className="mf-rules-card-scroll"
      frameClassName="mf-rules-card-scroll-frame"
      axis="y"
      label="识别配置详情"
      focusable
    >
      <div className="mf-unified-fields mf-recognition-form">
        <PreviousVersionNotice
          provenance={provenance}
          retrying={retrying}
          onReread={onReread}
        />
        <section className="mf-unified-section">
          <div className="mf-unified-section-head">
            <SectionTitle step="01" title="基本信息" />
            <EnabledState enabled={configuration.enabled} />
          </div>
          <fieldset className="mf-unified-grid">
            <ReadField label="名称" value={configuration.name} />
            <ReadField label="ID" value={configuration.id} objectId />
          </fieldset>
          <details
            className="mf-unified-description"
            open={configuration.description !== ""}
          >
            <summary>描述</summary>
            <textarea
              aria-label="描述"
              value={configuration.description}
              placeholder="未填写"
              rows={2}
              readOnly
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
          </div>
          {configuration.matches.length === 0 ? (
            <div className="mf-unified-empty">
              <Icon name="search-type" />
              <p>还没有条件组。未添加时，不参与自动识别。</p>
            </div>
          ) : (
            <div className="mf-unified-match-list mf-recognition-match-list">
              {configuration.matches.map((match, index) => (
                <details className="mf-unified-entry" key={match.id}>
                  <summary className="mf-unified-rule-toggle">
                    <strong>条件组 {index + 1}</strong>
                    {!match.enabled && (
                      <span className="mf-unified-match-disabled">
                        不参与匹配
                      </span>
                    )}
                    <span className="mf-unified-match-summary">
                      {conditionPreview(match.condition)}
                    </span>
                  </summary>
                  <div className="mf-unified-match-editor">
                    <ReadCondition condition={match.condition} />
                    <details className="mf-recognition-match-settings" open>
                      <summary>匹配设置</summary>
                      <fieldset className="mf-unified-grid">
                        <ReadField
                          label="优先级"
                          value={String(match.priority)}
                          type="number"
                        />
                        <ReadField
                          label="得分"
                          value={String(match.score)}
                          type="number"
                        />
                        <ReadCheck
                          label="命中后停止"
                          checked={match.stopOnMatch}
                          className="mf-unified-check"
                        />
                        <ReadCheck
                          label="参与匹配"
                          checked={match.enabled}
                          className="mf-unified-check"
                        />
                      </fieldset>
                    </details>
                  </div>
                </details>
              ))}
            </div>
          )}
        </section>
        <section className="mf-unified-section">
          <div className="mf-unified-section-head">
            <SectionTitle step="03" title="命中后使用" />
          </div>
          {configuration.bindingState !== "bound" && (
            <div className="mf-unified-empty">
              <p>尚未配置全部策略</p>
            </div>
          )}
          <fieldset className="mf-unified-grid mf-recognition-policy-grid">
            {RECOGNITION_POLICY_FIELDS.map(([field, label, icon]) => {
              const policy = configuration.policies[field];
              return (
                <ReadField
                  key={field}
                  label={
                    <span className="mf-unified-policy-label">
                      <Icon name={icon} />
                      {label}
                    </span>
                  }
                  value={
                    policy === null
                      ? "未选择"
                      : `${policy.name}${policy.enabled ? "" : "（已停用）"}`
                  }
                  identity={policy?.id}
                />
              );
            })}
          </fieldset>
        </section>
        <section className="mf-unified-section">
          <div className="mf-unified-section-head">
            <SectionTitle step="04" title="整理目标" />
          </div>
          <fieldset className="mf-unified-grid">
            <ReadField
              label={
                <span className="mf-unified-policy-label">
                  <Icon name="folder" />
                  目标媒体库
                </span>
              }
              value={
                destination.state === "available"
                  ? `${destination.library.name}${destination.library.enabled ? "" : "（已停用）"}`
                  : DESTINATION_LABELS[destination.state]
              }
              identity={
                destination.state === "available"
                  ? destination.library.id
                  : undefined
              }
            />
          </fieldset>
          <p className="mf-unified-destination-note">
            {destination.state === "available"
              ? `库根目录由媒体库设置：${destination.library.rootPath || "存储根目录"}`
              : "库根目录由媒体库设置。"}
          </p>
          <p className="mf-unified-destination-note">
            最终位置 = 媒体库根目录 + 分类相对路径 + 命名结果。
          </p>
        </section>
      </div>
    </ScrollRegion>
  );
}

/** The centred spinner or error mark of the compact card. */
export function OpeningState({
  kind,
  leaving = false,
  detail = null,
}: {
  readonly kind: "loading" | "failed" | "timeout";
  readonly leaving?: boolean;
  readonly detail?: ReactNode;
}) {
  const loading = kind === "loading";
  return (
    <div
      className={`mf-recognition-opening-status${leaving ? " is-leaving" : ""}`}
      role={leaving ? undefined : loading ? "status" : "alert"}
      aria-hidden={leaving ? true : undefined}
    >
      {loading ? (
        <span className="mf-recognition-opening-spinner" aria-hidden="true" />
      ) : (
        <svg
          className="mf-recognition-opening-error"
          viewBox="0 0 48 48"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M16 16l16 16M32 16 16 32"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </svg>
      )}
      <span className="mf-recognition-opening-label">
        {loading ? "加载中" : kind === "timeout" ? "加载超时" : "加载失败"}
      </span>
      {!loading && detail !== null && detail !== undefined && (
        <span className="mf-card-opening-detail">{detail}</span>
      )}
    </div>
  );
}

/** What the open card shows, from the request onward. */
type Opening =
  | { readonly kind: "reading" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "timeout" }
  | { readonly kind: "ready"; readonly body: RecognitionConfigurationRead };

function openingSubject(token: string | null, objectId: string): string {
  return `${token ?? ""}|${objectId}`;
}

function ReadFailureEntry({
  reason,
  onBack,
}: {
  readonly reason: string;
  readonly onBack: () => void;
}) {
  const backRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    backRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="mf-rules-state" role="alert">
      <p>{reason}</p>
      <button
        type="button"
        ref={backRef}
        className="mf-button mf-button-secondary"
        onClick={onBack}
      >
        返回清单
      </button>
    </div>
  );
}

export function RecognitionConfigurationView({
  objectId,
  observedActive,
  onClose,
  onMissingOpen,
}: {
  readonly objectId: string;
  /** The latest exact Active observed by the surrounding inventory. */
  readonly observedActive: {
    readonly version: number;
    readonly sequence: number;
  } | null;
  readonly onClose: () => void;
  readonly onMissingOpen?: (id: string) => void;
}) {
  const token = useAuthToken();
  const titleId = useId();
  const { closing, beginClose } = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const expiredSignIn = useExpiredSignIn();

  const subject = openingSubject(token, objectId);
  // The opening belongs to one exact principal + ID. A different subject
  // presents that subject's own opening instead of the previous one's.
  const [openingFor, setOpeningFor] = useState<{
    readonly subject: string;
    readonly opening: Opening;
  }>({ subject, opening: { kind: "reading" } });
  const opening = openingFor.subject === subject ? openingFor.opening : null;
  const mounted = opening !== null && opening.kind !== "reading";
  // Whether the compact loading card was already painted for the settled state
  // of this exact subject. Only then does the shell grow in place and the
  // leaving mark cross-fade; a state settled inside the reveal window opens
  // directly with no loading flash.
  const [painted, setPainted] = useState<{
    readonly subject: string;
    readonly shown: boolean;
  }>({ subject, shown: false });
  const openingRef = useRef<{ subject: string; cancel: () => void } | null>(
    null,
  );

  // The opened card follows a newer observed Active along the same detail GET.
  // The query is enabled only by those explicit rereads, so the opening itself
  // is never replayed and a failed reread keeps the proven body.
  const reread = useQuery({
    queryKey: ["rules-recognition-configuration", token, objectId],
    queryFn: async () =>
      readModel(await fetchRecognitionConfiguration(token, objectId)),
    enabled: false,
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useAuthorizedReadAuthorityRecovery(reread);

  useEffect(() => {
    if (token === null) return undefined;
    const currentSubject = openingSubject(token, objectId);
    if (openingRef.current?.subject === currentSubject) return undefined;
    openingRef.current?.cancel();
    const started = startCardOpening(
      async () =>
        readModel(await fetchRecognitionConfiguration(token, objectId)),
      () =>
        setOpeningFor({
          subject: currentSubject,
          opening: { kind: "loading" },
        }),
      (outcome: CardOpeningOutcome<RecognitionConfigurationRead>) => {
        if (outcome.kind === "ready") {
          setPainted({ subject: currentSubject, shown: outcome.shown });
          setOpeningFor({
            subject: currentSubject,
            opening: { kind: "ready", body: outcome.value },
          });
          return;
        }
        if (outcome.kind === "timeout") {
          setPainted({ subject: currentSubject, shown: true });
          setOpeningFor({
            subject: currentSubject,
            opening: { kind: "timeout" },
          });
          return;
        }
        if (
          outcome.error instanceof RecognitionReadError &&
          outcome.error.status === 401
        ) {
          // The rejected principal keeps its recovery: signing in again
          // continues from the preserved `view` address.
          expiredSignIn({
            nextAction: "请重新登录后从清单重新打开。",
          });
          return;
        }
        if (
          outcome.error instanceof RecognitionReadError &&
          outcome.error.status === 404
        ) {
          onMissingOpen?.(objectId);
        }
        setPainted({ subject: currentSubject, shown: outcome.shown });
        setOpeningFor({
          subject: currentSubject,
          opening: { kind: "failed", error: outcome.error },
        });
      },
    );
    openingRef.current = { subject: currentSubject, cancel: started.cancel };
    return () => started.cancel();
  }, [objectId, token, expiredSignIn, onMissingOpen]);

  const readyBody = opening?.kind === "ready" ? opening.body : null;
  const current = reread.data ?? readyBody;
  const retriedFor = useRef<string | null>(null);
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const superseded =
    current !== null &&
    observedActive !== null &&
    (current.active.version < observedActive.version ||
      current.active.sequence < observedActive.sequence);
  const observedIdentity =
    observedActive === null
      ? null
      : `${observedActive.version}:${observedActive.sequence}`;
  const terminalReadFailure = [
    opening?.kind === "failed" ? opening.error : null,
    reread.error,
  ].find(
    (error): error is RecognitionReadError =>
      error instanceof RecognitionReadError && error.status === 403,
  );
  const provenance: Provenance | null =
    current === null
      ? null
      : {
          active: current.active,
          state: superseded
            ? reread.error !== null || settledFor === observedIdentity
              ? "stale"
              : "syncing"
            : "current",
          failure:
            reread.error === null ||
            (reread.error instanceof RecognitionReadError &&
              reread.error.status === 401)
              ? null
              : "重新读取这条识别配置失败。",
        };
  const picture = { opening, current, provenance, retrying: reread.isFetching };
  // Finish the opening at close intent; only its last picture plays the exit.
  const [exitPicture, setExitPicture] = useState<typeof picture | null>(null);
  const close = () => {
    if (closing) return;
    openingRef.current?.cancel();
    setExitPicture(picture);
    beginClose(onClose);
  };
  const presented = exitPicture ?? picture;
  const readFailure = exitPicture === null ? terminalReadFailure : undefined;
  const cardVisible = mounted;
  useSilentOpeningEscape(
    opening?.kind === "reading" || opening === null ? "reading" : "ready",
    () => {
      openingRef.current?.cancel();
      onClose();
    },
  );
  const { layerRef } = useModalLayer({
    active: cardVisible,
    scrollLock: cardVisible,
    onEscape: close,
    fallbackFocusId: "rules-family-title",
  });
  const footerWasFocused = useRef(false);
  const previousOpeningKind = useRef<string | null>(null);
  useEffect(() => {
    if (!cardVisible) return;
    const layer = layerRef.current;
    if (layer === null) return;
    const kind = presented.opening?.kind ?? null;
    const previous = previousOpeningKind.current;
    previousOpeningKind.current = kind;
    if (
      previous === "loading" &&
      kind === "ready" &&
      footerWasFocused.current
    ) {
      footerWasFocused.current = false;
      layer
        .querySelector<HTMLElement>(".mf-modal-footer button:not(:disabled)")
        ?.focus({ preventScroll: true });
      return;
    }
    if (!layer.contains(document.activeElement)) {
      layer
        .querySelector<HTMLElement>(".mf-modal-close")
        ?.focus({ preventScroll: true });
    }
  }, [cardVisible, layerRef, presented.opening?.kind]);

  const refetchDetail = reread.refetch;
  const fetchingDetail = reread.isFetching;
  useEffect(() => {
    if (!superseded || fetchingDetail || closing || readFailure) return;
    if (observedIdentity === null) return;
    if (retriedFor.current === observedIdentity) return;
    retriedFor.current = observedIdentity;
    const identity = observedIdentity;
    void refetchDetail().finally(() => setSettledFor(identity));
  }, [
    superseded,
    observedIdentity,
    fetchingDetail,
    refetchDetail,
    closing,
    readFailure,
  ]);

  // The leaving loading mark keeps its own 240 ms exit while the content fades
  // in and the card grows.
  const [spinnerExited, setSpinnerExited] = useState(false);
  const shown = painted.subject === subject && painted.shown;
  const crossfade =
    shown &&
    presented.opening !== null &&
    presented.opening.kind !== "reading" &&
    presented.opening.kind !== "loading";
  useEffect(() => {
    if (!crossfade) return undefined;
    const timer = setTimeout(
      () => setSpinnerExited(true),
      OPENING_CROSSFADE_MS,
    );
    return () => clearTimeout(timer);
  }, [crossfade]);

  if (token === null || presented.opening === null || !mounted) return null;

  if (readFailure !== undefined)
    return (
      <ReadFailureEntry
        reason={
          readFailure.status === 404
            ? "当前清单中没有这条识别配置。"
            : "当前账号无权查看识别配置。"
        }
        onBack={onClose}
      />
    );

  const loading = presented.opening.kind === "loading";
  const compact = presented.opening.kind !== "ready";
  const shellClassName = [
    "mf-rules-form-card",
    "mf-rules-form-card-complex",
    "mf-unified-card",
    compact ? "mf-recognition-opening-short" : "",
    shown && presented.opening.kind === "ready"
      ? "mf-recognition-opening-transition"
      : "",
  ]
    .filter((value) => value !== "")
    .join(" ");
  const loadingLeaving = crossfade && !spinnerExited;

  return (
    <ModalCardShell
      workspaceExit
      layerRef={layerRef}
      closing={closing}
      busy={loading}
      title="查看识别配置"
      titleId={titleId}
      description={null}
      closeLabel="关闭查看"
      closeDisabled={closing}
      keepCloseStyle
      onRequestClose={close}
      size="form"
      cardClassName={shellClassName}
      bodyClassName="mf-rules-card-body"
      footer={
        <button
          type="button"
          className="mf-button mf-button-primary mf-recognition-opening-dismiss"
          aria-disabled={closing}
          onFocus={() => {
            footerWasFocused.current = true;
          }}
          onClick={close}
        >
          关闭
        </button>
      }
    >
      <div className="mf-recognition-opening-surface">
        {loading ? <OpeningState kind="loading" /> : null}
        {loadingLeaving ? <OpeningState kind="loading" leaving /> : null}
        {presented.opening.kind === "ready" ? (
          <div
            className={`mf-recognition-opening-content${crossfade ? " is-entering" : ""}`}
          >
            {presented.current !== null && presented.provenance !== null ? (
              <RecognitionViewSections
                configuration={presented.current.object}
                provenance={presented.provenance}
                retrying={presented.retrying}
                onReread={() => {
                  if (closing) return;
                  retriedFor.current = null;
                  void refetchDetail();
                }}
              />
            ) : null}
          </div>
        ) : presented.opening.kind === "failed" ||
          presented.opening.kind === "timeout" ? (
          <div
            className={`mf-recognition-opening-content${crossfade ? " is-entering" : ""}`}
          >
            <OpeningState
              kind={presented.opening.kind === "timeout" ? "timeout" : "failed"}
              detail={
                presented.opening.kind === "failed" &&
                presented.opening.error instanceof RecognitionReadError &&
                presented.opening.error.status === 404
                  ? "当前清单中没有这条识别配置"
                  : null
              }
            />
          </div>
        ) : null}
      </div>
    </ModalCardShell>
  );
}

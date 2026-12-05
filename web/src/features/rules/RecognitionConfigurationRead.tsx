import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchRecognitionConfiguration,
  fetchRecognitionConfigurations,
  type RulesRead,
} from "../../shared/api/api-client";
import { useAuthToken } from "../../shared/api/auth-context";
import { ApiReadError } from "../../shared/api/api-errors";
import { useAuthorizedReadAuthorityRecovery } from "../../shared/auth/AuthorizedReadBoundary";
import { Icon } from "../../shared/ui/Icons";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import {
  RECOGNITION_POLICY_FIELDS,
  type RecognitionCondition,
  type RecognitionConfigurationDetail,
} from "../../entities/rules/recognition-configuration";
import {
  CONDITION_FIELD_LABELS,
  LOGICAL_OPERATOR_LABELS,
  OPERATOR_LABELS,
} from "../../entities/rules/recognition-condition-labels";
import "./recognition-configuration.css";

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

function ReadFailure({
  error,
  retry,
  retrying,
  onNotFound,
}: {
  readonly error: Error;
  readonly retry: () => void;
  readonly retrying: boolean;
  readonly onNotFound?: () => void;
}) {
  const status = error instanceof RecognitionReadError ? error.status : 0;
  if (status === 401) return null;
  const missing = status === 404 && onNotFound !== undefined;
  return (
    <div className="mf-rules-state" role="alert">
      <p>
        {missing
          ? "当前清单中没有这条识别配置。"
          : status === 403
            ? "当前账号无权查看识别配置。"
            : "暂时无法读取识别配置。"}
      </p>
      {status !== 403 && (
        <button
          type="button"
          className="mf-button mf-button-secondary"
          disabled={retrying}
          onClick={missing ? onNotFound : retry}
        >
          {missing ? "返回清单" : "重新读取"}
        </button>
      )}
    </div>
  );
}

function EnabledState({ enabled }: { readonly enabled: boolean }) {
  return (
    <span className={enabled ? "mf-rule-enabled" : "mf-rule-disabled"}>
      {enabled ? "已启用" : "已停用"}
    </span>
  );
}

export function RecognitionConfigurationInventory({
  onView,
}: {
  readonly onView: (id: string) => void;
}) {
  const token = useAuthToken();
  const query = useQuery({
    queryKey: ["rules-recognition-configurations", token],
    queryFn: async () => readModel(await fetchRecognitionConfigurations(token)),
    enabled: token !== null,
    retry: false,
    gcTime: 0,
    refetchInterval: 5000,
  });
  useAuthorizedReadAuthorityRecovery(query);
  if (query.error)
    return (
      <ReadFailure
        error={query.error}
        retry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  if (!query.data || token === null) return null;
  if (query.data.items.length === 0)
    return <p className="mf-recognition-empty">暂无识别配置。</p>;
  return (
    <ul className="mf-recognition-inventory" aria-label="识别配置清单">
      {query.data.items.map((item) => (
        <li className="mf-recognition-row" key={item.id}>
          <div className="mf-recognition-row-identity">
            <h3 title={item.name}>{item.name}</h3>
            <code title={item.id}>{item.id}</code>
          </div>
          <EnabledState enabled={item.enabled} />
          <div className="mf-rules-actions">
            <button
              type="button"
              aria-label={`查看 ${item.name} · ${item.id}`}
              data-rules-list-entry={`view:${item.id}`}
              onClick={() => onView(item.id)}
            >
              查看
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ReadField({
  label,
  value,
  objectId,
}: {
  readonly label: React.ReactNode;
  readonly value: string;
  readonly objectId?: boolean;
}) {
  return (
    <label>
      {label}
      <input
        className={objectId ? "mf-recognition-object-id" : undefined}
        value={value}
        title={value}
        readOnly
      />
    </label>
  );
}

function SectionTitle({
  number,
  children,
}: {
  readonly number: string;
  readonly children: string;
}) {
  return (
    <h3 className="mf-recognition-section-title">
      <span aria-hidden="true">{number}</span>
      {children}
    </h3>
  );
}

type Comparison = Extract<RecognitionCondition, { field: string }>;

function comparisonParts(condition: Comparison) {
  const operator = OPERATOR_LABELS[condition.operator] ?? condition.operator;
  const field = CONDITION_FIELD_LABELS[condition.field] ?? condition.field;
  const operand = (item: unknown) =>
    item === null ? "空值" : item === "" ? "空字符串" : String(item);
  const value = Array.isArray(condition.value)
    ? condition.value.map(operand).join("、")
    : operand(condition.value);
  return { label: `${field} ${operator}`, value };
}

function conditionPreview(condition: RecognitionCondition): string {
  if ("field" in condition) {
    const { label, value } = comparisonParts(condition);
    return `${label} ${value}`;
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

function ConditionEvidence({
  condition,
}: {
  readonly condition: RecognitionCondition;
}) {
  if ("field" in condition) {
    const { label, value } = comparisonParts(condition);
    return (
      <span>
        {label} <code>{value}</code>
        {condition.caseSensitive && "（区分大小写）"}
      </span>
    );
  }
  return (
    <div>
      <strong>{LOGICAL_OPERATOR_LABELS[condition.operator]}</strong>
      {condition.children.length > 0 && (
        <ul>
          {condition.children.map((child, index) => (
            <li key={index}>
              <ConditionEvidence condition={child} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const DESTINATION_LABELS = {
  ambiguous: "当前配置没有唯一的目标媒体库",
  unconfigured: "未配置",
  unavailable: "目标媒体库不可用",
} as const;

function RecognitionViewCard({
  configuration,
  onClose,
}: {
  readonly configuration: RecognitionConfigurationDetail;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const { closing, beginClose } = useModalCardExit();
  const close = () => beginClose(onClose);
  const { layerRef } = useModalLayer({
    onEscape: close,
    fallbackFocusId: "rules-family-title",
  });
  const { destination } = configuration;
  return (
    <ModalCardShell
      layerRef={layerRef}
      closing={closing}
      busy={false}
      description={null}
      title="查看识别配置"
      titleId={titleId}
      closeLabel="关闭查看"
      closeDisabled={closing}
      onRequestClose={close}
      size="form"
      cardClassName="mf-recognition-view-card"
      bodyScroll
      bodyLabel="识别配置详情"
      bodyClassName="mf-recognition-view-body"
      footer={
        <button
          type="button"
          className="mf-button mf-button-primary"
          disabled={closing}
          onClick={close}
        >
          关闭
        </button>
      }
    >
      <section className="mf-recognition-view-section">
        <div className="mf-recognition-section-head">
          <SectionTitle number="01">基本信息</SectionTitle>
          <EnabledState enabled={configuration.enabled} />
        </div>
        <div className="mf-recognition-field-grid">
          <ReadField label="名称" value={configuration.name} />
          <ReadField label="ID" value={configuration.id} objectId />
        </div>
        <details className="mf-recognition-description" open>
          <summary>描述</summary>
          <textarea
            aria-label="描述"
            value={configuration.description}
            placeholder="暂无描述"
            rows={2}
            readOnly
          />
        </details>
      </section>
      <section className="mf-recognition-view-section">
        <SectionTitle number="02">匹配条件</SectionTitle>
        {configuration.matches.length === 0 ? (
          <p className="mf-recognition-empty">没有条件组，不参与自动识别。</p>
        ) : (
          <div className="mf-recognition-match-list">
            {configuration.matches.map((match, index) => (
              <details key={match.id}>
                <summary>
                  条件组 {index + 1}
                  {!match.enabled && <small>不参与匹配</small>}
                  <span className="mf-recognition-match-preview">
                    {conditionPreview(match.condition)}
                  </span>
                </summary>
                <div className="mf-recognition-condition">
                  <ConditionEvidence condition={match.condition} />
                  <dl className="mf-recognition-match-settings">
                    <div>
                      <dt>优先级</dt>
                      <dd>{match.priority}</dd>
                    </div>
                    <div>
                      <dt>得分</dt>
                      <dd>{match.score}</dd>
                    </div>
                    <div>
                      <dt>命中后停止</dt>
                      <dd>{match.stopOnMatch ? "是" : "否"}</dd>
                    </div>
                  </dl>
                </div>
              </details>
            ))}
          </div>
        )}
      </section>
      <section className="mf-recognition-view-section">
        <SectionTitle number="03">命中后使用</SectionTitle>
        {configuration.bindingState !== "bound" && (
          <p className="mf-recognition-empty">
            {configuration.bindingState === "ambiguous"
              ? "当前配置没有唯一的策略绑定。"
              : "暂无生效的策略绑定。"}
          </p>
        )}
        <div className="mf-recognition-field-grid">
          {RECOGNITION_POLICY_FIELDS.map(([field, label, icon]) => {
            const policy = configuration.policies[field];
            const value = policy
              ? `${policy.name} · ${policy.id}${policy.enabled ? "" : "（已停用）"}`
              : "未配置";
            return (
              <ReadField
                key={field}
                label={
                  <span className="mf-recognition-field-label">
                    <Icon name={icon} />
                    {label}
                  </span>
                }
                value={value}
              />
            );
          })}
        </div>
      </section>
      <section className="mf-recognition-view-section">
        <SectionTitle number="04">整理目标</SectionTitle>
        <div className="mf-recognition-field-grid">
          <ReadField
            label="目标媒体库"
            value={
              destination.state === "available"
                ? `${destination.library.name} · ${destination.library.id}`
                : DESTINATION_LABELS[destination.state]
            }
          />
          {destination.state === "available" && (
            <ReadField
              label="库根目录"
              value={destination.library.rootPath || "存储根目录"}
            />
          )}
        </div>
      </section>
    </ModalCardShell>
  );
}

/** Raw route IDs and tokens each have their own read; pending reads mount no card. */
export function RecognitionConfigurationView({
  objectId,
  onClose,
}: {
  readonly objectId: string;
  readonly onClose: () => void;
}) {
  const token = useAuthToken();
  const query = useQuery({
    queryKey: ["rules-recognition-configuration", token, objectId],
    queryFn: async () =>
      readModel(await fetchRecognitionConfiguration(token, objectId)),
    enabled: token !== null,
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  useAuthorizedReadAuthorityRecovery(query);
  if (!query.isFetchedAfterMount || token === null) return null;
  if (query.error)
    return (
      <ReadFailure
        error={query.error}
        retry={() => void query.refetch()}
        retrying={query.isFetching}
        onNotFound={onClose}
      />
    );
  if (!query.data) return null;
  return (
    <RecognitionViewCard configuration={query.data.object} onClose={onClose} />
  );
}

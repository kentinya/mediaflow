import { useEffect, useRef, useState } from "react";
import {
  authorityIdentity,
  ruleCandidateFields,
  type RuleFormAuthority,
  type RuleFormValue,
} from "../../entities/rules/rules-form";
import {
  runRulesObjectAnalysis,
  type RulesAnalysisModel,
} from "../../shared/api/api-client";

/**
 * The two independent MetadataPolicy diagnostics.
 *
 * Neither probe runs on open, on candidate switch or on any settings edit: only
 * the button of the exact diagnostic submits the current unsaved candidate. The
 * two results live in separate state, so a connectivity response can never
 * replace a pending or completed query. A late response from the same card is
 * fenced by a per-diagnostic request id, and a response whose submitted settings
 * no longer match the visible candidate is marked stale instead of presented as
 * current evidence.
 *
 * The requests reuse the existing object-analysis route and Provider ports; they
 * publish nothing, mutate no Storage and grant no execution authority.
 */

interface Props {
  readonly token: string;
  readonly authority: RuleFormAuthority;
  readonly values: Readonly<Record<string, RuleFormValue>>;
  readonly objectId: string | null;
}

interface CompletedResult {
  readonly requestId: number;
  readonly settingsKey: string;
  readonly sampleKey?: string;
  readonly submittedTitle?: string;
  readonly submittedYear?: number | null;
  readonly model: RulesAnalysisModel;
}

type ProbeState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly requestId: number }
  | { readonly kind: "error"; readonly code: string }
  | ({ readonly kind: "done" } & CompletedResult);

const SETTINGS_FIELDS = [
  "providerId",
  "mediaQueryType",
  "language",
  "region",
  "automaticThreshold",
  "confirmationThreshold",
  "minimumScoreGap",
  "maxCandidates",
  "maxSearchPages",
  "maxProviderRequests",
  "maxCandidateEnrichments",
  "timeout",
  "retryCount",
  "enabled",
] as const;

/** The visible settings that decide both probes' request identity. */
function settingsKey(values: Readonly<Record<string, RuleFormValue>>): string {
  return JSON.stringify(
    SETTINGS_FIELDS.map((field) => [field, values[field] ?? null]),
  );
}

/** The exact submitted query inputs, kept separate from the policy settings. */
function queryKey(title: string, year: number | null): string {
  return JSON.stringify([title.trim(), year]);
}

function parseYear(value: string): number | null {
  if (value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberText(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(Math.round(value * 100) / 100)
    : "-";
}

function candidatesOf(
  result: Readonly<Record<string, unknown>>,
): readonly Readonly<Record<string, unknown>>[] {
  const raw = result.candidates;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const entry = record(item);
    return entry === null ? [] : [entry];
  });
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  matched: "已找到并确认",
  need_confirm: "找到候选，需要人工确认",
  ambiguous: "找到多个相近候选，无法唯一确认",
  not_found: "没有找到匹配的媒体",
  metadata_mismatch: "找到条目，但媒体信息与输入不一致",
  provider_error: "Provider 技术失败",
};

const CONNECTIVITY_FAILURE_LABELS: Readonly<Record<string, string>> = {
  provider_not_configured: "未配置可用的 Provider",
  missing_credential: "缺少 Provider 凭据",
  provider_authentication: "Provider 鉴权或请求被拒绝",
  provider_timeout: "Provider 请求超时",
  provider_rate_limited: "Provider 正在限流",
  provider_malformed_response: "Provider 返回了无法解析的响应",
  provider_unavailable: "Provider 不可用",
  provider_error: "Provider 技术失败",
};

function StaleNote({
  stale,
  sample = false,
}: {
  readonly stale: boolean;
  readonly sample?: boolean;
}) {
  if (!stale) return null;
  return (
    <p className="mf-rules-test-stale" role="status">
      {sample ? "设置或查询条件已变化" : "设置已变化"}
      ：下面的结果是按变化前的候选产生的，已过期，请重新测试。
    </p>
  );
}

export function MetadataDiagnostics({
  token,
  authority,
  values,
  objectId,
}: Props) {
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  const currentSettingsKey = settingsKey(values);
  const connectionRequest = useRef(0);
  const queryRequest = useRef(0);
  const [connection, setConnection] = useState<ProbeState>({ kind: "idle" });
  const [query, setQuery] = useState<ProbeState>({ kind: "idle" });
  const [title, setTitle] = useState("");
  const [year, setYear] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);

  const submittedBody = (
    diagnostic: "connectivity" | "query",
    sample: unknown,
  ) => ({
    ...authorityIdentity(authority.active),
    candidate: {
      family: "metadataPolicies",
      objectId,
      values: ruleCandidateFields("metadataPolicies", values),
    },
    sample,
    liveMetadata: false,
    diagnostic,
  });

  const runConnectivity = async () => {
    const requestId = connectionRequest.current + 1;
    connectionRequest.current = requestId;
    setConnection({ kind: "running", requestId });
    const response = await runRulesObjectAnalysis(
      token,
      "metadataPolicies",
      submittedBody("connectivity", null),
    );
    if (!mountedRef.current || connectionRequest.current !== requestId) return;
    if (!response.ok) {
      setConnection({ kind: "error", code: response.code });
      return;
    }
    setConnection({
      kind: "done",
      requestId,
      settingsKey: currentSettingsKey,
      model: response.model,
    });
  };

  const runQuery = async () => {
    const boundedTitle = title.trim();
    if (boundedTitle.length === 0) {
      setInputError("请输入要查询的媒体名称");
      return;
    }
    if (boundedTitle.length > 120) {
      setInputError("媒体名称最多 120 个字符");
      return;
    }
    let boundedYear: number | undefined;
    if (year.trim() !== "") {
      boundedYear = Number(year);
      if (
        !Number.isInteger(boundedYear) ||
        boundedYear < 1888 ||
        boundedYear > 2100
      ) {
        setInputError("年份必须是 1888 到 2100 的整数");
        return;
      }
    }
    setInputError(null);
    const requestId = queryRequest.current + 1;
    queryRequest.current = requestId;
    setQuery({ kind: "running", requestId });
    const response = await runRulesObjectAnalysis(
      token,
      "metadataPolicies",
      submittedBody("query", {
        title: boundedTitle,
        ...(boundedYear === undefined ? {} : { year: boundedYear }),
      }),
    );
    if (!mountedRef.current || queryRequest.current !== requestId) return;
    if (!response.ok) {
      setQuery({ kind: "error", code: response.code });
      return;
    }
    setQuery({
      kind: "done",
      requestId,
      settingsKey: currentSettingsKey,
      sampleKey: queryKey(boundedTitle, boundedYear ?? null),
      submittedTitle: boundedTitle,
      submittedYear: boundedYear ?? null,
      model: response.model,
    });
  };

  const connectionResult = connection.kind === "done" ? connection : null;
  const queryResult = query.kind === "done" ? query : null;
  const connectionStale =
    connectionResult !== null &&
    connectionResult.settingsKey !== currentSettingsKey;
  const currentQueryKey = queryKey(title, parseYear(year));
  const queryStale =
    queryResult !== null &&
    (queryResult.settingsKey !== currentSettingsKey ||
      queryResult.sampleKey !== currentQueryKey);

  const connectionBody = (() => {
    if (connection.kind === "running")
      return <p role="status">正在按当前候选设置探测 Provider...</p>;
    if (connection.kind === "error")
      return (
        <p role="alert">
          连通性测试没有完成：{connection.code}
          。本次没有改变任何配置，请重新测试。
        </p>
      );
    if (connectionResult === null) return null;
    const model = connectionResult.model;
    const failed = model.outcome === "failed";
    const category = model.failureCategory;
    return (
      <div
        className={failed ? "mf-rules-save-failure" : "mf-rules-verified"}
        role={failed ? "alert" : "status"}
      >
        <p>
          {failed
            ? `连通性测试失败：${
                (category !== null
                  ? CONNECTIVITY_FAILURE_LABELS[category]
                  : null) ?? model.conclusion
              }`
            : "连通性测试通过：Provider 已返回有界响应。"}
        </p>
        {model.message ? (
          <p className="mf-rules-test-evidence">{model.message}</p>
        ) : null}
        {model.nextAction ? (
          <p className="mf-rules-test-evidence">下一步：{model.nextAction}</p>
        ) : null}
        <StaleNote stale={connectionStale} />
      </div>
    );
  })();

  const queryBody = (() => {
    if (query.kind === "running")
      return <p role="status">正在按当前策略查询 Provider...</p>;
    if (query.kind === "error")
      return (
        <p role="alert">
          查询没有完成：{query.code}。本次没有改变任何配置，请重新查询。
        </p>
      );
    if (queryResult === null) return null;
    const model = queryResult.model;
    const result = model.result;
    const status =
      text(result.status) ??
      (model.outcome === "failed" ? "provider_error" : model.outcome);
    const identity = record(result.identity);
    const candidates = candidatesOf(result);
    const failed = model.outcome === "failed";
    return (
      <div
        className={failed ? "mf-rules-save-failure" : "mf-rules-verified"}
        role={failed ? "alert" : "status"}
      >
        <p>
          {STATUS_LABELS[status] ?? `查询完成：${status}`}
          {model.conclusion && status === "provider_error"
            ? `：${model.conclusion}`
            : ""}
        </p>
        <p className="mf-rules-test-evidence">
          查询条件：{queryResult.submittedTitle ?? "-"}
          {queryResult.submittedYear === null ||
          queryResult.submittedYear === undefined
            ? ""
            : `（${queryResult.submittedYear}）`}
        </p>
        {identity ? (
          <p className="mf-rules-test-evidence">
            识别身份：{text(identity.title) ?? "-"}
            {typeof identity.year === "number" ? `（${identity.year}）` : ""}
            {text(identity.mediaType) === "tv" ? " · 剧集" : " · 电影"}
          </p>
        ) : null}
        {candidates.length > 0 ? (
          <ul className="mf-rules-test-candidates">
            {candidates.map((candidate, index) => (
              <li key={`${text(candidate.providerId) ?? index}-${index}`}>
                {text(candidate.title) ?? "-"}
                {typeof candidate.year === "number"
                  ? `（${candidate.year}）`
                  : ""}
                {` · 匹配分 ${numberText(candidate.score)}`}
              </li>
            ))}
          </ul>
        ) : null}
        {model.message ? (
          <p className="mf-rules-test-evidence">{model.message}</p>
        ) : null}
        {model.nextAction ? (
          <p className="mf-rules-test-evidence">下一步：{model.nextAction}</p>
        ) : null}
        <StaleNote stale={queryStale} sample />
      </div>
    );
  })();

  return (
    <section
      className="mf-rules-object-test"
      aria-labelledby="mf-rules-metadata-diagnostics-title"
    >
      <h2 id="mf-rules-metadata-diagnostics-title" className="mf-sr-only">
        元数据诊断
      </h2>
      <p>
        诊断使用当前表单中尚未保存的服务与查询设置；打开卡片不会自动调用
        Provider。
      </p>
      <div className="mf-rules-metadata-checks">
        <section className="mf-rules-metadata-probe">
          <h3>测试连通性</h3>
          <p className="mf-rules-test-evidence">
            对当前候选配置对应的 Provider
            发起一次新的有界连通性探测，并区分缺少配置、鉴权失败、超时与限流。
          </p>
          <button
            type="button"
            className="mf-button mf-button-primary"
            onClick={() => void runConnectivity()}
            disabled={connection.kind === "running"}
          >
            {connection.kind === "running" ? "正在测试..." : "测试连通性"}
          </button>
          {connectionBody}
        </section>
        <section className="mf-rules-metadata-probe">
          <h3>查询指定媒体</h3>
          <p className="mf-rules-test-evidence">
            按该策略的查询类型、语言、区域与匹配规则查询一部电影或剧集，并分别反馈找到、无结果、需确认的候选或技术失败。
          </p>
          <div className="mf-rules-object-test-inputs">
            <label>
              媒体名称
              <input
                type="text"
                value={title}
                maxLength={120}
                placeholder="例如 黑客帝国"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label>
              年份（可选）
              <input
                type="number"
                min={1888}
                max={2100}
                value={year}
                placeholder="例如 1999"
                onChange={(event) => setYear(event.target.value)}
              />
            </label>
          </div>
          {inputError ? (
            <p className="mf-rules-field-error" role="alert">
              {inputError}
            </p>
          ) : null}
          <button
            type="button"
            className="mf-button mf-button-primary"
            onClick={() => void runQuery()}
            disabled={query.kind === "running"}
          >
            {query.kind === "running" ? "正在查询..." : "查询指定媒体"}
          </button>
          {queryBody}
        </section>
      </div>
    </section>
  );
}

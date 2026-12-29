import { useEffect, useRef, useState } from "react";
import {
  authorityIdentity,
  ruleCandidateFields,
  type RuleFormAuthority,
  type RuleFormValue,
} from "../../entities/rules/rules-form";
import {
  isExactCatalogProvider,
  libreDmmFallbackId,
  libreDmmProviderId,
  metadataCatalogLabel,
  multiCatalogProviderId,
  sourceCatalogLabel,
} from "../../entities/shared/metadata-catalogs";
import { fetchRuleFormAuthority } from "../../shared/api/rules-workspace-api";
import {
  runRulesObjectAnalysis,
  type RulesAnalysisModel,
} from "../../shared/api/rules-analysis-api";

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
 * The inventory's observed Active is the other freshness fact: when it moves
 * ahead of the form authority, or the server rejects that baseline, both
 * existing results become evidence of their own submitted version. The card's
 * explicit `重新读取当前 Active` only rereads configuration; it keeps the form
 * draft, query sample and both result histories, and the operator still has to
 * submit each diagnostic again for the new revision.
 *
 * The requests reuse the existing object-analysis route and Provider ports; they
 * publish nothing, mutate no Storage and grant no execution authority.
 */

interface Props {
  readonly token: string;
  readonly authority: RuleFormAuthority;
  readonly values: Readonly<Record<string, RuleFormValue>>;
  readonly objectId: string | null;
  /** The exact Active version the surrounding inventory last read. */
  readonly observedActive: {
    readonly version: number;
    readonly sequence: number;
  } | null;
}

interface DiagnosticActive {
  readonly key: string;
  readonly revisionId: string;
  /** The exact identity version a submission must send. */
  readonly expectedVersion: number;
  /** The configuration's own version and sequence, shown beside the identity. */
  readonly version: number;
  readonly sequence: number;
  readonly digest: string;
}

interface CompletedResult {
  readonly requestId: number;
  readonly active: DiagnosticActive;
  readonly settingsKey: string;
  readonly settings: Readonly<Record<string, RuleFormValue>>;
  readonly sampleKey?: string;
  readonly submittedTitle?: string;
  readonly submittedYear?: number | null;
  readonly model: RulesAnalysisModel;
}

type StaleReason = "active" | "input" | null;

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

/** The immutable Active identity, plus the versions both readings expose. */
function activeSnapshot(authority: RuleFormAuthority): DiagnosticActive {
  const identity = authorityIdentity(authority.active);
  const version = authority.active.version;
  const sequence =
    typeof authority.active.revisionSequence === "number"
      ? authority.active.revisionSequence
      : identity.expectedVersion;
  return {
    key: `${identity.expectedRevisionId}\u0000${identity.expectedVersion}\u0000${identity.expectedDigest}`,
    revisionId: identity.expectedRevisionId,
    expectedVersion: identity.expectedVersion,
    version:
      typeof version === "number" && Number.isSafeInteger(version)
        ? version
        : identity.expectedVersion,
    sequence,
    digest: identity.expectedDigest,
  };
}

function settingsSnapshot(
  values: Readonly<Record<string, RuleFormValue>>,
): Readonly<Record<string, RuleFormValue>> {
  return Object.fromEntries(
    SETTINGS_FIELDS.map((field) => [field, values[field] ?? null]),
  );
}

function observedIsNewer(
  observed: Props["observedActive"],
  active: DiagnosticActive,
): boolean {
  return (
    observed !== null &&
    (observed.sequence > active.sequence || observed.version > active.version)
  );
}

function isStaleActiveCode(code: string): boolean {
  return (
    code === "configuration_version_conflict" ||
    code === "configuration_conflict"
  );
}

function activeReadFailureCopy(code: string): string {
  if (code === "forbidden" || code === "unauthorized")
    return "当前身份没有读取当前 Active 的权限，请重新确认会话后再次读取";
  if (code === "transport_unavailable" || code === "service_unavailable")
    return "暂时无法连接配置服务，请稍后再次读取";
  if (isStaleActiveCode(code))
    return "配置服务的 Active 仍在切换，请稍后再次读取";
  return "当前 Active 读取没有完成，请稍后再次读取";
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
  reason,
  sample = false,
  submittedVersion,
  activeRereadRequired,
  currentActiveVersion,
}: {
  readonly reason: StaleReason;
  readonly sample?: boolean;
  readonly submittedVersion: number;
  /** Whether the card's one recovery area still needs an Active reread. */
  readonly activeRereadRequired: boolean;
  readonly currentActiveVersion: number;
}) {
  if (reason === null) return null;
  return (
    <p className="mf-rules-test-stale" role="status">
      {reason === "active"
        ? activeRereadRequired
          ? `已发布配置变化：下面的结果是按提交时的 Active 版本 ${submittedVersion} 产生的，已过期。`
          : `已发布配置变化：下面的结果是按提交时的 Active 版本 ${submittedVersion} 产生的，已过期。当前已读取 Active 版本 ${currentActiveVersion}；请点击本项诊断按钮重新运行。`
        : `${
            sample ? "设置或查询条件已变化" : "设置已变化"
          }：下面的结果是按变化前的候选产生的，已过期，请重新测试。`}
    </p>
  );
}

function SubmittedEvidence({ result }: { readonly result: CompletedResult }) {
  return (
    <details className="mf-rules-test-submission">
      <summary>本次提交的候选、样本与 Active</summary>
      <dl>
        <dt>Active</dt>
        <dd>
          版本 {result.active.version} · 序号 {result.active.sequence} · 修订{" "}
          <code title={result.active.revisionId}>
            {result.active.revisionId}
          </code>{" "}
          · 摘要{" "}
          <code title={result.active.digest}>{result.active.digest}</code>
        </dd>
        <dt>候选设置</dt>
        <dd>
          {SETTINGS_FIELDS.map((field) => (
            <span key={field}>
              {field}={JSON.stringify(result.settings[field] ?? null)}
              {"；"}
            </span>
          ))}
        </dd>
        {result.sampleKey === undefined ? null : (
          <>
            <dt>查询样本</dt>
            <dd>
              {result.submittedTitle ?? "-"}
              {result.submittedYear === null ||
              result.submittedYear === undefined
                ? ""
                : `（${result.submittedYear}）`}
            </dd>
          </>
        )}
      </dl>
    </details>
  );
}

export function MetadataDiagnostics({
  token,
  authority,
  values,
  objectId,
  observedActive,
}: Props) {
  const catalog = metadataCatalogLabel(values.providerId);
  const catalogLookup = isExactCatalogProvider(values.providerId);
  const libreDmmOnly = values.providerId === libreDmmProviderId;
  const libreDmmFallback = values.providerId === libreDmmFallbackId;
  const mountedRef = useRef(true);
  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  const [syncedAuthority, setSyncedAuthority] = useState(authority);
  const [diagnosticAuthority, setDiagnosticAuthority] = useState(authority);
  const [activeReadRequired, setActiveReadRequired] = useState(false);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  // The card's own authority movement (an explicit adopt or re-check) replaces
  // this diagnostic baseline; the local re-read moves only this test area.
  if (syncedAuthority !== authority) {
    setSyncedAuthority(authority);
    setDiagnosticAuthority(authority);
    setActiveReadRequired(false);
    setReading(false);
    setReadError(null);
  }

  const currentActive = activeSnapshot(diagnosticAuthority);
  const observedNewer = observedIsNewer(observedActive, currentActive);
  const authorityReadRequired = observedNewer || activeReadRequired;
  const connectionRequest = useRef(0);
  const queryRequest = useRef(0);
  const [connection, setConnection] = useState<ProbeState>({ kind: "idle" });
  const [query, setQuery] = useState<ProbeState>({ kind: "idle" });
  const [title, setTitle] = useState("");
  const [year, setYear] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const currentSettingsKey = settingsKey(values);
  const currentSettings = settingsSnapshot(values);
  const currentQueryKey = queryKey(title, parseYear(year));

  const submittedBody = (
    diagnostic: "connectivity" | "query",
    sample: unknown,
    valuesAtSubmit: Readonly<Record<string, RuleFormValue>>,
    activeAtSubmit: DiagnosticActive,
  ) => ({
    expectedRevisionId: activeAtSubmit.revisionId,
    expectedVersion: activeAtSubmit.expectedVersion,
    expectedDigest: activeAtSubmit.digest,
    candidate: {
      family: "metadataPolicies",
      objectId,
      values: ruleCandidateFields("metadataPolicies", valuesAtSubmit),
    },
    sample,
    liveMetadata: false,
    diagnostic,
  });

  /**
   * Re-read only configuration. The form draft, query sample and both result
   * histories remain mounted; no diagnostic is submitted until the operator
   * presses that diagnostic's own button again.
   */
  const rereadActive = async () => {
    if (reading) return;
    setReading(true);
    setReadError(null);
    const response = await fetchRuleFormAuthority(token);
    if (!mountedRef.current) return;
    setReading(false);
    if (!response.ok) {
      setReadError(activeReadFailureCopy(response.code));
      return;
    }
    setDiagnosticAuthority(response.model);
    setActiveReadRequired(false);
  };

  const runConnectivity = async () => {
    const previous = connection;
    const activeAtSubmit = currentActive;
    const settingsAtSubmit = currentSettings;
    const settingsKeyAtSubmit = currentSettingsKey;
    const requestId = connectionRequest.current + 1;
    connectionRequest.current = requestId;
    setConnection({ kind: "running", requestId });
    const response = await runRulesObjectAnalysis(
      token,
      "metadataPolicies",
      submittedBody("connectivity", null, values, activeAtSubmit),
    );
    if (!mountedRef.current || connectionRequest.current !== requestId) return;
    if (!response.ok) {
      if (isStaleActiveCode(response.code)) {
        // Keep the earlier evidence and enter the same in-card recovery as an
        // observed newer Active; no raw conflict code reaches the operator.
        setConnection(previous);
        setActiveReadRequired(true);
        return;
      }
      setConnection({ kind: "error", code: response.code });
      return;
    }
    setConnection({
      kind: "done",
      requestId,
      active: activeAtSubmit,
      settingsKey: settingsKeyAtSubmit,
      settings: settingsAtSubmit,
      model: response.model,
    });
  };

  const runQuery = async () => {
    const boundedTitle = title.trim();
    if (boundedTitle.length === 0) {
      setInputError(
        catalogLookup ? "请输入完整番号" : "请输入要查询的媒体名称",
      );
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
    const previous = query;
    const activeAtSubmit = currentActive;
    const settingsAtSubmit = currentSettings;
    const settingsKeyAtSubmit = currentSettingsKey;
    const sampleKeyAtSubmit = queryKey(boundedTitle, boundedYear ?? null);
    const requestId = queryRequest.current + 1;
    queryRequest.current = requestId;
    setQuery({ kind: "running", requestId });
    const response = await runRulesObjectAnalysis(
      token,
      "metadataPolicies",
      submittedBody(
        "query",
        {
          title: boundedTitle,
          ...(boundedYear === undefined ? {} : { year: boundedYear }),
        },
        values,
        activeAtSubmit,
      ),
    );
    if (!mountedRef.current || queryRequest.current !== requestId) return;
    if (!response.ok) {
      if (isStaleActiveCode(response.code)) {
        setQuery(previous);
        setActiveReadRequired(true);
        return;
      }
      setQuery({ kind: "error", code: response.code });
      return;
    }
    setQuery({
      kind: "done",
      requestId,
      active: activeAtSubmit,
      settingsKey: settingsKeyAtSubmit,
      settings: settingsAtSubmit,
      sampleKey: sampleKeyAtSubmit,
      submittedTitle: boundedTitle,
      submittedYear: boundedYear ?? null,
      model: response.model,
    });
  };

  const connectionResult = connection.kind === "done" ? connection : null;
  const queryResult = query.kind === "done" ? query : null;
  const staleReasonFor = (
    result: CompletedResult | null,
    sampleKey?: string,
  ): StaleReason => {
    if (result === null) return null;
    if (authorityReadRequired || result.active.key !== currentActive.key)
      return "active";
    if (observedIsNewer(observedActive, result.active)) return "active";
    if (result.settingsKey !== currentSettingsKey) return "input";
    if (sampleKey !== undefined && result.sampleKey !== sampleKey)
      return "input";
    return null;
  };
  const connectionStale = staleReasonFor(connectionResult);
  const queryStale = staleReasonFor(queryResult, currentQueryKey);
  const recoveryMessage = (() => {
    if (reading) return "正在重新读取当前 Active...";
    if (readError !== null)
      return `重新读取当前 Active 失败：${readError}。入口保持可用；表单草稿、媒体名称、年份和两项已有结果均已保留，可再次读取。`;
    if (activeReadRequired)
      return `已发布配置变化：服务端拒绝了旧 Active 基线，本卡诊断仍基于 Active 版本 ${currentActive.version}（序号 ${currentActive.sequence}）。`;
    return `已发布配置变化：清单已观察到更新的 Active，本卡诊断仍基于 Active 版本 ${currentActive.version}（序号 ${currentActive.sequence}）。`;
  })();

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
        <StaleNote
          reason={connectionStale}
          submittedVersion={connectionResult.active.version}
          activeRereadRequired={authorityReadRequired}
          currentActiveVersion={currentActive.version}
        />
        <SubmittedEvidence result={connectionResult} />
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
    const sourceCatalog = text(identity?.sourceCatalog);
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
            {sourceCatalog
              ? ` · 片库：${sourceCatalogLabel(sourceCatalog)}`
              : ""}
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
        <StaleNote
          reason={queryStale}
          sample
          submittedVersion={queryResult.active.version}
          activeRereadRequired={authorityReadRequired}
          currentActiveVersion={currentActive.version}
        />
        <SubmittedEvidence result={queryResult} />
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
      {authorityReadRequired ? (
        <div className="mf-rules-metadata-recovery">
          <p role={readError === null ? "status" : "alert"}>
            {recoveryMessage}
          </p>
          <p className="mf-rules-test-evidence">
            重新读取当前 Active
            后再运行诊断；读取只获取配置，不会改变表单草稿、媒体名称、年份或两项已有结果。
          </p>
          <button
            type="button"
            className="mf-button mf-button-primary"
            onClick={() => void rereadActive()}
            disabled={reading}
          >
            {reading ? "正在重新读取当前 Active..." : "重新读取当前 Active"}
          </button>
        </div>
      ) : null}
      <div className="mf-rules-metadata-checks">
        {!libreDmmOnly ? (
          <section className="mf-rules-metadata-probe">
            <h3>测试连通性</h3>
            <p className="mf-rules-test-evidence">
              {libreDmmFallback
                ? "只验证 javinfo 补查所用的 API Key，不查询作品，不消耗余额。"
                : catalog
                  ? "验证 javinfo API Key，不查询作品，不消耗余额。"
                  : "对当前候选 Provider 发起一次有界连通性探测。"}
            </p>
            <button
              type="button"
              className="mf-button mf-button-primary"
              onClick={() => void runConnectivity()}
              disabled={connection.kind === "running" || authorityReadRequired}
            >
              {connection.kind === "running" ? "正在测试..." : "测试连通性"}
            </button>
            {connectionBody}
          </section>
        ) : null}
        <section className="mf-rules-metadata-probe">
          <h3>查询指定媒体</h3>
          <p className="mf-rules-test-evidence">
            {libreDmmOnly
              ? "按完整番号查询配置的 LibreDMM 站点。"
              : libreDmmFallback
                ? "先查 LibreDMM，仅在明确查无此作品时补查 javinfo；补查成功可能计费。"
                : values.providerId === multiCatalogProviderId
                  ? "按完整番号合并查询适用片库；成功查询可能消耗账户余额。"
                  : catalog
                    ? `按完整番号查询 ${catalog}；成功查询可能消耗账户余额。`
                    : "按当前策略查询一部电影或剧集。"}
          </p>
          <div className="mf-rules-object-test-inputs">
            <label>
              {catalogLookup ? "番号" : "媒体名称"}
              <input
                type="text"
                value={title}
                maxLength={120}
                placeholder={
                  values.providerId === "javinfo-javarch"
                    ? "例如 FC2-PPV-1234567"
                    : catalogLookup
                      ? "例如 ABC-123"
                      : "例如 黑客帝国"
                }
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
            disabled={query.kind === "running" || authorityReadRequired}
          >
            {query.kind === "running" ? "正在查询..." : "查询指定媒体"}
          </button>
          {queryBody}
        </section>
      </div>
    </section>
  );
}

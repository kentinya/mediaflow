import { useEffect, useMemo, useRef, useState } from "react";
import {
  authorityIdentity,
  ruleCandidateFields,
  type RuleFormAuthority,
  type RuleFormFamily,
} from "../../entities/rules/rules-form";
import {
  runRulesObjectAnalysis,
  type RulesAnalysisModel,
} from "../../shared/api/rules-analysis-api";
import { RULE_FAMILY_LABELS } from "../../entities/rules/rules-workspace";
import type { FormValues } from "./rules-policy-form-fields";

/**
 * RO-4 object-scoped local test.
 *
 * Every Add/copy/Edit form tests the exact unsaved object it is editing using
 * only that object's own necessary inputs. This panel never submits on open,
 * edit, navigation, refresh or reconnect: only the explicit button does, and it
 * always sends the current form values, sample and observed Active identity.
 *
 * A local conclusion is deliberately kept separate from runtime eligibility and
 * complete-flow readiness, and it never claims publication or execution
 * authority.
 */

type AnalysisInput =
  /** No extra input: a definition/reference/effect check. */
  | "none"
  /** A typed identity sample (movie/TV metadata, naming or classification). */
  | "identity";

interface FamilyAnalysisSpec {
  readonly input: AnalysisInput;
  readonly action: string;
  readonly summary: string;
  readonly liveMetadata: boolean;
}

const FAMILY_ANALYSIS: Readonly<Record<RuleFormFamily, FamilyAnalysisSpec>> = {
  metadataPolicies: {
    input: "identity",
    action: `测试该${RULE_FAMILY_LABELS.metadataPolicies}`,
    summary:
      "离线校验本策略自身的 Provider/查询/语言/请求/匹配设置,不需要凭据;实时测试必须显式勾选。",
    liveMetadata: true,
  },
  namingPolicies: {
    input: "identity",
    action: `测试该${RULE_FAMILY_LABELS.namingPolicies}`,
    summary: "使用合成样本预览当前电影或剧集模板。",
    liveMetadata: false,
  },
  classificationPolicies: {
    input: "identity",
    action: `测试该${RULE_FAMILY_LABELS.classificationPolicies}`,
    summary: "使用合成样本检查匹配规则与目标路径。",
    liveMetadata: false,
  },
  organizePolicies: {
    input: "none",
    action: `解释该${RULE_FAMILY_LABELS.organizePolicies}`,
    summary:
      "解释本策略的操作、冲突、附件、去重、回滚、清理与回退,并列出显式高风险权限。物理就绪保持未检查。",
    liveMetadata: false,
  },
};

interface AnalysisRun {
  readonly id: number;
  readonly submittedKey: string;
  readonly sampleLabel: string;
  readonly pending: boolean;
  readonly model: RulesAnalysisModel | null;
  readonly error: string | null;
  readonly failureStage: string | null;
  readonly nextAction: string | null;
  readonly stale: boolean;
}

interface IdentitySample {
  readonly title: string;
  readonly originalTitle: string;
  readonly mediaType: "movie" | "tv";
  readonly recognitionType: string;
  readonly provider: string;
  readonly providerId: string;
  readonly year: string;
  readonly season: string;
  readonly episode: string;
  readonly episodes: string;
  readonly episodeTitle: string;
  readonly extension: string;
  readonly resolution: string;
  readonly source: string;
  readonly videoCodec: string;
  readonly audio: string;
  readonly hdr: string;
  readonly version: string;
  readonly releaseGroup: string;
  readonly genres: string;
  readonly countries: string;
  readonly languages: string;
  readonly keywords: string;
  readonly overview: string;
}

const INITIAL_IDENTITY: IdentitySample = {
  title: "The Matrix",
  originalTitle: "",
  mediaType: "movie",
  recognitionType: "",
  provider: "",
  providerId: "",
  year: "1999",
  season: "",
  episode: "",
  episodes: "",
  episodeTitle: "",
  extension: "mkv",
  resolution: "",
  source: "",
  videoCodec: "",
  audio: "",
  hdr: "",
  version: "",
  releaseGroup: "",
  genres: "",
  countries: "",
  languages: "",
  keywords: "",
  overview: "",
};

function optionalInteger(value: string, label: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 9999)
    throw new Error(`${label} 必须是 0 到 9999 的整数`);
  return parsed;
}

function compactList(value: string, label: string): string[] {
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length > 64 || items.some((item) => item.length > 200))
    throw new Error(`${label} 最多 64 项,每项不超过 200 个字符`);
  return items;
}

function boundedText(
  value: string,
  label: string,
  maxLength: number,
): string | undefined {
  const normalized = value.trim();
  if (normalized.length > maxLength || normalized.includes("\0"))
    throw new Error(`${label} 不能超过 ${maxLength} 个字符`);
  return normalized || undefined;
}

function buildIdentitySample(
  fields: IdentitySample,
  recognitionType: string,
  family: RuleFormFamily,
): Record<string, unknown> {
  if (!fields.title.trim()) throw new Error("样本标题不能为空");
  const sample: Record<string, unknown> = {
    title: fields.title.trim(),
    mediaType: fields.mediaType,
  };
  const selectedRecognitionType =
    recognitionType.trim() || fields.recognitionType.trim();
  if (selectedRecognitionType) sample.recognitionType = selectedRecognitionType;
  for (const [key, value, label] of [["year", fields.year, "年份"]] as const) {
    const parsed = optionalInteger(value, label);
    if (parsed !== undefined) sample[key] = parsed;
  }
  if (family === "namingPolicies") {
    for (const [key, value, label] of [
      ["season", fields.season, "季"],
      ["episode", fields.episode, "集"],
    ] as const) {
      const parsed = optionalInteger(value, label);
      if (parsed !== undefined) sample[key] = parsed;
    }
    const episodes = fields.episodes.trim()
      ? fields.episodes.split(",").map((item) => {
          const parsed = Number(item.trim());
          if (!Number.isInteger(parsed) || parsed < 0 || parsed > 9999)
            throw new Error("多集编号须为逗号分隔的 0 到 9999 整数");
          return parsed;
        })
      : [];
    if (episodes.length > 32) throw new Error("多集编号最多 32 项");
    if (episodes.length > 0) sample.episodes = episodes;
    for (const [key, value, label, maxLength] of [
      ["originalTitle", fields.originalTitle, "原始标题", 512],
      ["provider", fields.provider, "Provider", 64],
      ["providerId", fields.providerId, "Provider ID", 128],
      ["episodeTitle", fields.episodeTitle, "剧集标题", 512],
      ["extension", fields.extension, "扩展名", 16],
      ["resolution", fields.resolution, "分辨率标签", 64],
      ["source", fields.source, "来源标签", 64],
      ["videoCodec", fields.videoCodec, "视频编码标签", 64],
      ["audio", fields.audio, "音频标签", 64],
      ["hdr", fields.hdr, "HDR 标签", 64],
      ["version", fields.version, "版本标签", 64],
      ["releaseGroup", fields.releaseGroup, "发布组", 128],
    ] as const) {
      const normalized = boundedText(value, label, maxLength);
      if (normalized) sample[key] = normalized;
    }
  } else {
    for (const [key, value, label] of [
      ["genres", fields.genres, "类型"],
      ["countries", fields.countries, "国家/地区"],
      ["languages", fields.languages, "语言"],
      ["keywords", fields.keywords, "关键词"],
    ] as const) {
      const items = compactList(value, label);
      if (items.length > 0) sample[key] = items;
    }
    for (const [key, value, label, maxLength] of [
      ["originalTitle", fields.originalTitle, "原始标题", 512],
      ["providerId", fields.providerId, "番号", 128],
      ["overview", fields.overview, "简介", 2048],
    ] as const) {
      const normalized = boundedText(value, label, maxLength);
      if (normalized) sample[key] = normalized;
    }
  }
  return sample;
}

const NAMING_TEXT_FIELDS = [
  ["originalTitle", "原始标题", 512],
  ["provider", "Provider", 64],
  ["providerId", "Provider ID", 128],
  ["episodeTitle", "剧集标题", 512],
  ["extension", "扩展名", 16],
  ["resolution", "分辨率标签", 64],
  ["source", "来源标签", 64],
  ["videoCodec", "视频编码标签", 64],
  ["audio", "音频标签", 64],
  ["hdr", "HDR 标签", 64],
  ["version", "版本标签", 64],
  ["releaseGroup", "发布组", 128],
] as const satisfies readonly (readonly [
  keyof IdentitySample,
  string,
  number,
])[];

const CLASSIFICATION_TEXT_FIELDS = [
  ["originalTitle", "原始标题", 512],
  ["overview", "简介", 2048],
] as const satisfies readonly (readonly [
  keyof IdentitySample,
  string,
  number,
])[];

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

const OUTCOME_LABEL: Readonly<Record<string, string>> = {
  valid: "有效",
  matched: "匹配",
  not_matched: "不匹配",
  not_applicable: "不适用",
  invalid_input: "输入/配置无效",
  failed: "技术失败",
};

const APPLICABILITY_LABEL: Readonly<Record<string, string>> = {
  applicable: "适用",
  optional: "可选",
  not_applicable: "不适用",
};

/** One bounded condition/group trace, including nested AND/OR/NOT groups. */
function Blockers({ blockers }: { readonly blockers: readonly unknown[] }) {
  if (blockers.length === 0) return null;
  return (
    <>
      <h4>缺失阶段</h4>
      <ul>
        {blockers.map((item, index) => {
          const entry = record(item);
          return (
            <li key={`${String(entry?.stage)}-${index}`}>
              <strong>{text(entry?.stage) ?? "未知阶段"}</strong>:
              {text(entry?.message) ?? "无说明"}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function MetadataEvidence({
  result,
}: {
  readonly result: Readonly<Record<string, unknown>>;
}) {
  const settings = record(result.effectiveSettings);
  const readiness = record(result.credentialReadiness);
  const identity = record(result.identity);
  return (
    <>
      <dl>
        <dt>模式</dt>
        <dd>{text(result.mode) === "live" ? "实时测试" : "离线校验"}</dd>
        <dt>Provider</dt>
        <dd>{text(settings?.providerId) ?? "-"}</dd>
        <dt>查询类型</dt>
        <dd>{text(result.queryType) ?? "-"}</dd>
        <dt>已验证</dt>
        <dd>{result.verified === true ? "是" : "否"}</dd>
      </dl>
      <h4>凭据就绪(不含取值)</h4>
      <ul>
        {list(readiness?.fields)
          .map(record)
          .filter(Boolean)
          .map((item, index) => (
            <li key={`${text(item?.field)}-${index}`}>
              {text(item?.field) ?? "-"}: {text(item?.state) ?? "-"}
            </li>
          ))}
      </ul>
      {identity ? (
        <>
          <h4>识别身份</h4>
          <dl>
            <dt>标题</dt>
            <dd>{text(identity.title) ?? "-"}</dd>
            <dt>Provider ID</dt>
            <dd>{text(identity.providerId) ?? "-"}</dd>
          </dl>
        </>
      ) : null}
    </>
  );
}

function NamingEvidence({
  result,
}: {
  readonly result: Readonly<Record<string, unknown>>;
}) {
  const variables = record(result.renderedVariables);
  const decisions = list(result.missingVariableDecisions)
    .map(record)
    .filter(Boolean);
  return (
    <>
      <dl>
        <dt>目录</dt>
        <dd>{text(result.directory) ?? "-"}</dd>
        <dt>文件名</dt>
        <dd>{text(result.filename) ?? "-"}</dd>
        <dt>缺失变量策略</dt>
        <dd>{text(result.missingVariableStrategy) ?? "-"}</dd>
      </dl>
      <h4>模板变量</h4>
      <ul>
        {Object.entries(variables ?? {}).map(([name, value]) => (
          <li key={name}>
            <code>{name}</code> = {String(value)}
          </li>
        ))}
      </ul>
      {decisions.length > 0 ? (
        <>
          <h4>缺失变量取值</h4>
          <ul>
            {decisions.map((item, index) => (
              <li key={`${text(item?.variable)}-${index}`}>
                {text(item?.variable) ?? "-"} → {text(item?.decision) ?? "-"}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

function ClassificationEvidence({
  result,
}: {
  readonly result: Readonly<Record<string, unknown>>;
}) {
  return (
    <>
      <dl>
        <dt>状态</dt>
        <dd>{text(result.status) ?? "-"}</dd>
        <dt>匹配规则</dt>
        <dd>{text(result.matchedRuleId) ?? "无"}</dd>
        <dt>相对路径</dt>
        <dd>{text(result.relativePath) ?? "无"}</dd>
      </dl>
      {list(result.matchEvidence).length > 0 ? (
        <>
          <h4>匹配证据</h4>
          <ul>
            {list(result.matchEvidence).map((item, index) => (
              <li key={index}>{String(item)}</li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

function OrganizeEvidence({
  result,
}: {
  readonly result: Readonly<Record<string, unknown>>;
}) {
  return (
    <>
      <dl>
        <dt>操作</dt>
        <dd>{text(result.operation) ?? "-"}</dd>
        <dt>冲突策略</dt>
        <dd>{text(result.conflictStrategy) ?? "-"}</dd>
        <dt>覆盖授权</dt>
        <dd>{result.overwriteAuthorized === true ? "是(高风险)" : "否"}</dd>
        <dt>删除授权</dt>
        <dd>{result.deleteAuthorized === true ? "是(高风险)" : "否"}</dd>
        <dt>物理就绪</dt>
        <dd>{text(result.physicalReadiness) ?? "未检查"}</dd>
        <dt>执行就绪</dt>
        <dd>{text(result.executionReadiness) ?? "未检查"}</dd>
      </dl>
      <h4>所需存储能力</h4>
      <ul>
        {list(result.requiredStorageCapabilities).map((item, index) => (
          <li key={index}>{String(item)}</li>
        ))}
      </ul>
      {list(result.warnings).length > 0 ? (
        <>
          <h4>风险警告</h4>
          <ul>
            {list(result.warnings).map((item, index) => (
              <li key={index}>{String(item)}</li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

/**
 * The one-line business output of a finished run: what the local test
 * actually produced for this family. Everything technical (family id, raw
 * enums, revisions, call counters) stays in the diagnostics disclosure below.
 */
function analysisOutput(
  family: RuleFormFamily,
  model: RulesAnalysisModel,
): string {
  const result = record(model.result) ?? {};
  if (family === "namingPolicies") {
    return `目录 ${text(result.directory) ?? "-"} · 文件名 ${text(result.filename) ?? "-"}`;
  }
  if (family === "classificationPolicies") {
    return `匹配 ${text(result.matchedRuleId) ?? "无"} · 相对路径 ${text(result.relativePath) ?? "无"}`;
  }
  if (family === "metadataPolicies") {
    const settings = record(result.effectiveSettings);
    return `模式 ${text(result.mode) ?? "-"} · Provider ${text(settings?.providerId) ?? "-"} · 查询 ${text(result.queryType) ?? "-"}`;
  }
  return `操作 ${text(result.operation) ?? "-"} · 冲突策略 ${text(result.conflictStrategy) ?? "-"}`;
}

function AnalysisEvidence({
  family,
  result,
}: {
  readonly family: RuleFormFamily;
  readonly result: Readonly<Record<string, unknown>>;
}) {
  if (family === "metadataPolicies")
    return <MetadataEvidence result={result} />;
  if (family === "namingPolicies") return <NamingEvidence result={result} />;
  if (family === "classificationPolicies")
    return <ClassificationEvidence result={result} />;
  return <OrganizeEvidence result={result} />;
}

interface Props {
  readonly token: string;
  readonly family: RuleFormFamily;
  readonly objectId: string | null;
  readonly authority: RuleFormAuthority;
  readonly values: FormValues;
  readonly publicationEpoch?: number;
}

export function RulesObjectTestPanel({
  token,
  family,
  objectId,
  authority,
  values,
  publicationEpoch = 0,
}: Props) {
  const spec = FAMILY_ANALYSIS[family];
  const catalogGrouping =
    family === "classificationPolicies" &&
    list(values.rules).some(
      (rule) => record(record(rule)?.result)?.groupByCatalogPrefix === true,
    );
  const testTitle =
    family === "namingPolicies"
      ? "命名预览"
      : family === "classificationPolicies"
        ? "分类预览"
        : "测试与预览";
  const [identity, setIdentity] = useState<IdentitySample>(INITIAL_IDENTITY);
  const [liveMetadata, setLiveMetadata] = useState(false);
  const [busy, setBusy] = useState(false);
  // One current result position: a rerun replaces this exact evidence instead
  // of appending another copy of the whole result group.
  const [currentRun, setCurrentRun] = useState<AnalysisRun | null>(null);
  const nextId = useRef(1);
  const candidate = useMemo(
    () => ruleCandidateFields(family, values),
    [family, values],
  );
  const currentnessKey = JSON.stringify({
    candidate,
    sampleInput:
      spec.input === "none"
        ? null
        : family === "metadataPolicies" && !liveMetadata
          ? { liveMetadata: false }
          : { identity, liveMetadata },
    publicationEpoch,
  });
  const currentnessKeyRef = useRef(currentnessKey);
  const previousKey = useRef(currentnessKey);

  useEffect(() => {
    currentnessKeyRef.current = currentnessKey;
    if (previousKey.current === currentnessKey) return;
    previousKey.current = currentnessKey;
    // A relevant edit or Active change invalidates currency; the operator must
    // explicitly rerun. Nothing is resubmitted automatically.
    setCurrentRun((item) =>
      item === null || item.stale ? item : { ...item, stale: true },
    );
  }, [currentnessKey]);

  const changeIdentity = <K extends keyof IdentitySample>(
    field: K,
    value: IdentitySample[K],
  ) => setIdentity((current) => ({ ...current, [field]: value }));

  const run = async () => {
    if (
      spec.liveMetadata &&
      liveMetadata &&
      !window.confirm("实时元数据测试会访问已配置 Provider。确认继续吗?")
    )
      return;
    let sample: Record<string, unknown> | null = null;
    try {
      if (
        spec.input === "identity" &&
        (family !== "metadataPolicies" || liveMetadata)
      )
        sample = buildIdentitySample(identity, "", family);
    } catch (error) {
      setCurrentRun({
        id: nextId.current++,
        submittedKey: currentnessKey,
        sampleLabel: "当前输入",
        pending: false,
        model: null,
        error: "invalid_sample",
        failureStage: "sample",
        nextAction: String(error),
        stale: false,
      });
      return;
    }
    const submittedKey = currentnessKey;
    const id = nextId.current++;
    const sampleLabel =
      spec.input === "none"
        ? "对象定义/引用"
        : sample === null
          ? "离线本地配置(无身份样本)"
          : `${String(sample.title ?? "")} · ${String(sample.mediaType ?? "")}`;
    setCurrentRun({
      id,
      submittedKey,
      sampleLabel,
      pending: true,
      model: null,
      error: null,
      failureStage: null,
      nextAction: null,
      stale: false,
    });
    setBusy(true);
    const response = await runRulesObjectAnalysis(token, family, {
      ...authorityIdentity(authority.active),
      candidate: { family, objectId, values: candidate },
      sample,
      liveMetadata: spec.liveMetadata ? liveMetadata : false,
    });
    setBusy(false);
    // A response may only settle the run that is still current. A replaced or
    // superseded result can never be resurrected by a late arrival.
    setCurrentRun((item) =>
      item?.id !== id
        ? item
        : {
            ...item,
            pending: false,
            model: response.ok ? response.model : null,
            error: response.ok ? null : response.code,
            failureStage: response.ok
              ? null
              : (response.details?.stage ?? "request"),
            nextAction: response.ok
              ? null
              : (response.details?.nextAction ?? null),
            stale: item.stale || submittedKey !== currentnessKeyRef.current,
          },
    );
  };

  return (
    <section
      className="mf-rules-object-test"
      aria-labelledby="rules-object-test-title"
    >
      <h2 id="rules-object-test-title">{testTitle}</h2>
      <p>{spec.summary}</p>
      {spec.input !== "none" ? (
        <div className="mf-rules-object-test-inputs">
          {spec.input === "identity" &&
          (family !== "metadataPolicies" || liveMetadata) ? (
            <>
              {family === "metadataPolicies" ? (
                <label>
                  实时查询标题
                  <input
                    aria-label="测试样本标题"
                    value={identity.title}
                    maxLength={512}
                    onChange={(event) =>
                      changeIdentity("title", event.target.value)
                    }
                  />
                </label>
              ) : (
                <>
                  <div className="mf-rules-object-test-fields">
                    <label>
                      媒体类型
                      <select
                        aria-label="测试样本媒体类型"
                        value={identity.mediaType}
                        onChange={(event) =>
                          changeIdentity(
                            "mediaType",
                            event.target.value as "movie" | "tv",
                          )
                        }
                      >
                        <option value="movie">电影</option>
                        <option value="tv">剧集</option>
                      </select>
                    </label>
                    <label>
                      标题
                      <input
                        aria-label="测试样本标题"
                        value={identity.title}
                        maxLength={512}
                        onChange={(event) =>
                          changeIdentity("title", event.target.value)
                        }
                      />
                    </label>
                    <label>
                      年份
                      <input
                        aria-label="测试样本年份"
                        value={identity.year}
                        maxLength={4}
                        inputMode="numeric"
                        onChange={(event) =>
                          changeIdentity("year", event.target.value)
                        }
                      />
                    </label>
                    {catalogGrouping ? (
                      <label>
                        番号
                        <input
                          aria-label="测试样本番号"
                          value={identity.providerId}
                          maxLength={128}
                          placeholder="例如 ABC-123"
                          onChange={(event) =>
                            changeIdentity("providerId", event.target.value)
                          }
                        />
                      </label>
                    ) : null}
                    {family === "namingPolicies" ? (
                      <>
                        <label>
                          季号
                          <input
                            aria-label="测试样本季号"
                            value={identity.season}
                            maxLength={4}
                            inputMode="numeric"
                            onChange={(event) =>
                              changeIdentity("season", event.target.value)
                            }
                          />
                        </label>
                        <label>
                          集号
                          <input
                            aria-label="测试样本集号"
                            value={identity.episode}
                            maxLength={4}
                            inputMode="numeric"
                            onChange={(event) =>
                              changeIdentity("episode", event.target.value)
                            }
                          />
                        </label>
                      </>
                    ) : (
                      <>
                        <label>
                          题材
                          <input
                            aria-label="测试样本题材"
                            value={identity.genres}
                            placeholder="逗号分隔"
                            onChange={(event) =>
                              changeIdentity("genres", event.target.value)
                            }
                          />
                        </label>
                        <label>
                          国家 / 地区
                          <input
                            aria-label="测试样本国家 / 地区"
                            value={identity.countries}
                            placeholder="逗号分隔"
                            onChange={(event) =>
                              changeIdentity("countries", event.target.value)
                            }
                          />
                        </label>
                        <label>
                          语言
                          <input
                            aria-label="测试样本语言"
                            value={identity.languages}
                            placeholder="逗号分隔"
                            onChange={(event) =>
                              changeIdentity("languages", event.target.value)
                            }
                          />
                        </label>
                      </>
                    )}
                  </div>
                  <h3 className="mf-rules-object-test-extra-title">
                    其他样本字段
                  </h3>
                  <div className="mf-rules-object-test-fields">
                    <label>
                      识别类型样本
                      <input
                        aria-label="测试样本识别类型"
                        value={identity.recognitionType}
                        maxLength={64}
                        onChange={(event) =>
                          changeIdentity("recognitionType", event.target.value)
                        }
                      />
                    </label>
                    {family === "namingPolicies" ? (
                      <>
                        <label>
                          多集编号
                          <input
                            aria-label="测试样本多集编号"
                            value={identity.episodes}
                            placeholder="逗号分隔,如 1,2,3"
                            onChange={(event) =>
                              changeIdentity("episodes", event.target.value)
                            }
                          />
                        </label>
                        {NAMING_TEXT_FIELDS.map(([field, label, maxLength]) => (
                          <label key={field}>
                            {label}
                            <input
                              aria-label={`测试样本${label}`}
                              value={identity[field]}
                              maxLength={maxLength}
                              onChange={(event) =>
                                changeIdentity(field, event.target.value)
                              }
                            />
                          </label>
                        ))}
                      </>
                    ) : (
                      <>
                        <label>
                          关键词
                          <input
                            aria-label="测试样本关键词"
                            value={identity.keywords}
                            placeholder="逗号分隔"
                            onChange={(event) =>
                              changeIdentity("keywords", event.target.value)
                            }
                          />
                        </label>
                        {CLASSIFICATION_TEXT_FIELDS.map(
                          ([field, label, maxLength]) => (
                            <label key={field}>
                              {label}
                              <input
                                aria-label={`测试样本${label}`}
                                value={identity[field]}
                                maxLength={maxLength}
                                onChange={(event) =>
                                  changeIdentity(field, event.target.value)
                                }
                              />
                            </label>
                          ),
                        )}
                      </>
                    )}
                  </div>
                </>
              )}
            </>
          ) : null}
        </div>
      ) : null}
      {spec.liveMetadata ? (
        <label>
          <input
            type="checkbox"
            aria-label="允许实时元数据测试"
            checked={liveMetadata}
            onChange={(event) => setLiveMetadata(event.target.checked)}
          />
          允许实时 Metadata Provider 测试(离线校验不需要凭据)
        </label>
      ) : null}
      <div className="mf-actions">
        <button
          type="button"
          className="mf-button mf-button-primary"
          onClick={() => void run()}
          disabled={busy}
        >
          {spec.action}
        </button>
      </div>
      {currentRun !== null ? (
        <article
          key={currentRun.id}
          className="mf-rules-object-test-result"
          aria-live="polite"
        >
          <h3>本地测试结果</h3>
          <p>样本/上下文: {currentRun.sampleLabel}</p>
          {currentRun.pending ? (
            <p role="status">正在测试提交时的未保存对象...</p>
          ) : null}
          {currentRun.stale || currentRun.model?.stale ? (
            <p role="status">
              该结果已过期;当前表单、样本或 Active 已变化,请显式重新运行。
            </p>
          ) : null}
          {currentRun.error ? (
            <div className="mf-rules-object-test-summary" role="alert">
              <dl>
                <dt>结论</dt>
                <dd>测试未完成:提交前的输入被拒绝,没有产生测试结论。</dd>
                <dt>原因</dt>
                <dd>
                  {currentRun.error}(阶段:
                  {currentRun.failureStage ?? "未知"})。
                </dd>
                <dt>下一步</dt>
                <dd>
                  {currentRun.nextAction ??
                    "检查相关输入与当前 Active 后显式重跑"}
                  。输入仍保留。
                </dd>
              </dl>
            </div>
          ) : null}
          {currentRun.model ? (
            <>
              <div className="mf-rules-object-test-summary">
                <dl>
                  <dt>结论</dt>
                  <dd>{currentRun.model.conclusion}</dd>
                  <dt>实际输出</dt>
                  <dd>{analysisOutput(family, currentRun.model)}</dd>
                  <dt>原因</dt>
                  <dd>
                    {currentRun.model.message ??
                      "基于当前未保存候选与所选样本完成本地求值。"}
                  </dd>
                  <dt>下一步</dt>
                  <dd>
                    {currentRun.model.nextAction ??
                      "按结论决定是否保持或修正候选;本地测试不代替发布或完整流程检查。"}
                  </dd>
                </dl>
              </div>
              <p className="mf-rules-object-test-meta">
                结果类别{" "}
                {OUTCOME_LABEL[currentRun.model.outcome] ??
                  currentRun.model.outcome}
                · 适用性{" "}
                {APPLICABILITY_LABEL[currentRun.model.applicability] ??
                  currentRun.model.applicability}{" "}
                · 运行时资格{" "}
                {currentRun.model.runtimeEligibility === "separate"
                  ? "与本次本地结论分开判定"
                  : currentRun.model.runtimeEligibility}{" "}
                · 完整流程就绪{" "}
                {currentRun.model.readiness === null
                  ? "不适用(本地测试不判定完整流程)"
                  : currentRun.model.readiness === "complete_plan_ready"
                    ? "完整计划就绪"
                    : "受阻"}
              </p>
              <p>本地测试不发布、不激活、不产生可执行工作,也不授予执行权限。</p>
              <Blockers blockers={currentRun.model.blockers} />
              <AnalysisEvidence
                family={family}
                result={currentRun.model.result}
              />
              <details className="mf-rules-object-test-diagnostics">
                <summary>诊断信息</summary>
                <dl>
                  <dt>family / objectId</dt>
                  <dd>
                    {currentRun.model.family} /{" "}
                    {currentRun.model.objectId ?? "-"}
                  </dd>
                  <dt>原始结果类别 / 适用性</dt>
                  <dd>
                    {currentRun.model.outcome} /{" "}
                    {currentRun.model.applicability}
                  </dd>
                  <dt>候选状态</dt>
                  <dd>{currentRun.model.candidateState}</dd>
                  <dt>候选修订 / 版本</dt>
                  <dd>
                    {currentRun.model.revisionId.slice(0, 8)}... ·{" "}
                    {currentRun.model.revisionVersion}
                  </dd>
                  <dt>Provider 调用 / Storage 读取</dt>
                  <dd>
                    {currentRun.model.providerCalls} /{" "}
                    {currentRun.model.storageReads}
                  </dd>
                  <dt>失败类别 / 合成身份</dt>
                  <dd>
                    {currentRun.model.failureCategory ?? "-"} /{" "}
                    {currentRun.model.syntheticIdentity ? "是" : "否"}
                  </dd>
                </dl>
              </details>
              <details className="mf-rules-object-test-advanced">
                <summary>高级 / 支持:查看完整证据 JSON</summary>
                <pre>{JSON.stringify(currentRun.model.result, null, 2)}</pre>
              </details>
            </>
          ) : null}
          {!currentRun.pending ? (
            <div className="mf-actions">
              <button
                type="button"
                className="mf-button"
                onClick={() => void run()}
                disabled={busy}
              >
                用当前输入重新运行此项
              </button>
            </div>
          ) : null}
        </article>
      ) : null}
    </section>
  );
}

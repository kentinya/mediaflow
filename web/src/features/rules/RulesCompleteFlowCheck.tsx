import { useEffect, useRef, useState } from "react";
import { fetchRuleFormAuthority } from "../../shared/api/rules-workspace-api";
import {
  runRulesCompleteFlow,
  type RulesAnalysisModel,
} from "../../shared/api/rules-analysis-api";
import {
  startCommandSubmission,
  type CommandSubmission,
} from "../../shared/ui/command-submission";
import {
  authorityIdentity,
  type RuleFormAuthority,
} from "../../entities/rules/rules-form";
import { GENRE_OPTIONS } from "./classification-condition-options";

/**
 * The separately labelled RO-4 complete-flow check, reached only from Rules
 * recognition configuration settings.
 *
 * It deliberately reuses the complete Python chain (recognition competition →
 * output type/binding → Metadata identity → Naming → Classification → complete
 * OrganizePlan) instead of one object's local test. Offline identity is
 * explicitly synthetic and performs no Provider call; live Metadata stays a
 * separate explicit choice. It never publishes, activates, creates executable
 * work or mutates media.
 */

interface Props {
  readonly token: string | null;
  readonly observedActive: {
    readonly version: number;
    readonly sequence: number;
  } | null;
  /** True only while the complete-check tab is the visible panel. */
  readonly active?: boolean;
}

interface SubmittedRun {
  readonly inputKey: string;
  readonly input: {
    readonly resourceLibraryId: string;
    readonly syntheticPath: string;
    readonly title: string;
    readonly mediaType: "movie" | "tv";
    readonly year: string;
    readonly genre: string;
    readonly liveMetadata: boolean;
  };
  readonly activeKey: string;
  readonly activeVersion: number;
  readonly activeSequence: number;
  readonly observedActiveKey: string;
}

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

function observedIdentityKey(active: Props["observedActive"]): string {
  return active === null ? "no-active" : `${active.version}:${active.sequence}`;
}

function activeSequence(active: Readonly<Record<string, unknown>>): number {
  const value = active.revisionSequence ?? active.sequence ?? active.version;
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

function activeVersion(active: Readonly<Record<string, unknown>>): number {
  return typeof active.version === "number" &&
    Number.isSafeInteger(active.version)
    ? active.version
    : 0;
}

function authorityKey(authority: RuleFormAuthority): string {
  return JSON.stringify(authorityIdentity(authority.active));
}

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

function CompleteFlowEvidence({
  model,
}: {
  readonly model: RulesAnalysisModel;
}) {
  const result = model.result;
  const recognition = record(result.recognition);
  const policy = record(result.policy);
  const naming = record(result.naming);
  const classification = record(result.classification);
  const plan = record(result.plan);
  const conflicts = list(plan?.conflicts).map(record).filter(Boolean);
  return (
    <>
      <h4>识别竞争</h4>
      <dl>
        <dt>状态</dt>
        <dd>{text(recognition?.status) ?? "未知"}</dd>
        <dt>RecognitionType</dt>
        <dd>{text(recognition?.recognitionType) ?? "未识别"}</dd>
        <dt>胜出规则</dt>
        <dd>{text(recognition?.ruleId) ?? "无"}</dd>
      </dl>
      <h4>已解析策略</h4>
      {policy ? (
        <ul>
          <li>Metadata: {text(policy.metadataPolicy) ?? "-"}</li>
          <li>Naming: {text(policy.namingPolicy) ?? "-"}</li>
          <li>Classification: {text(policy.classificationPolicy) ?? "-"}</li>
          <li>Organize: {text(policy.organizePolicy) ?? "-"}</li>
        </ul>
      ) : (
        <p>没有可解析的下游绑定。</p>
      )}
      <h4>命名与分类</h4>
      <dl>
        <dt>命名阶段</dt>
        <dd>{text(naming?.status) ?? "未到达"}</dd>
        <dt>命名目录</dt>
        <dd>{text(naming?.directory) ?? text(naming?.message) ?? "未生成"}</dd>
        <dt>命名文件</dt>
        <dd>{text(naming?.filename) ?? text(naming?.message) ?? "未生成"}</dd>
        <dt>分类阶段</dt>
        <dd>{text(classification?.status) ?? "未到达"}</dd>
        <dt>目标媒体库</dt>
        <dd>
          {text(plan?.mediaLibraryId) ??
            text(classification?.mediaLibraryId) ??
            text(classification?.message) ??
            "未生成"}
        </dd>
        <dt>分类相对路径</dt>
        <dd>
          {text(classification?.relativePath) ??
            text(classification?.message) ??
            "未生成"}
        </dd>
      </dl>
      <h4>完整整理计划</h4>
      {plan ? (
        <>
          <dl>
            <dt>目标路径</dt>
            <dd>{text(plan.target) ?? "-"}</dd>
            <dt>操作</dt>
            <dd>{text(plan.operation) ?? "-"}</dd>
            <dt>计划状态</dt>
            <dd>{text(plan.status) ?? "-"}</dd>
          </dl>
          {conflicts.length > 0 ? (
            <>
              <h5>冲突</h5>
              <ul>
                {conflicts.map((item, index) => (
                  <li key={index}>
                    {text(item?.type) ?? "冲突"}: {text(item?.message) ?? "-"}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : (
        <p>尚未生成完整整理计划。</p>
      )}
    </>
  );
}

export function RulesCompleteFlowCheck({
  token,
  observedActive,
  active = true,
}: Props) {
  // The complete-flow authority is read only when the operator deliberately
  // opens this entry, so merely landing on Rules Overview stays a single
  // read-only inventory request and never prepares or submits an analysis.
  const [authority, setAuthority] = useState<RuleFormAuthority | null>(null);
  const [opening, setOpening] = useState(false);
  const [resourceLibraryId, setResourceLibraryId] = useState("");
  const [syntheticPath, setSyntheticPath] = useState(
    "电影/Example.Movie.2024.mkv",
  );
  const [title, setTitle] = useState("Example Movie");
  const [mediaType, setMediaType] = useState<"movie" | "tv">("movie");
  const [year, setYear] = useState("2024");
  const [genre, setGenre] = useState("");
  const [liveMetadata, setLiveMetadata] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progressShown, setProgressShown] = useState(false);
  const submissionRef = useRef<CommandSubmission | null>(null);
  const [model, setModel] = useState<RulesAnalysisModel | null>(null);
  const [submitted, setSubmitted] = useState<SubmittedRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [nextAction, setNextAction] = useState<string | null>(null);
  const [activeReadRequired, setActiveReadRequired] = useState(false);
  useEffect(
    () => () => {
      submissionRef.current?.stop();
      submissionRef.current = null;
    },
    [],
  );

  const currentInput = {
    resourceLibraryId,
    syntheticPath,
    title,
    mediaType,
    year,
    genre,
    liveMetadata,
  };
  const currentInputKey = JSON.stringify(currentInput);
  const currentAuthorityKey =
    authority === null ? null : authorityKey(authority);
  const currentObservedActiveKey = observedIdentityKey(observedActive);
  const authorityStale =
    authority !== null &&
    (observedActive === null ||
      observedActive.sequence > activeSequence(authority.active) ||
      observedActive.version > activeVersion(authority.active));
  const authorityReadRequired = authorityStale || activeReadRequired;
  const resultStale =
    model !== null &&
    submitted !== null &&
    (model.stale ||
      submitted.inputKey !== currentInputKey ||
      submitted.activeKey !== currentAuthorityKey ||
      submitted.observedActiveKey !== currentObservedActiveKey ||
      observedActive === null ||
      observedActive.sequence > submitted.activeSequence ||
      observedActive.version > submitted.activeVersion);
  const activeReadStatus =
    authority !== null && (authorityReadRequired || authorityStale)
      ? opening
        ? {
            message: activeReadRequired
              ? "正在重新读取当前 Active..."
              : "正在刷新当前 Active...",
            instruction: "原完整流程检查在读取成功前保持不可运行。",
          }
        : activeReadRequired
          ? error === "configuration_version_conflict"
            ? {
                message: "当前 Active 已变化，原完整流程检查不可继续。",
                instruction:
                  "重新读取当前 Active 后再运行；已输入内容和未保存草稿会保留。",
              }
            : readFailed
              ? {
                  message:
                    "重新读取当前 Active 失败，原完整流程检查仍不可继续。",
                  instruction:
                    "请稍后再次重新读取当前 Active；已输入内容和未保存草稿会保留，读取成功后再运行。",
                }
              : null
          : readFailed
            ? {
                message: "刷新当前 Active 失败，原完整流程检查仍基于旧版本。",
                instruction:
                  "请稍后再次刷新当前 Active；已输入内容和未保存草稿会保留，刷新成功后再运行。",
              }
            : {
                message: "已观察到更新的 Active，原完整流程检查基于旧版本。",
                instruction:
                  "刷新当前 Active 后再运行；已输入内容和未保存草稿会保留。",
              }
      : null;

  const readAuthority = async () => {
    setOpening(true);
    setReadFailed(false);
    setError(null);
    setNextAction(null);
    const response = await fetchRuleFormAuthority(token);
    setOpening(false);
    if (!response.ok) {
      setReadFailed(true);
      setError(response.code);
      setNextAction(response.details?.nextAction ?? null);
      return;
    }
    setAuthority(response.model);
    setActiveReadRequired(false);
    // Initialize the sample once. Refreshing authority must retain the
    // operator's selected source; a removed/disabled source stays visible as
    // the prior input until the operator deliberately chooses a current one.
    if (authority === null) {
      setResourceLibraryId(
        response.model.resourceLibraries.find((item) => item.enabled)?.id ?? "",
      );
    }
  };

  const autoOpened = useRef(false);
  // Entering the tab performs one read-only authority read so the check
  // inputs and the exact Active version are ready without a second click.
  // No analysis or Provider call runs until the operator presses Run.
  useEffect(() => {
    if (!active || autoOpened.current) return;
    autoOpened.current = true;
    void readAuthority();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const refreshAuthority = async () => {
    // Keep every submitted input and the old result. A fresh authority read is
    // explicit; it never replays the complete-flow request.
    await readAuthority();
  };

  const run = () => {
    if (authority === null) {
      setError("not_opened");
      setNextAction("请等待当前 Active 与来源资源库读取完成后再运行");
      return;
    }
    if (authorityReadRequired) {
      setError("active_changed");
      setNextAction("重新读取当前 Active 后,再显式重新运行完整流程检查");
      return;
    }
    if (!resourceLibraryId) {
      setError("invalid_input");
      setNextAction("请选择一个已启用的 ResourceLibrary");
      return;
    }
    const selectedResourceLibrary = authority.resourceLibraries.find(
      (item) => item.id === resourceLibraryId,
    );
    if (!selectedResourceLibrary?.enabled) {
      setError("invalid_input");
      setNextAction("请选择当前 Active 中已启用的来源资源库");
      return;
    }
    if (!syntheticPath.trim() || syntheticPath.length > 4096) {
      setError("invalid_input");
      setNextAction("需要一个不超过 4096 个字符的合成路径");
      return;
    }
    if (
      liveMetadata &&
      !window.confirm("实时完整流程会访问已配置 Provider。确认继续吗?")
    )
      return;
    const input = { ...currentInput };
    const inputKey = JSON.stringify(input);
    const submittedAuthorityKey =
      currentAuthorityKey ?? authorityKey(authority);
    const submittedObservationKey = currentObservedActiveKey;
    const parsedYear = Number(input.year);
    const opened = authority;
    setBusy(true);
    setProgressShown(false);
    setReadFailed(false);
    setError(null);
    setNextAction(null);
    submissionRef.current?.stop();
    submissionRef.current = startCommandSubmission<
      Awaited<ReturnType<typeof runRulesCompleteFlow>>,
      never
    >({
      send: () =>
        runRulesCompleteFlow(token, {
          ...authorityIdentity(opened.active),
          resourceLibraryId: input.resourceLibraryId,
          syntheticPath: input.syntheticPath.trim(),
          liveMetadata: input.liveMetadata,
          syntheticIdentity: input.liveMetadata
            ? null
            : {
                title: input.title.trim() || "Example Movie",
                mediaType: input.mediaType,
                ...(Number.isInteger(parsedYear) ? { year: parsedYear } : {}),
                ...(input.genre !== "" ? { genres: [input.genre] } : {}),
              },
        }),
      answered: () => true,
      deadlineMs: null,
      revealMs: 0,
      onProgress: () => setProgressShown(true),
      onOutcome: (outcome) => {
        submissionRef.current = null;
        setBusy(false);
        setProgressShown(false);
        if (outcome.kind !== "reply") return;
        const response = outcome.value;
        if (response.ok) {
          setModel(response.model);
          setSubmitted({
            inputKey,
            input,
            activeKey: submittedAuthorityKey,
            activeVersion: activeVersion(opened.active),
            activeSequence: activeSequence(opened.active),
            observedActiveKey: submittedObservationKey,
          });
          return;
        }
        setModel(null);
        if (response.code === "configuration_version_conflict") {
          setActiveReadRequired(true);
        }
        setError(response.code);
        setNextAction(response.details?.nextAction ?? null);
      },
    });
  };

  return (
    <section
      className="mf-rules-complete-flow"
      aria-labelledby="rules-complete-flow-title"
    >
      <h3 id="rules-complete-flow-title">检查已发布配置</h3>
      <p>
        使用已发布配置检查识别到目标路径。未保存内容不参与；不检查存储连通性，也不执行文件整理。
      </p>
      {authority === null ? (
        <p role="status">
          {opening ? "正在读取当前 Active..." : "当前 Active 尚未读取完成。"}
        </p>
      ) : null}
      {authority !== null ? (
        <div className="mf-rules-complete-flow-inputs">
          <label>
            来源资源库
            <select
              aria-label="完整流程来源资源库"
              value={resourceLibraryId}
              onChange={(event) => setResourceLibraryId(event.target.value)}
            >
              <option value="">请选择来源资源库</option>
              {resourceLibraryId !== "" &&
              !authority.resourceLibraries.some(
                (item) => item.id === resourceLibraryId,
              ) ? (
                <option value={resourceLibraryId} disabled>
                  {resourceLibraryId} (当前 Active 中不可用)
                </option>
              ) : null}
              {authority.resourceLibraries.map((item) => (
                <option key={item.id} value={item.id} disabled={!item.enabled}>
                  {item.name} ({item.id}){item.enabled ? "" : " - 已停用"}
                </option>
              ))}
            </select>
          </label>
          <label>
            合成文件路径
            <input
              aria-label="完整流程合成路径"
              value={syntheticPath}
              maxLength={4096}
              onChange={(event) => setSyntheticPath(event.target.value)}
            />
          </label>
          <label>
            合成媒体名称
            <input
              aria-label="完整流程合成身份标题"
              value={title}
              maxLength={512}
              onChange={(event) => setTitle(event.target.value)}
              disabled={liveMetadata}
            />
          </label>
          <label>
            年份
            <input
              aria-label="完整流程合成身份年份"
              value={year}
              maxLength={4}
              onChange={(event) => setYear(event.target.value)}
              disabled={liveMetadata}
            />
          </label>
          <label>
            媒体类型
            <select
              aria-label="完整流程合成身份媒体类型"
              value={mediaType}
              onChange={(event) =>
                setMediaType(event.target.value as "movie" | "tv")
              }
              disabled={liveMetadata}
            >
              <option value="movie">电影</option>
              <option value="tv">剧集</option>
            </select>
          </label>
          <label>
            题材
            <select
              aria-label="完整流程合成身份题材"
              value={genre}
              onChange={(event) => setGenre(event.target.value)}
              disabled={liveMetadata}
            >
              <option value="">未指定</option>
              {GENRE_OPTIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {authority !== null ? (
        <label>
          <input
            type="checkbox"
            aria-label="完整流程允许实时元数据"
            checked={liveMetadata}
            onChange={(event) => setLiveMetadata(event.target.checked)}
          />
          使用实时 Metadata Provider（默认离线合成身份，运行时需再次确认）
        </label>
      ) : null}
      {authority !== null ? (
        <div className="mf-actions mf-rules-complete-flow-actions">
          {authorityReadRequired ? (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={() => void refreshAuthority()}
              disabled={busy || opening}
            >
              {authorityStale ? "刷新当前 Active" : "重新读取当前 Active"}
            </button>
          ) : null}
          <button
            type="button"
            className="mf-button mf-button-primary"
            onClick={run}
            disabled={busy || opening || authorityReadRequired}
          >
            {progressShown
              ? "正在运行完整流程..."
              : model
                ? "重新运行完整流程检查"
                : "运行完整流程检查"}
          </button>
          {activeReadStatus ? (
            <div className="mf-rules-complete-flow-status" role="status">
              <p>{activeReadStatus.message}</p>
              <p>{activeReadStatus.instruction}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      {error &&
      !(
        authority !== null &&
        (readFailed || error === "configuration_version_conflict")
      ) ? (
        <div role="alert">
          <p>
            {authority === null
              ? `当前 Active 读取失败: ${error}。`
              : `完整流程检查未能提交: ${error}。`}
          </p>
          <p>
            下一步:
            {nextAction ??
              (authority === null
                ? "重新读取当前 Active 后再运行检查"
                : "刷新当前 Active 后显式重跑")}
            。
          </p>
          {authority === null ? (
            <div className="mf-actions">
              <button
                type="button"
                onClick={() => void readAuthority()}
                disabled={opening}
              >
                {opening ? "正在重新读取当前 Active..." : "重新读取当前 Active"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {model ? (
        <article className="mf-rules-complete-flow-result" aria-live="polite">
          <h4>
            {resultStale ? "过期结果 · " : ""}
            {model.conclusion}
          </h4>
          <dl>
            <dt>结果类别</dt>
            <dd>{model.outcome}</dd>
            <dt>完整流程就绪</dt>
            <dd>
              {model.readiness === "complete_plan_ready"
                ? resultStale
                  ? "提交时完整计划就绪(已过期)"
                  : "完整计划就绪"
                : model.readiness === "blocked"
                  ? "受阻"
                  : "未知"}
            </dd>
            <dt>身份来源</dt>
            <dd>
              {model.identityStatus === "live_provider"
                ? "实时 Provider"
                : model.identityStatus === "synthetic_offline"
                  ? "离线合成身份(未验证)"
                  : "未到达"}
            </dd>
            <dt>执行权限</dt>
            <dd>{model.executionAuthorityGranted ?? "无"}</dd>
            <dt>Provider 调用</dt>
            <dd>{model.providerCalls}</dd>
          </dl>
          {resultStale ? (
            <p role="status">
              该结果已过期，仅代表提交时的输入与
              Active。当前输入已保留；确认后重新运行，不会自动重提。
            </p>
          ) : null}
          {submitted ? (
            <details className="mf-rules-complete-flow-submitted-input">
              <summary>查看本次提交的输入与 Active 摘要</summary>
              <dl>
                <dt>来源资源库</dt>
                <dd>{submitted.input.resourceLibraryId}</dd>
                <dt>来源路径</dt>
                <dd>{submitted.input.syntheticPath}</dd>
                <dt>身份</dt>
                <dd>
                  {submitted.input.title} · {submitted.input.mediaType} ·{" "}
                  {submitted.input.year || "未提供年份"}
                  {submitted.input.genre
                    ? ` · ${GENRE_OPTIONS.find((item) => item.value === submitted.input.genre)?.label ?? submitted.input.genre}`
                    : " · 未指定题材"}
                </dd>
                <dt>Metadata 模式</dt>
                <dd>
                  {submitted.input.liveMetadata
                    ? "显式实时 Provider"
                    : "离线合成身份"}
                </dd>
                <dt>Active</dt>
                <dd>
                  版本 {submitted.activeVersion} · 序号{" "}
                  {submitted.activeSequence}
                </dd>
              </dl>
            </details>
          ) : null}
          {model.message ? <p>{model.message}</p> : null}
          {model.nextAction ? <p>下一步: {model.nextAction}</p> : null}
          <Blockers blockers={model.blockers} />
          <CompleteFlowEvidence model={model} />
          <details className="mf-rules-complete-flow-advanced">
            <summary>高级 / 支持:查看完整证据 JSON</summary>
            <pre>{JSON.stringify(model.result, null, 2)}</pre>
          </details>
        </article>
      ) : null}
    </section>
  );
}

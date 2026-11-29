/**
 * Shared native system runtime settings form and adoption readback.
 *
 * The existing System Settings page is the one ordinary editor for the three
 * shared runtime fields, so the same values, backend authority and readback can
 * never diverge into a second store or a second validation path.
 *
 * The panel keeps three truths visually separate and never promotes one into
 * another:
 *
 * 1. **published target** — the exact Active values and identity;
 * 2. **input** — what the operator has typed, preserved across a background
 *    readback until it is saved or explicitly discarded, and remembered
 *    together with the publication identity editing started from;
 * 3. **adoption** — what each live resident process reports it installed.
 *
 * A background refetch may update the *readback* but never silently re-arms the
 * operator's old input against a newer publication: an edit keeps the identity it
 * was written against, so a concurrent writer's change is refused as stale
 * (with the input retained) instead of being silently reverted by this save.
 *
 * A successful Save therefore says "published, adoption pending" until the
 * consumers' own reports prove otherwise, and an unknown outcome blocks every
 * further save until durable reconciliation proves what happened.  That
 * unresolved submission survives a real reload, principal-scoped.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { useReadReveal } from "../../shared/ui/read-reveal";
import {
  fetchAutomationSettings,
  fetchAuthenticatedPrincipal,
  reconcileAutomationSettings,
  saveAutomationSettings,
} from "../../shared/api/api-client";
import {
  ADOPTION_STATUS_LABELS,
  AUTOMATION_ENGINE_FIELDS,
  automationSettingsBody,
  automationSettingsReconcileBody,
  type AutomationEngineField,
  type AutomationEngineFieldView,
  type AutomationSettingsModel,
  type ConsumerAdoptionView,
  type PublishedTargetView,
} from "../../entities/operations/automation-settings";
import type { AutomationSettingsRead } from "../../shared/api/api-client";
import {
  newSubmissionId,
  readPendingSubmission,
  writePendingSubmission,
  type PendingEngineSettingsSubmission,
  type RetainedEngineSettingsSubmission,
} from "./automation-settings-session";
import { prefersReducedMotion } from "./automation-card-shell";
import {
  planRecovery,
  sameTypedValue,
  type FieldResolution,
} from "./automation-settings-recovery";

const QUERY_KEY = ["operations", "automation-engine-settings"] as const;
const PRINCIPAL_QUERY_KEY = ["authenticated-principal"] as const;

/** Which backend failure stage/reason copy the operator sees. */
const FAILURE_STAGE_LABELS: Readonly<Record<string, string>> = {
  read: "读取",
  compose: "组装候选配置",
  persist: "保存后继修订",
  validate: "整份候选校验",
  prepare: "准备运行时绑定",
  activate: "发布 Active",
};

const FIELD_SUMMARIES: Readonly<Record<AutomationEngineField, string>> = {
  "automation.maximumActiveJobs":
    "系统整理队列中等待与运行中的整理 Task 总数上限，不是线程或文件并行数。",
  "automation.workerPollSeconds":
    "共享 Worker 检查整理与普通异步文件工作的间隔。",
  "automation.schedulerPollSeconds": "Scheduler 检查自动化定义是否到期的间隔。",
};

type FormState = Readonly<Record<string, string>>;

/** The publication identity one edit was written against. */
type Baseline = Pick<
  PublishedTargetView,
  "revisionId" | "revisionVersion" | "digest"
>;

interface EditState {
  /**
   * The publication identity *and the published values* editing started from.
   *
   * The values are what makes a later recovery safe: without them the form can
   * only see the operator's whole input, and re-arming it against a newer
   * publication would silently revert a field this operator never touched.
   * They are always the exact values this form actually read, never the
   * current Active values supplied after the fact.
   */
  readonly baseline: Baseline;
  readonly baselineValues: FormState;
  readonly input: FormState;
}

/** Presentation length of one engine-region height handoff (B52.2-02). */
const ENGINE_HANDOFF_MS = 300;

/**
 * Keep one read-driven stage change from kicking the content below away
 * (Slice52 RO-3 / B52.2-02).
 *
 * On System Settings this region sits in normal flow *above* a reading block
 * (the rule-readiness panel) that is already on screen while the region's own
 * first read is still answering. Every visual stage the read passes through
 * that changes this region's height — waiting line in, waiting line out,
 * ready form, no-publish state, failure/refetch branches — would otherwise
 * push that already-read block in a single frame. The hook keeps the region's
 * real rendered height per commit and, only when the stage itself changed,
 * interpolates the old height to the new one with one short Web Animations
 * run, so the layout below adapts gradually instead of jumping.
 *
 * Only presentation moves: nothing here delays the request, an error, an
 * authorization branch or ready content, a stage change that keeps its height
 * does not animate, ordinary re-renders never interrupt a running handoff,
 * and reduced-motion goes straight to the new height.
 */
function useReadStageHandoff(stage: string): RefObject<HTMLDivElement | null> {
  const regionRef = useRef<HTMLDivElement | null>(null);
  // Last committed visual height: the current stage's natural height, or the
  // running handoff's in-flight height while one plays.
  const visualHeightRef = useRef<number | null>(null);
  const stageRef = useRef<string | null>(null);
  const glideRef = useRef<Animation | null>(null);
  // No dependency array: this must observe every commit so an ordinary
  // same-stage re-render only re-tracks height, while a stage change gets its
  // handoff from the height actually on screen at that moment.
  useLayoutEffect(() => {
    const region = regionRef.current;
    if (region === null) return;
    const previousStage = stageRef.current;
    const stageChanged = previousStage !== null && previousStage !== stage;
    stageRef.current = stage;
    const glide = glideRef.current;
    if (glide !== null) {
      const inFlight = region.getBoundingClientRect().height;
      if (!stageChanged) {
        visualHeightRef.current = inFlight;
        return;
      }
      // The next handoff starts from the height actually on screen now.
      visualHeightRef.current = inFlight;
      glide.cancel();
      glideRef.current = null;
      region.style.overflow = "";
    }
    const start = visualHeightRef.current;
    const end = region.getBoundingClientRect().height;
    visualHeightRef.current = end;
    if (previousStage === null || !stageChanged) return;
    if (start === null || Math.abs(end - start) < 1) return;
    if (prefersReducedMotion()) return;
    // During the handoff the new stage's content is taller/shorter than the
    // animated box; clip to it so the block below is pushed frame by frame
    // instead of being overlapped by overflowing content.
    region.style.overflow = "hidden";
    const handoff = region.animate(
      [{ height: `${start}px` }, { height: `${end}px` }],
      { duration: ENGINE_HANDOFF_MS, easing: "ease-out" },
    );
    glideRef.current = handoff;
    handoff.addEventListener("finish", () => {
      if (glideRef.current !== handoff) return;
      glideRef.current = null;
      region.style.overflow = "";
    });
  });
  useEffect(
    () => () => {
      glideRef.current?.cancel();
      glideRef.current = null;
    },
    [],
  );
  return regionRef;
}

function publishValues(target: PublishedTargetView): FormState {
  const next: Record<string, string> = {};
  for (const field of AUTOMATION_ENGINE_FIELDS) {
    const value = target.values[field];
    next[field] = value === undefined ? "" : String(value);
  }
  return next;
}

function sameValues(a: FormState, b: FormState): boolean {
  return AUTOMATION_ENGINE_FIELDS.every((field) =>
    sameTypedValue(a[field], b[field]),
  );
}

function baselineOf(target: PublishedTargetView): Baseline {
  return {
    revisionId: target.revisionId,
    revisionVersion: target.revisionVersion,
    digest: target.digest,
  };
}

function sameBaseline(a: Baseline, b: Baseline): boolean {
  return a.revisionId === b.revisionId && a.digest === b.digest;
}

/**
 * Re-base input typed during an outstanding Save onto the newly published
 * target.
 *
 * Only the fields the operator actually changed *after* the request started are
 * carried over; every other field takes the just-published value.  The
 * comparison must use the edit snapshot the request started from, never the
 * merged candidate this request actually sent: those are different values by
 * construction, so comparing against the candidate would relabel another
 * writer's preserved field as a fresh keystroke and restore its old value.
 */
function rebaseOnto(
  newer: FormState,
  started: FormState,
  published: PublishedTargetView,
): FormState {
  const base = publishValues(published);
  const rebased: Record<string, string> = { ...base };
  for (const field of AUTOMATION_ENGINE_FIELDS) {
    if (!sameTypedValue(newer[field], started[field])) {
      rebased[field] = newer[field] ?? "";
    }
  }
  return rebased;
}

/**
 * One explicit same-field decision, bound to the published value it reviewed.
 *
 * Binding the choice to the exact current value is what stops a decision made
 * for one publication from being inherited silently by a different one: if that
 * field's published value changes again, the choice no longer applies and the
 * conflict has to be reviewed again.
 */
interface ResolutionChoice {
  readonly choice: FieldResolution;
  /** The current published value this choice was made against. */
  readonly current: string;
}

/**
 * Only choices that still review the *currently* published value apply.
 *
 * A decision made against one publication is not inherited by a different one:
 * if that field's published value changes again, the conflict has to be reviewed
 * again.  This is a pure filter so the recovery plan stays a memoizable value.
 */
function reviewedResolutions(
  resolutions: Readonly<Record<string, ResolutionChoice | undefined>>,
  published: PublishedTargetView,
): Record<string, FieldResolution | undefined> {
  const current = publishValues(published);
  const reviewed: Record<string, FieldResolution | undefined> = {};
  for (const field of AUTOMATION_ENGINE_FIELDS) {
    const entry = resolutions[field];
    if (entry !== undefined && sameTypedValue(entry.current, current[field])) {
      reviewed[field] = entry.choice;
    }
  }
  return reviewed;
}

const RUNTIME_SERVICE_LABELS: Readonly<
  Record<string, { readonly name: string; readonly subtitle: string | null }>
> = {
  api: { name: "整理任务队列上限", subtitle: null },
  worker: { name: "执行服务（Worker）", subtitle: "任务检查间隔" },
  scheduler: { name: "调度器（Scheduler）", subtitle: "自动化检查间隔" },
};

const RUNTIME_ORDER = ["api", "worker", "scheduler"] as const;

const RUNTIME_STATUS_NOTES: Readonly<Record<string, string>> = {
  adopted: "当前使用已发布的设置。",
  pending: "服务会在下一次可更新设置时切换。",
  unreported: "稍后再查看服务报告。",
  override: "核对启动参数或部署配置。",
  stale: "检查服务运行状态和数据库连接。",
  unavailable: "检查服务与共享数据库的连接，再刷新页面。",
  schema_incompatible: "检查服务是否与当前 MediaFlow 版本一致，升级后重启。",
};

function runtimeServiceStartNote(service: string): string {
  if (service === "worker") return "启动执行服务后再查看。";
  if (service === "scheduler") return "启动调度器后再查看。";
  return "启动该服务后再查看。";
}

function runtimeNextAction(
  status: ConsumerAdoptionView["instances"][number]["status"],
  service: string,
  overrideSource: string | null,
  durableState: string,
): string | null {
  if (status === "adopted") return null;
  if (status === "stopped" || status === "stopped_unreported") {
    return runtimeServiceStartNote(service);
  }
  if (status === "override") {
    if (overrideSource === "cli") {
      return "当前使用命令行覆盖值，移除启动参数覆盖并重启该服务后即可采用发布值。";
    }
    if (overrideSource === "deployment") {
      return "当前使用部署覆盖值，移除部署配置覆盖并重启该服务后即可采用发布值。";
    }
    return RUNTIME_STATUS_NOTES.override;
  }
  if (status === "stale" && durableState === "consumer_heartbeat_stale") {
    return "服务心跳过期，请检查进程状态或重启该服务。";
  }
  return RUNTIME_STATUS_NOTES[status] ?? null;
}

function serviceField(service: string): string | null {
  if (service === "api") return "automation.maximumActiveJobs";
  if (service === "worker") return "automation.workerPollSeconds";
  if (service === "scheduler") return "automation.schedulerPollSeconds";
  return null;
}

function serviceHeading(service: string): string {
  if (service === "api") return "系统整理队列上限";
  if (service === "worker") return "Worker 轮询";
  if (service === "scheduler") return "调度器轮询";
  return service;
}

/** One service line of the combined runtime adoption card. */
function RuntimeService({
  consumer,
  fields,
}: {
  readonly consumer: ConsumerAdoptionView;
  readonly fields: readonly AutomationEngineFieldView[];
}) {
  const meta = RUNTIME_SERVICE_LABELS[consumer.service] ?? {
    name: consumer.service,
    subtitle: null,
  };
  const fieldPath = serviceField(consumer.service);
  const field = fields.find((item) => item.fieldPath === fieldPath);
  const unit = field?.unit ?? "";
  const local = consumer.basis === "api_local";
  const instances = consumer.instances;
  const statuses = new Set(instances.map((instance) => instance.status));
  const values = new Set(instances.map((instance) => instance.effectiveValue));
  const confirmed = instances.filter(
    (instance) => instance.status === "adopted",
  ).length;
  const published = local
    ? (consumer.publishedValues["automation.maximumActiveJobs"] ?? null)
    : consumer.publishedValue;
  const withUnit = (value: number | null): string =>
    value === null ? "未报告" : `${value}${unit === "" ? "" : ` ${unit}`}`;
  let actual: string;
  if (local) {
    actual = "按发布值执行";
  } else if (values.size > 1) {
    actual = values.has(null) ? "部分实例未报告" : "各实例使用值不同";
  } else if (values.size === 1) {
    actual = withUnit(values.values().next().value ?? null);
  } else {
    actual = "未取得使用值";
  }
  let state: string;
  let note: string | null;
  let tone: "confirmed" | "attention" = "attention";
  if (local) {
    state = "随发布更新";
    note = "提交或继续整理任务时检查这个上限。";
    tone = "confirmed";
  } else if (consumer.adopted) {
    state = "已生效";
    note = "全部当前实例已采用";
    tone = "confirmed";
  } else if (instances.length === 0) {
    if (consumer.durableState === "no_consumer_registered") {
      state = "未检测到运行实例";
      note = runtimeServiceStartNote(consumer.service);
    } else if (consumer.durableState === "no_current_consumer") {
      state = "未检测到运行实例";
      note =
        "当前没有该服务的存活实例，请确认该服务正在运行并能连接共享数据库。";
    } else {
      state = "状态暂不可读";
      note =
        "当前没有取得该服务的采用证据，请检查服务与共享数据库的连接后刷新。";
    }
  } else if (statuses.size === 1) {
    const status = instances[0].status;
    state = ADOPTION_STATUS_LABELS[status];
    const overrideSources = new Set(
      instances.map((instance) => instance.overrideSource),
    );
    const sharedOverride =
      overrideSources.size === 1 ? instances[0].overrideSource : null;
    const durableStates = new Set(
      instances.map((instance) => instance.durableState),
    );
    const sharedDurableState =
      durableStates.size === 1 ? instances[0].durableState : "";
    note = runtimeNextAction(
      status,
      consumer.service,
      sharedOverride,
      sharedDurableState,
    );
  } else {
    state = confirmed > 0 ? "部分已生效" : "各实例状态不同";
    note = `${confirmed} / ${consumer.instanceCount} 个实例已确认，展开查看其余实例。`;
  }
  return (
    <section
      className="mf-runtime-service"
      aria-label={`${serviceHeading(consumer.service)}采用情况`}
    >
      <div className="mf-runtime-service-row">
        <div className="mf-runtime-service-name">
          <h3>{meta.name}</h3>
          {meta.subtitle === null ? null : <p>{meta.subtitle}</p>}
        </div>
        <dl className="mf-runtime-service-values">
          <div>
            <dt>已发布</dt>
            <dd>{withUnit(published)}</dd>
          </div>
          <div>
            <dt>实际使用</dt>
            <dd>{actual}</dd>
          </div>
        </dl>
        <span className="mf-runtime-service-state" data-tone={tone}>
          {state}
        </span>
      </div>
      {note === null ? null : <p className="mf-runtime-service-note">{note}</p>}
      {instances.length > 0 || consumer.historyCount > 0 ? (
        <details className="mf-runtime-service-details">
          <summary>
            {instances.length > 0
              ? `实例详情（${consumer.instanceCount}）`
              : `历史实例（${consumer.historyCount}）`}
          </summary>
          {instances.length > 0 ? (
            <ul>
              {instances.map((instance) => {
                const override =
                  instance.overrideSource === "cli"
                    ? "命令行覆盖"
                    : instance.overrideSource === "deployment"
                      ? "部署覆盖"
                      : null;
                const statusLabel =
                  statuses.size === 1 && instance.status !== "adopted"
                    ? ""
                    : ADOPTION_STATUS_LABELS[instance.status];
                const guidance = runtimeNextAction(
                  instance.status,
                  consumer.service,
                  instance.overrideSource,
                  instance.durableState,
                );
                return (
                  <li key={instance.instanceId}>
                    <code>{instance.instanceId}</code>
                    <p>
                      {statusLabel === "" ? null : (
                        <>
                          <span>{statusLabel}</span>
                          <span> · </span>
                        </>
                      )}
                      <span>{`实际使用 ${withUnit(instance.effectiveValue)}${override === null ? "" : ` · ${override}`}`}</span>
                    </p>
                    {guidance === null ? null : <p>{guidance}</p>}
                    <details>
                      <summary>实例诊断</summary>
                      <dl>
                        <dt>发布的修订</dt>
                        <dd>{instance.publishedRevisionId ?? "—"}</dd>
                        <dt>进程报告的修订</dt>
                        <dd>{instance.reportedRevisionId ?? "—"}</dd>
                        <dt>报告时间</dt>
                        <dd>{instance.reportedAt ?? "—"}</dd>
                        <dt>状态代码</dt>
                        <dd>{instance.durableState || "—"}</dd>
                      </dl>
                    </details>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {consumer.historyCount > 0 ? (
            <div className="mf-runtime-service-history">
              <p>历史注册（{consumer.historyCount}）</p>
              <ul>
                {consumer.history.map((entry) => (
                  <li key={entry.instanceId}>
                    <code>{entry.instanceId}</code>
                    <span>
                      {entry.liveness === "stopped" ? "已停止" : "心跳过期"}
                    </span>
                  </li>
                ))}
              </ul>
              {consumer.historyCount > consumer.history.length ? (
                <p>
                  仅显示最近的 {consumer.history.length} 个历史身份，共{" "}
                  {consumer.historyCount} 个。
                </p>
              ) : null}
            </div>
          ) : null}
        </details>
      ) : null}
    </section>
  );
}

/** The one combined published/actual/status card below the engine form. */
function RuntimeAdoptionCard({
  model,
}: {
  readonly model: AutomationSettingsModel;
}) {
  const byService = new Map(
    model.consumers.map((consumer) => [consumer.service, consumer]),
  );
  return (
    <section
      className="mf-panel mf-runtime-adoption"
      aria-label="运行参数生效状态"
    >
      <header className="mf-runtime-header">
        <h2>运行参数生效状态</h2>
        <p>
          {model.adoption.allAdopted
            ? "运行设置已生效"
            : `尚未确认全部服务已使用当前设置；${model.adoption.adoptedConsumers} / ${model.adoption.consumers} 项服务设置已确认生效。`}
        </p>
      </header>
      {RUNTIME_ORDER.filter((service) => byService.has(service)).map(
        (service) => (
          <RuntimeService
            key={service}
            consumer={byService.get(service) as ConsumerAdoptionView}
            fields={model.fields}
          />
        ),
      )}
    </section>
  );
}

export function AutomationSettingsPanel() {
  const token = useAuthToken();
  const authGeneration = useAuthGeneration();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => fetchAutomationSettings(token),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // The readback must show real adoption movement, so it is re-read on a
    // bounded interval while this surface is open.  A read has no side effect.
    refetchInterval: 5_000,
  });
  // The backend-authenticated identity scopes the retained unknown submission.
  // It is a read only; it never admits work or grants authority.
  const principalQuery = useQuery({
    queryKey: [...PRINCIPAL_QUERY_KEY, authGeneration],
    queryFn: () => fetchAuthenticatedPrincipal(token),
    enabled: token !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 60_000,
  });
  const principalId = principalQuery.data?.principalId ?? null;
  const model = query.data?.ok === true ? query.data.model : null;
  // Slice52 RO-3 (B52.2-02): on System Settings this panel mounts only after
  // the page's own configuration status has resolved, so its first engine read
  // always starts inside an already-visible workspace. The waiting banner is
  // revealed only when that read is genuinely slow: a fast or cached return
  // shows the form directly instead of flashing one line the form then
  // replaces, while a slow read keeps one stable, perceivable state. Only the
  // presentation is gated — the request, the shared auth/read boundary,
  // failures and ready content are untouched.
  const showEngineReadWait = useReadReveal(
    query.data === undefined && !query.isError,
  );
  // The exact visual stage this region's read is in (B52.2-02): each stage
  // that changes the region's height participates in one continuous layout
  // handoff with the reading block below it.
  const readStage = query.isPending
    ? showEngineReadWait
      ? "reading-with-wait"
      : "reading"
    : query.isError
      ? "read-failed"
      : model === null
        ? "engine-unreadable"
        : model.target === null
          ? "no-published-settings"
          : "engine-ready";
  const regionRef = useReadStageHandoff(readStage);
  // `null` means "no edits": the form then reads the current published target.
  // Once edited, the input *and the identity it was written against* are kept,
  // so a background readback can never silently re-arm old input for a newer
  // publication.
  const [edit, setEditState] = useState<EditState | null>(null);
  // The *live* edit, mirrored outside React state so an outstanding Save's
  // response can compare against whatever the operator typed while it was in
  // flight.  The `edit` captured by the submit closure is the snapshot that was
  // actually submitted; anything newer lives only in this ref, and a response
  // must never clear or silently rebase it.
  const editRef = useRef<EditState | null>(null);
  // `applyEdit` is the *interactive/async* setter: it mirrors the new value into
  // the ref immediately, so a response that lands right after the change already
  // sees it.  Render-time adjustment of the derived (restore) state uses
  // `setEditState` alone; the effect below keeps the ref aligned for that path.
  const applyEdit = (next: EditState | null) => {
    editRef.current = next;
    setEditState(next);
  };
  useEffect(() => {
    editRef.current = edit;
  }, [edit]);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<{
    readonly stage: string;
    readonly durableState: string;
    readonly nextAction: string;
    /** A readable three-field input rejection, when that is what happened. */
    readonly fieldError: string | null;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // A freshly-minted unknown submission in this tab, or the one restored after a
  // reload.  Either way it blocks further saves until it is reconciled.
  const [unresolved, setUnresolved] =
    useState<RetainedEngineSettingsSubmission | null>(null);
  const [lastPublished, setLastPublished] = useState<{
    readonly revisionId: string;
    readonly revisionVersion: number | null;
    readonly values: FormState;
  } | null>(null);
  // An explicit choice the operator made for a *same-field* conflict, together
  // with the published value it was made against. It only decides what this form
  // will submit; it never publishes on its own.
  const [resolutions, setResolutions] = useState<
    Record<string, ResolutionChoice | undefined>
  >({});
  // The read basis at which a reconciliation could not read the current published
  // target. A stale merge is never made saveable from a failed read: Save stays
  // unavailable until a *newer* successful read proves what is published now.
  // Keeping the instant rather than a boolean makes that clearing a derivation of
  // the read state instead of an effect that cascades extra renders.
  const [readFailureAt, setReadFailureAt] = useState<number | null>(null);

  // Restore a retained unknown submission exactly once per authenticated
  // principal.  React's documented "adjust state when an input changes" pattern
  // is used deliberately: the retained value is *derived state* of the principal
  // identity, so it is recomputed during render rather than synchronised in an
  // effect that would cascade an extra render.
  const restoredKey = `${authGeneration}:${principalId ?? ""}`;
  const [restored, setRestored] = useState<{
    readonly key: string;
    readonly value: RetainedEngineSettingsSubmission | null;
  } | null>(null);
  let pendingFromStorage = restored?.value ?? null;
  if (principalId !== null && restored?.key !== restoredKey) {
    const retained = readPendingSubmission(principalId);
    pendingFromStorage = retained.available ? retained.value : null;
    setRestored({ key: restoredKey, value: pendingFromStorage });
    setUnresolved(pendingFromStorage);
    setResolutions({});
    // Only a context that carries the published values it was edited against
    // may become form input. A Slice Base record without them is still a real
    // submission: it is reconciled first, and only after that read is the form
    // rebuilt from the current published values.
    setEditState(
      pendingFromStorage !== null && pendingFromStorage.baselineValues !== null
        ? {
            baseline: {
              revisionId: pendingFromStorage.baselineRevisionId,
              revisionVersion: pendingFromStorage.baselineRevisionVersion,
              digest: pendingFromStorage.baselineDigest,
            },
            baselineValues: pendingFromStorage.baselineValues,
            input: pendingFromStorage.input,
          }
        : null,
    );
  }

  const pendingSubmission = unresolved;
  const reloadedSubmission = pendingFromStorage;
  // A newer readable model proves the current target again, so an earlier failed
  // read only blocks Save while no later successful read has arrived.
  const currentReadFailed =
    readFailureAt !== null &&
    (model === null || query.dataUpdatedAt <= readFailureAt);
  const published = model?.target ?? null;
  const baseline = published === null ? null : baselineOf(published);
  const publishedValues = published === null ? {} : publishValues(published);
  const form = edit?.input ?? publishedValues;
  // A Save is offered only while the input is still written against the current
  // publication; a changed target requires an explicit per-field review.
  const staleBaseline =
    edit !== null &&
    baseline !== null &&
    !sameBaseline(edit.baseline, baseline);
  // A stale edit is not refused outright and never re-armed as a whole: only the
  // fields this operator changed are merged into the *current* target, and a
  // real same-field conflict needs an explicit choice first.
  const recovery = useMemo(
    () =>
      edit !== null && staleBaseline && published !== null
        ? planRecovery({
            typed: edit.input,
            baseline: edit.baselineValues,
            current: publishValues(published),
            resolutions: reviewedResolutions(resolutions, published),
          })
        : null,
    [edit, staleBaseline, published, resolutions],
  );
  // What the next Save would actually publish: the merged input when the target
  // moved under an edit, otherwise exactly what the operator typed.
  const submitInput = recovery !== null ? recovery.input : form;
  // The identity that Save is checked against: the current publication whenever a
  // merge already happened, so the backend still fences a concurrent writer.
  const submitBaseline: Baseline | null =
    recovery !== null ? baseline : (edit?.baseline ?? baseline);
  const dirty = edit !== null && !sameValues(submitInput, publishedValues);
  const canSave =
    model !== null &&
    model.canManage &&
    dirty &&
    submitBaseline !== null &&
    !submitting &&
    pendingSubmission === null &&
    !currentReadFailed &&
    (recovery === null || !recovery.blocked);

  const visibleMessage = useMemo(() => {
    if (message !== null) return message;
    if (recovery !== null && recovery.blocked) {
      return "已发布的设置在此期间被其他保存改变,且其中至少一个字段与你的输入冲突。请逐字段确认采用当前值或保留你的修改;在确认前不会保存。";
    }
    if (recovery !== null && recovery.notes.length > 0) {
      return "已发布的设置在此期间被其他保存改变。你改过的字段已合并到最新发布值上,其他字段保留对方的修改;请核对后保存。";
    }
    if (staleBaseline) {
      return "已发布的设置在此期间被其他保存改变。你输入的值仍保留在表单中;保存将只发布你改过的字段。";
    }
    if (pendingSubmission !== null) {
      if (pendingSubmission.baselineValues === null) {
        return "上一次保存的结果未知,且该浏览器记录没有保存当时的编辑基线。系统不会自动重试,表单也不会按猜测恢复旧输入;请先用下方的核实操作确认结果,之后表单显示当前发布值。";
      }
      return "上一次保存的结果未知:请求未收到服务器确认,本次保存可能已生效也可能未生效。系统不会自动重试;请先用下方的核实操作确认结果。";
    }
    return null;
  }, [message, recovery, staleBaseline, pendingSubmission]);

  const submit = async () => {
    if (
      model === null ||
      model.target === null ||
      edit === null ||
      submitBaseline === null
    ) {
      return;
    }
    const checkedAgainst = submitBaseline;
    // Two different snapshots matter after this request:
    //
    // - `startedInput` — the operator's actual form input when the request
    //   started.  A later keystroke is a genuine change *against this* value.
    // - the effective candidate sent to the API (`submitInput`), which is the
    //   merged input when the target moved under the edit.  It is what the
    //   response describes and what a retained submission is reconciled from,
    //   but it is never an input snapshot the operator typed.
    //
    // Comparing the live input against the merged candidate would relabel another
    // writer's preserved field as a fresh keystroke and restore its old value
    // after a successful Save, so the comparison below uses `startedInput`.
    const startedInput = form;
    const submissionId = newSubmissionId();
    if (submissionId === null || principalId === null) {
      setMessage(
        "当前浏览器或账号身份不足以安全标识本次提交,因此不会发送保存。请刷新后重试。",
      );
      return;
    }
    const submittedValues = automationSettingsBody(submitInput, {
      ...model.target,
      ...checkedAgainst,
    }).settings as Record<string, number | null>;
    const retained: PendingEngineSettingsSubmission = {
      submissionId,
      input: submitInput,
      submittedValues,
      baselineRevisionId: checkedAgainst.revisionId,
      baselineRevisionVersion: checkedAgainst.revisionVersion,
      baselineDigest: checkedAgainst.digest,
      // A Save always retains the exact values it was written against. The
      // merged candidate is bound to the currently published values, so a later
      // recovery compares field by field instead of guessing.
      baselineValues: recovery !== null ? publishedValues : edit.baselineValues,
      submittedAt: new Date().toISOString(),
    };
    // The retained context is written *before* the mutation, so a lost response
    // (or a reload mid-flight) can never leave an unreconcilable submission.
    writePendingSubmission(principalId, retained);
    setSubmitting(true);
    setMessage(null);
    setFailure(null);
    try {
      const result = await saveAutomationSettings(
        token,
        automationSettingsBody(
          submitInput,
          {
            ...model.target,
            ...checkedAgainst,
          },
          submissionId,
        ),
      );
      if (result.ok) {
        writePendingSubmission(principalId, null);
        setUnresolved(null);
        setRestored({ key: restoredKey, value: null });
        // The response belongs to the input that was submitted.  The form is
        // read-only while a Save is outstanding, so normally there is no newer
        // input at all and the just-published target simply becomes the form.
        // If a keystroke genuinely raced the request, only *that* difference is
        // preserved and explicitly re-based onto the just-published values.
        const current = editRef.current;
        // Compare by value against the input the operator actually had when the
        // request started, never against the merged candidate: those differ by
        // construction, so using the candidate would fabricate a retained edit
        // for every field another writer had changed.
        const newer =
          current !== null && !sameValues(current.input, startedInput)
            ? current
            : null;
        const publishedNow = result.readback.target;
        const rebased =
          newer !== null && publishedNow !== null
            ? rebaseOnto(newer.input, startedInput, publishedNow)
            : null;
        let nextEdit: EditState | null = null;
        if (rebased !== null && publishedNow !== null) {
          nextEdit = {
            baseline: baselineOf(publishedNow),
            baselineValues: publishValues(publishedNow),
            input: rebased,
          };
        }
        applyEdit(nextEdit);
        setResolutions({});
        setLastPublished({
          revisionId: result.revisionId ?? checkedAgainst.revisionId,
          revisionVersion: result.readback.target?.revisionVersion ?? null,
          values: submitInput,
        });
        setMessage(
          rebased !== null
            ? "已发布新的目标值;保存期间输入的其他值已保留在表单中,尚未保存。请核对后再次保存。"
            : result.unchanged
              ? "提交值与已发布目标相同,未产生新的发布。"
              : "已发布新的目标值。常驻进程会在各自的安全边界采用;下方逐实例显示真实采用情况。",
        );
        // Make the form show the returned publication before the cache settles;
        // the awaited refetch below then keeps every other reader consistent.
        // A returned publication is what the form shows until the refetch lands;
        // it is never used to claim that any consumer adopted it.
        const savedReadback = result.readback;
        queryClient.setQueryData(
          QUERY_KEY,
          (previous: AutomationSettingsRead | undefined) =>
            previous === undefined
              ? previous
              : ({ ok: true, model: savedReadback } as const),
        );
        const refreshed = await query.refetch();
        // A readback that *failed* (or returned no readable model) must not
        // silently fall back to the pre-request publication: an edit that is
        // still bound to an older identity would then present itself as current.
        if (refreshed.isError || refreshed.data?.ok !== true) {
          setMessage(
            "设置已发布,但随后读取当前发布值失败。请刷新页面确认已发布目标;本次不会自动重试保存。",
          );
        }
        return;
      }
      if (result.unknownOutcome) {
        // Retain the exact submission; only its own durable evidence may clear it.
        setUnresolved(retained);
        setMessage(null);
        await query.refetch();
        return;
      }
      // A *known* rejection did not publish, so its retained context is cleared.
      writePendingSubmission(principalId, null);
      setUnresolved(null);
      setRestored({ key: restoredKey, value: null });
      setFailure({
        stage: FAILURE_STAGE_LABELS[result.details?.stage ?? ""] ?? "",
        durableState: result.details?.durableState ?? "",
        nextAction: result.details?.nextAction ?? "刷新后再决定下一步。",
        fieldError:
          result.details?.field === undefined
            ? null
            : `${result.details.field}:${result.code}`,
      });
      setMessage(`保存未生效(${result.code})。您输入的值仍保留在表单中。`);
      await query.refetch();
    } finally {
      setSubmitting(false);
    }
  };

  const reconcile = async () => {
    const pendingContext = pendingSubmission;
    if (pendingContext === null || principalId === null) return;
    setSubmitting(true);
    try {
      const result = await reconcileAutomationSettings(
        token,
        automationSettingsReconcileBody(
          pendingContext.submittedValues,
          pendingContext.submissionId,
        ),
      );
      if (!result.ok) {
        setMessage(
          "核对读取失败:本次提交的结果仍然未知,请不要再次保存。稍后刷新页面再核对。",
        );
        return;
      }
      if (result.state === "unresolved") {
        setMessage(
          `核对结果仍不确定:无法证明本次提交已经发布或已经失败。${result.nextAction ?? ""}`,
        );
        return;
      }
      writePendingSubmission(principalId, null);
      setUnresolved(null);
      setRestored({ key: restoredKey, value: null });
      if (result.committed) {
        applyEdit(null);
        setMessage(
          result.state === "superseded"
            ? `核对完成:本次提交已发布为 ${result.evidenceRevisionId ?? "一个修订"},但之后又被新的发布取代。请查看当前发布目标。`
            : `核对完成:本次提交已发布为 ${result.evidenceRevisionId ?? "当前 Active"},无需再次保存。`,
        );
        await query.refetch();
        return;
      }
      // A terminal non-publication.  The block is cleared and the operator's
      // typed input becomes correctable again — but *per field*, never as one
      // wholesale re-arm: only the fields this operator actually changed are
      // merged into the current target, so another writer's change to a field
      // the operator never edited is preserved.  A same-field overlap stays an
      // open conflict that needs an explicit choice before Save is offered.
      // Nothing is re-submitted here: the next Save is a deliberate new action.
      //
      // The merge is bound to the current *target*, so it must be read from the
      // reconcile outcome (this request's own readback) or from an awaited
      // successful refetch.  The pre-request `published` closure is exactly the
      // value the reconcile may have overtaken, and a failed current read can
      // never justify making a stale merge saveable.
      const refreshed = await query.refetch();
      // `result.readback` is the reconcile answer's own `target` document (the
      // current published identity), while the refetch provides the full model.
      // The pre-request `published` closure is exactly the value the reconcile may
      // have overtaken, so it is never used here: a merge must be bound to the
      // target that is current now.
      const currentTarget =
        result.readback ??
        (refreshed.data?.ok === true ? refreshed.data.model.target : null);
      if (currentTarget === null) {
        // A failed current read can never justify making a stale merge saveable:
        // Save stays unavailable until a successful read shows the current target.
        setReadFailureAt(query.dataUpdatedAt);
        setFailure(
          result.rejectionCode !== null
            ? {
                stage: "输入校验",
                durableState: "本次提交在发布前被拒绝,Active 未改变",
                nextAction:
                  result.nextAction ?? "修正被拒绝的值后刷新并重新保存。",
                fieldError:
                  result.rejectionField === null
                    ? result.rejectionCode
                    : `${result.rejectionField}:${result.rejectionCode}`,
              }
            : null,
        );
        setMessage(
          "核对完成:本次提交没有发布,但当前发布值读取失败。你输入的值仍保留在表单中;请刷新页面读取当前发布值后再决定是否保存。",
        );
        return;
      }
      // A readable current target proves the publication again.
      setReadFailureAt(null);
      setResolutions({});
      // A Slice Base record carries the exact submission but not the values it
      // was edited against. Guessing one from the current target could silently
      // restore input over another writer's change, so the form is rebuilt from
      // the current published values instead; the operator decides every
      // correction explicitly with a new Save.
      if (pendingContext.baselineValues === null) {
        applyEdit(null);
        setFailure(
          result.rejectionCode !== null
            ? {
                stage: "输入校验",
                durableState: "本次提交在发布前被拒绝,Active 未改变",
                nextAction:
                  result.nextAction ??
                  "表单已显示当前发布值;如需修改,请明确输入后另行保存。",
                fieldError:
                  result.rejectionField === null
                    ? result.rejectionCode
                    : `${result.rejectionField}:${result.rejectionCode}`,
              }
            : null,
        );
        setMessage(
          "核对完成:本次提交没有发布。该记录没有保存当时的编辑基线,因此表单已改为显示当前发布值;如需修改,请明确输入后另行保存。",
        );
        return;
      }
      const merged = planRecovery({
        typed: pendingContext.input,
        baseline: pendingContext.baselineValues,
        current: publishValues(currentTarget),
      });
      // The original editing context — the identity *and the values* this input
      // was written against — is preserved, not rebased onto the current target.
      // Rebasing it would consume the B/I comparison before its conflicts are
      // resolved: the next render would then see an up-to-date baseline, drop the
      // conflict set and offer Save without an explicit choice.  Recovery keeps
      // comparing the original baseline against the live published target, so a
      // real overlap stays visible; the Save itself is fenced against that exact
      // current identity.
      applyEdit({
        baseline: {
          revisionId: pendingContext.baselineRevisionId,
          revisionVersion: pendingContext.baselineRevisionVersion,
          digest: pendingContext.baselineDigest,
        },
        baselineValues: pendingContext.baselineValues,
        input: pendingContext.input,
      });
      setFailure(
        result.rejectionCode !== null
          ? {
              stage: "输入校验",
              durableState: "本次提交在发布前被拒绝,Active 未改变",
              nextAction: merged.blocked
                ? "请先逐字段确认冲突,再修正被拒绝的值后保存。"
                : (result.nextAction ?? "修正被拒绝的值后保存。"),
              fieldError:
                result.rejectionField === null
                  ? result.rejectionCode
                  : `${result.rejectionField}:${result.rejectionCode}`,
            }
          : null,
      );
      setMessage(
        `核对完成:本次提交没有发布,当前发布值未被本次请求改变。${result.nextAction ?? "请核对当前值后再次保存。"}`,
      );
      return;
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mf-engine-read-region" ref={regionRef}>
      <AuthorizedReadBoundary
        query={query}
        unavailableTitle="系统运行设置不可用"
      >
        {() => {
          if (query.isPending) {
            return showEngineReadWait ? (
              <StatusBanner variant="info" title="正在读取引擎设置">
                <p>
                  读取已发布目标与各常驻进程的采用情况;这不会创建 Draft
                  或启动工作。
                </p>
              </StatusBanner>
            ) : null;
          }
          if (model === null) {
            return (
              <StatusBanner variant="error" title="引擎设置暂不可用">
                <p>
                  后端没有返回可理解的设置文档。请刷新;此页面不会猜测任何发布值。
                </p>
              </StatusBanner>
            );
          }
          if (model.target === null) {
            return (
              <section
                className="mf-panel mf-content-settle"
                aria-label="系统运行设置"
              >
                <StatusBanner variant="info" title="尚无已发布的设置">
                  <p>
                    {model.unavailable?.nextAction ??
                      "需要先完成首次设置并激活配置,才能发布引擎设置。"}
                  </p>
                </StatusBanner>
              </section>
            );
          }
          const target = model.target;
          return (
            // The ready model takes over from the read's waiting region with the
            // shared first-render settle, so the handoff eases in once instead of
            // popping in; an ancestor class change (entry window closing, a card
            // layer opening or closing) never replays or dims it again.
            <div className="mf-automation-settings mf-content-settle">
              <section
                className="mf-automation-settings-grid"
                aria-label="系统运行设置"
              >
                <section className="mf-panel">
                  {!model.canManage && (
                    <StatusBanner variant="info" title="只读">
                      <p>
                        当前账号没有管理配置的权限,只能查看发布值与采用情况。
                      </p>
                    </StatusBanner>
                  )}
                  {(pendingSubmission !== null ||
                    reloadedSubmission !== null) && (
                    <StatusBanner variant="error" title="上一次保存结果未知">
                      <p>
                        请求未收到服务器确认,本次保存可能已生效也可能未生效。系统不会自动重试;
                        请先核实该次提交的持久化结果,再决定下一步。
                      </p>
                      <div className="mf-actions">
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={submitting || principalId === null}
                          onClick={() => void reconcile()}
                        >
                          核实上次提交
                        </Button>
                      </div>
                    </StatusBanner>
                  )}
                  <form
                    className="mf-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submit();
                    }}
                  >
                    {model.fields.map((field) => (
                      <div className="mf-form-field" key={field.fieldPath}>
                        <label
                          htmlFor={`automation-setting-${field.fieldPath}`}
                        >
                          {field.label}
                          {field.unit ? `(${field.unit})` : ""}
                        </label>
                        <div className="mf-form-control">
                          <input
                            id={`automation-setting-${field.fieldPath}`}
                            name={field.fieldPath}
                            inputMode="decimal"
                            value={
                              submitInput[field.fieldPath] ??
                              publishedValues[field.fieldPath] ??
                              ""
                            }
                            disabled={
                              !model.canManage ||
                              pendingSubmission !== null ||
                              submitting
                            }
                            aria-invalid={
                              recovery?.conflicts.includes(field.fieldPath)
                                ? true
                                : undefined
                            }
                            onChange={(event) => {
                              const base = edit ?? {
                                baseline: baselineOf(target),
                                baselineValues: publishValues(target),
                                input: publishedValues,
                              };
                              const input = {
                                ...(recovery !== null
                                  ? submitInput
                                  : base.input),
                                [field.fieldPath]: event.target.value,
                              };
                              applyEdit({ ...base, input });
                              // Only this field's previous conflict decision is
                              // dropped (its typed value just changed); other
                              // fields keep the choice the operator already made.
                              setResolutions((previous) => {
                                const next = { ...previous };
                                delete next[field.fieldPath];
                                return next;
                              });
                              setMessage(null);
                            }}
                          />
                          <span className="mf-form-unit">{field.unit}</span>
                        </div>
                        {recovery?.conflicts.includes(field.fieldPath) ? (
                          <div className="mf-field-conflict" role="group">
                            <p className="mf-field-help">
                              当前发布值为
                              {publishedValues[field.fieldPath] ?? "—"}
                              {field.unit ? ` ${field.unit}` : ""},你输入的值是
                              {submitInput[field.fieldPath] ?? "—"}
                              {field.unit ? ` ${field.unit}` : ""}。请选择:
                            </p>
                            <div className="mf-actions">
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() =>
                                  setResolutions((previous) => ({
                                    ...previous,
                                    [field.fieldPath]: {
                                      choice: "current",
                                      // Bind the decision to the value it reviewed:
                                      // a later change to this field is a new
                                      // conflict, not an inherited choice.
                                      current:
                                        publishedValues[field.fieldPath] ?? "",
                                    },
                                  }))
                                }
                              >
                                采用当前值
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() =>
                                  setResolutions((previous) => ({
                                    ...previous,
                                    [field.fieldPath]: {
                                      choice: "mine",
                                      current:
                                        publishedValues[field.fieldPath] ?? "",
                                    },
                                  }))
                                }
                              >
                                保留我的修改
                              </Button>
                            </div>
                          </div>
                        ) : null}
                        <p className="mf-field-help">
                          {FIELD_SUMMARIES[field.fieldPath]}
                          {field.minimum !== null && field.maximum !== null
                            ? ` 允许范围 ${field.minimum}–${field.maximum}。`
                            : " 必须是有限正数。"}
                        </p>
                      </div>
                    ))}
                    <div className="mf-actions">
                      <Button type="submit" disabled={!canSave}>
                        {submitting ? "保存中…" : "保存设置"}
                      </Button>
                      {edit !== null &&
                        !submitting &&
                        pendingSubmission === null && (
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                              applyEdit(null);
                              setResolutions({});
                              setMessage(null);
                              setFailure(null);
                            }}
                          >
                            {staleBaseline
                              ? "放弃修改并采用最新发布值"
                              : "放弃修改"}
                          </Button>
                        )}
                    </div>
                  </form>
                  {visibleMessage !== null && (
                    <p className="mf-dashboard-meta" role="status">
                      {visibleMessage}
                    </p>
                  )}
                  {recovery !== null && recovery.notes.length > 0 && (
                    <ul className="mf-dashboard-meta" role="list">
                      {recovery.notes.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  )}
                  {failure !== null && (
                    <StatusBanner variant="error" title="保存未生效">
                      {failure.fieldError !== null ? (
                        <p>
                          字段错误:{failure.fieldError}。Active
                          未改变,本次请求没有发布。
                        </p>
                      ) : (
                        <p>
                          失败阶段:{failure.stage || "未知"};持久化状态:
                          {failure.durableState || "上一份 Active 保持不变"}。
                        </p>
                      )}
                      <p>下一步:{failure.nextAction}</p>
                    </StatusBanner>
                  )}
                  {/* Diagnostic identities stay folded: they are for diagnosis,
                    not the primary content of an operator decision. */}
                  <details className="mf-automation-settings-diagnostics">
                    <summary>诊断标识</summary>
                    <dl>
                      <dt>精确读取时间</dt>
                      <dd>{model.asOf ?? "—"}</dd>
                      <dt>已发布目标</dt>
                      <dd>版本 {target.revisionVersion ?? "—"}</dd>
                      <dt>配置复检上限</dt>
                      <dd>{model.configRecheckSeconds} 秒</dd>
                      <dt>Active 修订</dt>
                      <dd>
                        <code>{target.revisionId}</code>
                      </dd>
                      <dt>Active 摘要</dt>
                      <dd>
                        <code>{target.digest}</code>
                      </dd>
                      {lastPublished !== null && (
                        <>
                          <dt>最近一次成功发布的修订</dt>
                          <dd>
                            <code>{lastPublished.revisionId}</code>
                          </dd>
                        </>
                      )}
                    </dl>
                  </details>
                </section>
                <RuntimeAdoptionCard model={model} />
              </section>
            </div>
          );
        }}
      </AuthorizedReadBoundary>
    </div>
  );
}

export type { AutomationEngineField };

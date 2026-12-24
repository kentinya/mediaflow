import {
  ADOPTION_STATUS_LABELS,
  type AutomationEngineFieldView,
  type AutomationSettingsModel,
  type ConsumerAdoptionView,
} from "../../../entities/operations/automation-settings";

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
      {instances.length > 0 && (
        <details className="mf-runtime-service-details">
          <summary>实例详情（{consumer.instanceCount}）</summary>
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
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </section>
  );
}

/** The one combined published/actual/status card below the engine form. */
export function RuntimeAdoptionCard({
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
      <div className="mf-runtime-services">
        {RUNTIME_ORDER.filter((service) => byService.has(service)).map(
          (service) => (
            <RuntimeService
              key={service}
              consumer={byService.get(service) as ConsumerAdoptionView}
              fields={model.fields}
            />
          ),
        )}
      </div>
    </section>
  );
}

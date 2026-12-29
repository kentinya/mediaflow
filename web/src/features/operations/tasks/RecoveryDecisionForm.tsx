import { Fragment, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { WorkspaceToast } from "../../../shared/ui/workspace-toast";
import { isExactCatalogProvider } from "../../../entities/shared/metadata-catalogs";
import type {
  MetadataSearchModel,
  TaskItemDecision,
  TaskItemDecisionKind,
} from "../../../entities/operations/task-item-recovery";

const DECISION_LABELS: Readonly<Record<TaskItemDecisionKind, string>> = {
  recognition: "识别",
  metadata: "元数据",
  metadata_correction: "元数据修正",
  classification: "分类",
  conflict: "目标冲突",
};

function candidateSummary(value: {
  readonly name: string;
  readonly description: string | null;
  readonly year: number | null;
  readonly providerId: string | null;
  readonly mediaType: string | null;
}): string {
  return [
    value.name,
    value.description,
    value.year === null ? null : String(value.year),
    value.mediaType,
    value.providerId,
  ]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");
}

/** Operator-facing media kind for the dialog decision cards. */
function mediaTypeLabel(value: string | null): string {
  if (value === "movie") return "电影";
  if (value === "tv") return "剧集";
  return value === null || value === "" ? "类型未知" : value;
}

/** Shared problem hierarchy from the approved offline design. */
const DECISION_HEADINGS: Readonly<
  Record<
    TaskItemDecisionKind,
    { readonly badge: string; readonly title: string; readonly hint: string }
  >
> = {
  recognition: {
    badge: "识别恢复",
    title: "选择识别类型",
    hint: "现有规则没有匹配到唯一类型。所选类型决定后续使用的策略。",
  },
  metadata: {
    badge: "元数据恢复",
    title: "确认作品",
    hint: "标题命中多个候选，请根据年份和作品类型选择。",
  },
  metadata_correction: {
    badge: "元数据恢复",
    title: "修正作品搜索",
    hint: "没有找到匹配的作品。修改搜索信息并搜索，再选择正确的候选；保存前不会执行整理。",
  },
  classification: {
    badge: "分类恢复",
    title: "选择分类目标",
    hint: "当前分类规则未给出唯一目的地。以下位置来自本任务允许的分类策略。",
  },
  conflict: {
    badge: "冲突处理",
    title: "处理目标冲突",
    hint: "目标路径已有文件。选择处理方式，然后核对重新分析生成的计划。",
  },
};

function conflictStrategyTitle(strategy: string): string {
  return strategy === "skip"
    ? "跳过此条目"
    : strategy === "rename"
      ? "重命名目标（保留现有文件）"
      : "替换现有目标（高风险，需要再次确认）";
}

function conflictStrategyHint(strategy: string): string {
  return strategy === "skip"
    ? "保留来源与现有目标，本次不整理这个文件"
    : strategy === "rename"
      ? "现有目标不动，本次整理到另一个文件名"
      : "只有固定策略明确允许时才可选择；本次仍需再次确认";
}

/** The approved Task Center wording for the same server-allowed strategies. */
export function recoveryConflictStrategyTitle(strategy: string): string {
  return strategy === "skip"
    ? "跳过此文件"
    : strategy === "rename"
      ? "保留原目标，另存新文件"
      : "按许可替换现有目标";
}

function recoveryConflictStrategyHint(strategy: string): string {
  return strategy === "skip"
    ? "保留来源和已有目标"
    : strategy === "rename"
      ? "按策略生成可用的新文件名"
      : "整批复核中还需要授权这项覆盖";
}

export function classificationChoiceLabel(
  choice: TaskItemDecision["choices"][number],
  files: boolean,
): string {
  return `${(files ? choice.name : choice.mediaLibraryId) || "媒体库"} / ${choice.relativePath || "根目录"}`;
}

export function RecoveryDecisionForm(props: {
  readonly decision: TaskItemDecision;
  readonly selectedChoice: string;
  readonly onSelectChoice: (value: string) => void;
  readonly searchText: string;
  readonly onSearchText: (value: string) => void;
  readonly correctedYear: string;
  readonly onCorrectedYear: (value: string) => void;
  readonly mediaType: string;
  readonly onMediaType: (value: string) => void;
  readonly selectedProviderId: string;
  readonly onSelectProvider: (providerId: string, mediaType: string) => void;
  readonly keepSearchConditions?: boolean;
  readonly onKeepSearchConditions?: () => void;
  readonly metadataResult: MetadataSearchModel | null;
  readonly searchToast: ComponentProps<typeof WorkspaceToast>["toast"];
  readonly conflictStrategy: string;
  readonly onConflictStrategy: (value: string) => void;
  readonly confirmOverwrite: boolean;
  readonly onConfirmOverwrite: (value: boolean) => void;
  readonly disabled: boolean;
  readonly onSearch: () => void;
  readonly onSave: () => void;
  readonly onIgnore: () => void;
  readonly canIgnore: boolean;
  readonly permitted: ReadonlySet<string>;
  readonly busy: boolean;
  /**
   * `dialog` uses the current-file wording; `recovery` reuses that approved
   * row-and-field layout inside the Task Center's exact file evidence.
   */
  readonly presentation?: "full" | "dialog" | "files" | "recovery";
  /** The Files footer slot; when present the one save group moves there. */
  readonly actionsTarget?: HTMLElement | null;
}) {
  const { decision } = props;
  const catalogLookup =
    decision.kind === "metadata_correction" &&
    isExactCatalogProvider(decision.providerId);
  const missingWorkInformation =
    decision.kind === "metadata_correction" &&
    decision.outcome === "missing_work_information";
  const files = props.presentation === "files";
  const dialog = props.presentation === "dialog" || files;
  const recovery = props.presentation === "recovery";
  const metadataResult = props.metadataResult;
  const approvedRows = files || recovery;
  const compact = dialog || recovery;
  const canSave =
    decision.kind === "metadata_correction"
      ? props.searchText.trim() !== "" &&
        (!recovery ||
          props.keepSearchConditions ||
          props.selectedProviderId !== "")
      : decision.kind === "conflict"
        ? props.conflictStrategy !== "" &&
          (props.conflictStrategy !== "overwrite" || props.confirmOverwrite)
        : props.selectedChoice !== "";
  const actionId = `resolve_${decision.kind}`;
  const saveButton = (
    <button
      type="button"
      className="mf-button"
      disabled={props.disabled || !canSave || !props.permitted.has(actionId)}
      onClick={props.onSave}
    >
      {props.busy && !compact ? "正在保存并重新分析…" : "保存并重新分析"}
    </button>
  );
  const ignoreButton =
    props.canIgnore &&
    (!approvedRows ||
      (decision.kind !== "classification" && decision.kind !== "conflict")) ? (
      <button
        type="button"
        className={
          dialog
            ? "mf-link-button mf-organize-decision-ignore"
            : recovery
              ? "mf-link-button mf-recovery-ignore"
              : "mf-button mf-button-secondary"
        }
        disabled={props.disabled}
        onClick={props.onIgnore}
      >
        {compact ? "忽略此文件" : "忽略此条目"}
      </button>
    ) : null;
  const actionGroup =
    dialog || recovery ? (
      <div className="mf-actions">
        {ignoreButton}
        {saveButton}
      </div>
    ) : (
      <div className="mf-actions">
        {saveButton}
        {ignoreButton}
      </div>
    );
  const optionName = compact
    ? `organize-${decision.kind}-choice`
    : "recovery-choice";

  /** One readable radio card in the manual-organize dialog. */
  const dialogChoice = (
    key: string,
    checked: boolean,
    onSelect: () => void,
    rank: string | null,
    title: string,
    meta: string | null,
  ) => (
    <label key={key} className="mf-organize-decision-option">
      <input
        type="radio"
        name={optionName}
        checked={checked}
        disabled={props.disabled}
        onChange={onSelect}
      />
      <span className="mf-organize-decision-option-copy">
        {rank !== null ? (
          <span className="mf-organize-decision-option-rank">{rank}</span>
        ) : null}
        <span className="mf-organize-decision-option-title">{title}</span>
        {meta !== null && meta !== "" ? (
          <span className="mf-organize-decision-option-meta">{meta}</span>
        ) : null}
      </span>
    </label>
  );

  const technicalChoices =
    decision.kind === "recognition"
      ? decision.choices.map((choice, index) => (
          <Fragment key={choice.id}>
            <dt>选项 {index + 1}</dt>
            <dd>
              {choice.name} · 标识 {choice.id}
            </dd>
          </Fragment>
        ))
      : decision.kind === "metadata"
        ? decision.choices.map((choice) => (
            <Fragment key={choice.rank}>
              <dt>候选 {choice.rank}</dt>
              <dd>
                Provider 身份 {choice.providerId ?? "—"} ·{" "}
                {choice.mediaType ?? "类型未知"}
              </dd>
            </Fragment>
          ))
        : decision.kind === "classification"
          ? decision.choices.map((choice) => (
              <Fragment key={choice.rank}>
                <dt>选项 {choice.rank}</dt>
                <dd>
                  规则 {choice.id} · 目标库 {choice.mediaLibraryId ?? "—"} ·
                  优先级 {choice.priority ?? "—"}
                </dd>
              </Fragment>
            ))
          : null;

  return (
    <div
      className={
        recovery
          ? "mf-recovery-decision"
          : dialog
            ? `mf-organize-decision-files${files ? " mf-organize-decision-reference" : ""}`
            : "mf-count-section"
      }
      aria-label={`${DECISION_LABELS[decision.kind]}决策`}
    >
      {compact ? (
        <>
          <span className="mf-organize-decision-type">
            {DECISION_HEADINGS[decision.kind].badge}
          </span>
          <h4 className="mf-organize-decision-title">
            {DECISION_HEADINGS[decision.kind].title}
          </h4>
          <p className="mf-organize-decision-intro">
            {missingWorkInformation
              ? "缺少作品信息。请先输入作品标题并搜索，再选择正确的作品。"
              : catalogLookup
                ? "输入一个完整番号（例如 ABC-123）并搜索，再选择候选作品。"
                : decision.kind === "metadata_correction" &&
                    decision.mediaType === "tv" &&
                    decision.outcome === "metadata_mismatch"
                  ? "请核对所选剧集和文件的季集标记。选错作品时，可重新搜索并选择。"
                  : recovery && decision.kind === "metadata_correction"
                    ? "当前搜索条件没有找到匹配的作品。可以调整标题、年份或作品类型后再搜索。"
                    : DECISION_HEADINGS[decision.kind].hint}
          </p>
        </>
      ) : (
        <>
          <h6>待处理的{DECISION_LABELS[decision.kind]}决策</h6>
          {decision.status && (
            <p className="mf-dashboard-meta">审核状态：{decision.status}</p>
          )}
        </>
      )}
      {decision.kind === "metadata_correction" &&
      decision.reason &&
      !(compact && missingWorkInformation) ? (
        <p
          className={
            compact ? "mf-organize-decision-hint" : "mf-dashboard-meta"
          }
        >
          {recovery || catalogLookup
            ? decision.reason
            : `上次修正未通过验证：${decision.reason}`}
        </p>
      ) : null}

      {!compact &&
        decision.kind === "recognition" &&
        decision.choices.map((choice) => (
          <label key={choice.id} className="mf-list-choice">
            <input
              type="radio"
              name="recovery-choice"
              checked={props.selectedChoice === choice.id}
              disabled={props.disabled}
              onChange={() => props.onSelectChoice(choice.id)}
            />
            {choice.name}
            {choice.description ? ` — ${choice.description}` : ""}
          </label>
        ))}
      {compact && decision.kind === "recognition" && (
        <div
          className={`mf-organize-decision-options${dialog ? " mf-organize-decision-options-files" : ""}`}
          role="radiogroup"
          aria-label="识别类型"
        >
          {decision.choices.map((choice) =>
            dialogChoice(
              choice.id,
              props.selectedChoice === choice.id,
              () => props.onSelectChoice(choice.id),
              null,
              choice.name,
              choice.description,
            ),
          )}
        </div>
      )}

      {!compact &&
        decision.kind === "metadata" &&
        decision.choices.map((choice) => (
          <label key={choice.rank} className="mf-list-choice">
            <input
              type="radio"
              name="recovery-choice"
              checked={props.selectedChoice === String(choice.rank)}
              disabled={props.disabled}
              onChange={() => props.onSelectChoice(String(choice.rank))}
            />
            候选 {choice.rank}：{candidateSummary(choice)}
          </label>
        ))}
      {compact && decision.kind === "metadata" && (
        <div
          className={`mf-organize-decision-options${dialog ? " mf-organize-decision-options-files" : ""}`}
          role="radiogroup"
          aria-label="作品候选"
        >
          {decision.choices.map((choice) =>
            dialogChoice(
              String(choice.rank),
              props.selectedChoice === String(choice.rank),
              () => props.onSelectChoice(String(choice.rank)),
              approvedRows ? null : `候选 ${choice.rank}`,
              `${choice.name}${choice.year === null ? "" : approvedRows ? ` · ${choice.year}` : ` (${choice.year})`}`,
              [
                mediaTypeLabel(choice.mediaType),
                choice.description === null
                  ? null
                  : `原名 ${choice.description}`,
                choice.providerId === null
                  ? null
                  : approvedRows && choice.provider
                    ? `${choice.provider.toUpperCase()} #${choice.providerId}`
                    : `ID ${choice.providerId}`,
              ]
                .filter((part): part is string => part !== null)
                .join(" · "),
            ),
          )}
        </div>
      )}

      {!compact && decision.kind === "metadata_correction" && (
        <>
          <label>
            {catalogLookup ? "番号" : "搜索标题"}
            <input
              value={props.searchText}
              maxLength={500}
              disabled={props.disabled}
              onChange={(event) => props.onSearchText(event.target.value)}
            />
          </label>
          <label>
            媒体类型
            <select
              value={props.mediaType}
              disabled={props.disabled}
              onChange={(event) => props.onMediaType(event.target.value)}
            >
              <option value="movie">电影</option>
              <option value="tv">电视</option>
            </select>
          </label>
          <label>
            年份(可留空)
            <input
              type="number"
              min="1870"
              max="2100"
              value={props.correctedYear}
              disabled={props.disabled}
              onChange={(event) => props.onCorrectedYear(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="mf-button mf-button-secondary"
            disabled={
              props.disabled ||
              !decision.canSearch ||
              props.searchText.trim() === ""
            }
            onClick={props.onSearch}
          >
            {props.busy ? "正在搜索…" : "显式搜索 Metadata Provider"}
          </button>
          {metadataResult && metadataResult.candidates.length > 0 && (
            <fieldset>
              <legend>
                搜索结果 · {metadataResult.provider} ·{" "}
                {metadataResult.candidates.length} 项
              </legend>
              {metadataResult.candidates.map((candidate) => (
                <label key={candidate.providerId} className="mf-list-choice">
                  <input
                    type="radio"
                    name="metadata-search-candidate"
                    checked={props.selectedProviderId === candidate.providerId}
                    disabled={props.disabled}
                    onChange={() =>
                      props.onSelectProvider(
                        candidate.providerId,
                        candidate.mediaType,
                      )
                    }
                  />
                  {candidate.title}
                  {candidate.originalTitle
                    ? ` / ${candidate.originalTitle}`
                    : ""}
                  {candidate.year ? ` (${candidate.year})` : ""} ·{" "}
                  {candidate.mediaType} · ID {candidate.providerId}
                </label>
              ))}
              {metadataResult.truncated && (
                <p>结果数量受策略限制；如未找到目标，请调整标题再次搜索。</p>
              )}
            </fieldset>
          )}
        </>
      )}
      {compact && decision.kind === "metadata_correction" && (
        <>
          <div className="mf-organize-decision-fields">
            <label className="mf-organize-decision-field mf-organize-decision-field-title">
              <span className="mf-organize-decision-label">
                {catalogLookup ? "番号" : recovery ? "标题" : "搜索标题"}
              </span>
              <input
                value={props.searchText}
                maxLength={500}
                disabled={props.disabled}
                onChange={(event) => props.onSearchText(event.target.value)}
              />
            </label>
            <label className="mf-organize-decision-field mf-organize-decision-field-year">
              <span className="mf-organize-decision-label">
                {recovery ? "年份" : "年份（可留空）"}
              </span>
              <input
                type="number"
                min="1870"
                max="2100"
                value={props.correctedYear}
                placeholder={recovery ? "不限" : "例如 2024"}
                disabled={props.disabled}
                onChange={(event) => props.onCorrectedYear(event.target.value)}
              />
            </label>
            <label className="mf-organize-decision-field mf-organize-decision-field-media">
              <span className="mf-organize-decision-label">作品类型</span>
              <select
                value={props.mediaType}
                disabled={props.disabled}
                onChange={(event) => props.onMediaType(event.target.value)}
              >
                <option value="movie">电影</option>
                <option value="tv">剧集</option>
              </select>
            </label>
          </div>
          {!recovery && (
            <p className="mf-organize-decision-hint">
              {catalogLookup
                ? "搜索不会修改文件。"
                : "标题、年份和作品类型只用于外部元数据搜索，不会修改文件名或目录。"}
            </p>
          )}
          <div className="mf-actions">
            <button
              type="button"
              className="mf-button mf-button-secondary"
              disabled={
                props.disabled ||
                !decision.canSearch ||
                props.searchText.trim() === ""
              }
              onClick={props.onSearch}
            >
              搜索元数据
            </button>
          </div>
          {metadataResult &&
            (metadataResult.candidates.length > 0 ||
              (recovery && props.onKeepSearchConditions !== undefined)) && (
              <fieldset
                aria-label={recovery ? "可用处理选项" : undefined}
                className={`mf-organize-decision-options${dialog ? " mf-organize-decision-options-files" : ""}`}
              >
                {!recovery && (
                  <legend className="mf-organize-decision-legend">
                    搜索结果（{metadataResult.candidates.length} 项）
                  </legend>
                )}
                {metadataResult.candidates.map((candidate, index) =>
                  dialogChoice(
                    `${candidate.mediaType}:${candidate.providerId}`,
                    props.selectedProviderId === candidate.providerId &&
                      (!recovery || props.mediaType === candidate.mediaType),
                    () =>
                      props.onSelectProvider(
                        candidate.providerId,
                        candidate.mediaType,
                      ),
                    recovery ? null : `结果 ${index + 1}`,
                    `${candidate.title}${
                      candidate.year
                        ? recovery
                          ? ` · ${candidate.year}`
                          : ` (${candidate.year})`
                        : ""
                    }`,
                    [
                      mediaTypeLabel(candidate.mediaType),
                      candidate.originalTitle === null
                        ? null
                        : `原名 ${candidate.originalTitle}`,
                      recovery
                        ? `${metadataResult.provider.toUpperCase()} #${candidate.providerId}`
                        : `ID ${candidate.providerId}`,
                    ]
                      .filter((part): part is string => part !== null)
                      .join(" · "),
                  ),
                )}
                {recovery &&
                  props.onKeepSearchConditions &&
                  dialogChoice(
                    "keep-search-conditions",
                    props.keepSearchConditions === true,
                    props.onKeepSearchConditions,
                    null,
                    "保留当前搜索条件",
                    "交由后续分析重新匹配",
                  )}
                {metadataResult.truncated && (
                  <p className="mf-organize-decision-hint">
                    结果数量受策略限制；如未找到目标，请调整标题再次搜索。
                  </p>
                )}
              </fieldset>
            )}
        </>
      )}
      {decision.kind === "metadata_correction" &&
        props.searchToast !== null &&
        createPortal(
          <WorkspaceToast toast={props.searchToast} />,
          document.body,
        )}

      {!compact &&
        decision.kind === "classification" &&
        decision.choices.map((choice) => (
          <label key={choice.rank} className="mf-list-choice">
            <input
              type="radio"
              name="recovery-choice"
              checked={props.selectedChoice === String(choice.rank)}
              disabled={props.disabled}
              onChange={() => props.onSelectChoice(String(choice.rank))}
            />
            {choice.name} · 目标库 {choice.mediaLibraryId} · 路径{" "}
            {choice.relativePath ?? "根目录"} · 优先级 {choice.priority ?? "—"}
            {choice.description ? ` — ${choice.description}` : ""}
          </label>
        ))}
      {compact && decision.kind === "classification" && (
        <div
          className={`mf-organize-decision-options${dialog ? " mf-organize-decision-options-files" : ""}`}
          role="radiogroup"
          aria-label="目标位置"
        >
          {decision.choices.map((choice) =>
            dialogChoice(
              String(choice.rank),
              props.selectedChoice === String(choice.rank),
              () => props.onSelectChoice(String(choice.rank)),
              approvedRows ? null : `目标 ${choice.rank}`,
              approvedRows
                ? classificationChoiceLabel(choice, files)
                : choice.name,
              approvedRows
                ? [
                    files || choice.name === "" ? null : `规则 ${choice.name}`,
                    choice.description,
                  ]
                    .filter((part): part is string => part !== null)
                    .join(" · ")
                : `位置 ${choice.relativePath ?? "根目录"}`,
            ),
          )}
        </div>
      )}

      {!compact && decision.kind === "conflict" && (
        <>
          <p>
            冲突：{decision.conflictTypes.join("、") || "未提供"}。来源：
            {decision.sourcePath ?? "不可用"}；目标：
            {decision.targetPath ?? "不可用"}。
          </p>
          {decision.allowedStrategies.map((strategy) => (
            <label key={strategy} className="mf-list-choice">
              <input
                type="radio"
                name="conflict-strategy"
                checked={props.conflictStrategy === strategy}
                disabled={props.disabled}
                onChange={() => props.onConflictStrategy(strategy)}
              />
              {strategy === "skip"
                ? "跳过此条目"
                : strategy === "rename"
                  ? "重命名目标(保留现有文件)"
                  : "替换现有目标(高风险，需要再次确认)"}
            </label>
          ))}
          {props.conflictStrategy === "overwrite" && (
            <label>
              <input
                type="checkbox"
                checked={props.confirmOverwrite}
                disabled={props.disabled}
                onChange={(event) =>
                  props.onConfirmOverwrite(event.target.checked)
                }
              />
              我明确选择覆盖此冲突目标；本次仍只保存决定并重新分析
            </label>
          )}
        </>
      )}
      {compact && decision.kind === "conflict" && (
        <>
          <dl
            className={
              recovery
                ? "mf-recovery-conflict-target"
                : "mf-organize-decision-target"
            }
          >
            <div>
              <dt>已有目标</dt>
              <dd className="mf-exact-identity">
                {decision.targetPath ?? "不可用"}
              </dd>
            </div>
          </dl>
          <div
            className={`mf-organize-decision-options${dialog ? " mf-organize-decision-options-files" : ""}`}
            role="radiogroup"
            aria-label="冲突处理方式"
          >
            {(approvedRows
              ? ["rename", "skip", "overwrite"].filter((strategy) =>
                  decision.allowedStrategies.includes(strategy),
                )
              : decision.allowedStrategies
            ).map((strategy) =>
              dialogChoice(
                strategy,
                props.conflictStrategy === strategy,
                () => props.onConflictStrategy(strategy),
                null,
                approvedRows
                  ? recoveryConflictStrategyTitle(strategy)
                  : conflictStrategyTitle(strategy),
                approvedRows
                  ? recoveryConflictStrategyHint(strategy)
                  : conflictStrategyHint(strategy),
              ),
            )}
          </div>
          {props.conflictStrategy === "overwrite" && (
            <label className="mf-organize-decision-confirm">
              <input
                type="checkbox"
                checked={props.confirmOverwrite}
                disabled={props.disabled}
                onChange={(event) =>
                  props.onConfirmOverwrite(event.target.checked)
                }
              />
              <span>
                {approvedRows
                  ? "我选择按许可覆盖此目标，执行前再次核对实际影响"
                  : "我明确选择覆盖此冲突目标；本次仍只保存决定并重新分析。"}
              </span>
            </label>
          )}
        </>
      )}

      {dialog && !files ? (
        <details className="mf-organize-decision-diagnostics">
          <summary>展开技术诊断</summary>
          <dl>
            <dt>决定类型</dt>
            <dd>
              {decision.kind}
              {decision.reviewId === null ? "" : ` · 审核 ${decision.reviewId}`}
            </dd>
            {technicalChoices}
            {decision.kind === "metadata_correction" ? (
              <>
                <dt>已保存的搜索</dt>
                <dd>
                  {decision.query ?? "—"} · {decision.year ?? "年份未设置"} ·{" "}
                  {decision.mediaType ?? "类型未知"}
                </dd>
              </>
            ) : null}
            {decision.kind === "conflict" ? (
              <>
                <dt>冲突类型</dt>
                <dd>{decision.conflictTypes.join("、") || "未提供"}</dd>
                <dt>固定策略</dt>
                <dd>{decision.configuredStrategy ?? "—"}</dd>
              </>
            ) : null}
          </dl>
        </details>
      ) : null}

      {props.actionsTarget === null || props.actionsTarget === undefined
        ? actionGroup
        : createPortal(actionGroup, props.actionsTarget)}
      {!compact && (
        <p className="mf-dashboard-meta">
          保存只记录当前文件的选择并请求零变更分析，不会执行整理，也不会修改任何文件。
          分析使用此 Task 的固定配置并由常驻 Worker 处理。
        </p>
      )}
    </div>
  );
}

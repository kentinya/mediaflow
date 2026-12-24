import type { RunPlanEvidence } from "../../../entities/operations/run-detail";
import {
  storageStepLabel,
  RUN_EFFECT_CERTAINTY_LABELS,
} from "./run-execution-labels";

function safeValue(value: string | null): string {
  return value === null || value === "" ? "—" : value;
}

/**
 * The durable reviewed-plan explanation of one manually executed item.
 *
 * Every value here was persisted at Preview/admission/Worker time and is
 * re-read through the exact TaskItem linkage — nothing is recomputed from the
 * Provider, planner or Storage, and a truly absent section says so instead of
 * silently disappearing.
 */
export function RunItemReviewedPlan({
  plan: evidence,
}: {
  readonly plan: RunPlanEvidence;
}) {
  const plan = evidence.plan;
  const analysis = plan?.analysis ?? null;
  return (
    <>
      <dl className="mf-dashboard-facts">
        <div>
          <dt>识别类型</dt>
          <dd>{safeValue(plan?.recognitionType ?? null)}</dd>
        </div>
        <div>
          <dt>元数据身份</dt>
          <dd>
            {safeValue(plan?.provider ?? null)} /{" "}
            {safeValue(plan?.providerId ?? null)} ·{" "}
            {safeValue(plan?.title ?? null)} ·{" "}
            {safeValue(plan?.mediaIdentity?.mediaType ?? null)}
          </dd>
        </div>
        <div>
          <dt>策略</dt>
          <dd>
            Metadata {safeValue(plan?.policies?.metadataPolicyId ?? null)} ·
            Naming {safeValue(plan?.policies?.namingPolicyId ?? null)} ·
            Classification{" "}
            {safeValue(plan?.policies?.classificationPolicyId ?? null)} ·
            Organize {safeValue(plan?.policies?.organizePolicyId ?? null)}
          </dd>
        </div>
        <div>
          <dt>解析分析</dt>
          <dd>
            {analysis?.parse === null || analysis === null
              ? "—"
              : `title=${safeValue(analysis.parse.titleCandidate)} · year=${
                  analysis.parse.year ?? "—"
                } · S${analysis.parse.season ?? "—"}E${
                  analysis.parse.episode ?? "—"
                } · ${safeValue(analysis.parse.resolution)} · ${safeValue(
                  analysis.parse.source,
                )} · ${safeValue(analysis.parse.videoCodec)}`}
          </dd>
        </div>
        <div>
          <dt>识别分析</dt>
          <dd>
            {analysis?.recognition === null || analysis === null
              ? "—"
              : `${safeValue(analysis.recognition.status)} · 规则 ${safeValue(
                  analysis.recognition.ruleId,
                )} · 置信 ${safeValue(analysis.recognition.confidence)}${
                  analysis.recognition.reasons.length > 0
                    ? ` · ${analysis.recognition.reasons
                        .map((reason) => `${reason.code}: ${reason.message}`)
                        .join("; ")}`
                    : ""
                }`}
          </dd>
        </div>
        <div>
          <dt>元数据分析</dt>
          <dd>
            {analysis?.metadata === null || analysis === null
              ? "—"
              : `${safeValue(analysis.metadata.status)} · 匹配分 ${
                  analysis.metadata.match?.score ?? "—"
                } · 候选 ${analysis.metadata.match?.candidateCount ?? 0}`}
          </dd>
        </div>
        <div>
          <dt>命名分析</dt>
          <dd>
            {analysis?.naming === null || analysis === null
              ? "—"
              : `策略 ${safeValue(analysis.naming.policyId)} · 目录 ${safeValue(
                  analysis.naming.directory,
                )} · 文件 ${safeValue(analysis.naming.filename)}${
                  analysis.naming.available ? "" : "（不可用）"
                }`}
          </dd>
        </div>
        <div>
          <dt>分类分析</dt>
          <dd>
            {analysis?.classification === null || analysis === null
              ? "—"
              : `策略 ${safeValue(
                  analysis.classification.policyId,
                )} · 媒体库 ${safeValue(
                  analysis.classification.mediaLibraryId,
                )} · 相对路径 ${safeValue(
                  analysis.classification.relativePath,
                )} · 规则 ${safeValue(
                  analysis.classification.matchedRuleName,
                )}(${safeValue(
                  analysis.classification.matchedRuleId,
                )}) · 依据 ${
                  analysis.classification.evidence.length === 0
                    ? "无"
                    : analysis.classification.evidence.join("; ")
                }`}
          </dd>
        </div>
        <div>
          <dt>操作</dt>
          <dd>{safeValue(plan?.operation ?? null)}</dd>
        </div>
        <div>
          <dt>计划目标</dt>
          <dd>
            {safeValue(plan?.targetStorageId ?? null)}:
            {safeValue(plan?.targetPath ?? null)}
          </dd>
        </div>
        <div>
          <dt>冲突</dt>
          <dd>
            {plan === null || plan.conflicts.length === 0
              ? "无"
              : plan.conflicts
                  .map((conflict) => safeValue(conflict.type))
                  .join("、")}
          </dd>
        </div>
        <div>
          <dt>能力判定</dt>
          <dd>
            {plan?.capabilities === null || plan === null
              ? "—"
              : `${safeValue(plan.capabilities.verdict)} · missing: ${
                  plan.capabilities.missing.length > 0
                    ? plan.capabilities.missing.join(", ")
                    : "none"
                }`}
          </dd>
        </div>
        <div>
          <dt>破坏性含义</dt>
          <dd>
            {plan?.destructiveImplications === null || plan === null
              ? "—"
              : plan.destructiveImplications.statement}
          </dd>
        </div>
        <div>
          <dt>审核清理投影</dt>
          <dd>
            {plan?.cleanupProjection === null || plan === null ? (
              "未配置源目录清理"
            ) : (
              <span>
                模式 {plan.cleanupProjection.mode}
                {plan.cleanupProjection.permanentDelete
                  ? "(整理成功后永久删除匹配文件)"
                  : ""}{" "}
                · 匹配 {plan.cleanupProjection.matchedFiles.length} 项 · 阻塞{" "}
                {plan.cleanupProjection.blockingEntries.length} 项 · 预期{" "}
                {safeValue(plan.cleanupProjection.expectedDirectoryOutcome)}
              </span>
            )}
          </dd>
        </div>
        <div>
          <dt>预览/执行关联</dt>
          <dd>
            preview {safeValue(evidence.previewId)} · execution{" "}
            {safeValue(evidence.executionId)} · 持久状态{" "}
            {safeValue(evidence.status)}
          </dd>
        </div>
      </dl>
      <h6>执行步骤(持久)</h6>
      <dl className="mf-dashboard-facts">
        <div>
          <dt>已完成操作</dt>
          <dd>
            {evidence.completedOperations.length === 0
              ? "无(未执行任何持久记录的操作)"
              : evidence.completedOperations.map(storageStepLabel).join("、")}
          </dd>
        </div>
        <div>
          <dt>效果确定性</dt>
          <dd>
            {RUN_EFFECT_CERTAINTY_LABELS[
              evidence.effectCertainty ?? "unknown"
            ] ?? safeValue(evidence.effectCertainty)}
          </dd>
        </div>
        {evidence.uncertainEffects.length > 0 && (
          <div>
            <dt>未确认效果</dt>
            <dd>
              {evidence.uncertainEffects.map(storageStepLabel).join("、")}
            </dd>
          </div>
        )}
      </dl>
      {evidence.effects.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>步骤</th>
                <th>操作</th>
                <th>目标</th>
                <th>验证</th>
                <th>确定性</th>
              </tr>
            </thead>
            <tbody>
              {evidence.effects.map((effect, index) => (
                <tr key={`${effect.action ?? "step"}-${index}`}>
                  <td>
                    {index + 1}
                    {effect.rollback ? "(回滚)" : ""}
                  </td>
                  <td>
                    {effect.action === null
                      ? "—"
                      : storageStepLabel(effect.action)}
                  </td>
                  <td>{safeValue(effect.destinationLocation)}</td>
                  <td>{effect.verified ? "已验证" : "未验证"}</td>
                  <td>
                    {RUN_EFFECT_CERTAINTY_LABELS[
                      effect.certainty ?? "unknown"
                    ] ?? safeValue(effect.certainty)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const MEDIA_TYPE_LABELS: Readonly<Record<string, string>> = {
  movie: "电影",
  tv: "电视剧",
};

const CLASSIFICATION_EVIDENCE_FIELD_LABELS: Readonly<Record<string, string>> = {
  media_type: "媒体类型",
  genre: "类型",
  genres: "类型",
  country: "国家/地区",
  countries: "国家/地区",
  language: "语言",
  languages: "语言",
};

function mediaTypeLabel(value: string | null): string | null {
  return value === null ? null : (MEDIA_TYPE_LABELS[value] ?? value);
}

function classificationEvidenceLabel(value: string): string {
  const separator = value.indexOf("=");
  if (separator <= 0) {
    return value;
  }
  const field = value.slice(0, separator);
  const raw = value.slice(separator + 1);
  if (field === "media_type") {
    return `媒体类型 ${mediaTypeLabel(raw) ?? raw}`;
  }
  const label = CLASSIFICATION_EVIDENCE_FIELD_LABELS[field];
  return label === undefined ? value : `${label} ${raw}`;
}

/**
 * The readable recognition → metadata → naming → classification explanation
 * rows of one captured reviewed plan, computed once so the evidence body can
 * render the 处理依据 section only when there really is captured basis to read
 * (no empty heading for plan-free items). It reads only the durable plan
 * document of this exact item, so an old Task keeps the explanation it was
 * executed with; the raw plan, ids and warnings remain in the technical
 * diagnostics below.
 */
function planProcessingRows(
  evidence: RunPlanEvidence,
): { readonly label: string; readonly value: string }[] {
  const plan = evidence.plan;
  const analysis = plan?.analysis ?? null;
  if (!evidence.available || plan === null || analysis === null) {
    return [];
  }
  const identity = analysis.metadata?.identity ?? plan.mediaIdentity;
  const rows: { readonly label: string; readonly value: string }[] = [];
  const recognitionType =
    analysis.recognition?.recognitionTypeId ?? plan.recognitionType;
  const parse = analysis.parse;
  if (parse !== null && parse.titleCandidate !== null) {
    const year = parse.year === null ? "" : ` (${parse.year})`;
    const episode =
      parse.season === null && parse.episode === null
        ? ""
        : `，第 ${parse.season ?? "—"} 季第 ${parse.episode ?? "—"} 集`;
    rows.push({
      label: "文件识别",
      value: `从文件名识别为《${parse.titleCandidate}》${year}${episode}${
        recognitionType === null ? "" : `；识别类型 ${recognitionType}`
      }`,
    });
  } else if (recognitionType !== null) {
    rows.push({ label: "识别类型", value: recognitionType });
  }
  const metadata = analysis.metadata;
  if (metadata !== null && metadata.available) {
    if (identity !== null) {
      const provider = identity.provider ?? plan.provider;
      const providerId = identity.providerId ?? plan.providerId;
      const title = identity.title ?? plan.title;
      const year = identity.year === null ? "" : ` (${identity.year})`;
      const parts = [
        provider === null && providerId === null
          ? null
          : `${provider ?? "元数据"}${providerId === null ? "" : ` #${providerId}`}`,
        title === null ? null : `${title}${year}`,
        mediaTypeLabel(identity.mediaType),
        metadata.match?.score === null || metadata.match?.score === undefined
          ? null
          : `匹配分 ${metadata.match.score}`,
      ].filter((part): part is string => part !== null && part !== "");
      rows.push({ label: "作品匹配", value: `匹配 ${parts.join("，")}` });
    } else {
      rows.push({ label: "作品匹配", value: "未匹配到可用的作品身份。" });
    }
  } else if (metadata !== null) {
    rows.push({ label: "作品匹配", value: "未记录可用的作品匹配结果。" });
  }
  const naming = analysis.naming;
  if (naming !== null) {
    if (
      naming.available &&
      (naming.directory !== null || naming.filename !== null)
    ) {
      rows.push({
        label: "命名结果",
        value: `目录 ${naming.directory ?? "未生成"}；文件名 ${
          naming.filename ?? "未生成"
        }`,
      });
    } else if (!naming.available) {
      rows.push({ label: "命名结果", value: "未记录可用的命名结果。" });
    }
  }
  const classification = analysis.classification;
  if (classification !== null) {
    if (classification.available) {
      const target = [
        classification.mediaLibraryId === null
          ? null
          : `媒体库 ${classification.mediaLibraryId}`,
        classification.relativePath === null
          ? null
          : `相对路径 ${classification.relativePath}`,
      ].filter((part): part is string => part !== null);
      const rule =
        classification.matchedRuleName ?? classification.matchedRuleId;
      const ruleDetail =
        classification.matchedRuleId !== null &&
        classification.matchedRuleName !== null &&
        classification.matchedRuleId !== classification.matchedRuleName
          ? `规则 ${classification.matchedRuleName}（${classification.matchedRuleId}）命中`
          : rule === null
            ? null
            : `规则 ${rule} 命中`;
      const basis =
        classification.evidence.length === 0
          ? null
          : `依据 ${classification.evidence
              .map(classificationEvidenceLabel)
              .join("、")}`;
      rows.push({
        label: "分类结果",
        value:
          [target.join("，"), ruleDetail, basis]
            .filter((part): part is string => part !== null && part !== "")
            .join("；") || "未记录可用的分类依据。",
      });
    } else {
      rows.push({ label: "分类结果", value: "未记录可用的分类结果。" });
    }
  }
  return rows;
}

export function RunItemProcessingBasis({
  evidence,
}: {
  readonly evidence: RunPlanEvidence;
}) {
  const rows = planProcessingRows(evidence);
  if (rows.length === 0) {
    return null;
  }
  return (
    <details className="mf-run-evidence-fold">
      <summary>处理依据</summary>
      <dl className="mf-dashboard-facts" aria-label="识别、命名与分类">
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

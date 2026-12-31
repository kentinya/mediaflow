import type { ReactNode } from "react";

const COPY = {
  requesting: {
    title: "正在请求重新分析",
    body: "决定已保存，正在请求原任务重新分析。分析期间没有文件变更。",
  },
  starting: {
    title: "正在重新分析",
    body: "决定已保存，正在请求原任务重新分析。分析期间没有文件变更。",
  },
  checking: {
    title: "正在核对分析结果",
    body: "决定已保存，正在读取原任务的分析状态。整理尚未提交。",
  },
  waiting: {
    title: "正在重新分析",
    body: "决定已保存，原任务正在生成新方案。分析期间没有文件变更。",
  },
  batch_waiting: {
    title: "等待原批次重新分析",
    body: "原批次会接续此条目，生成方案后可确认整理。",
  },
  refused: {
    title: "决定已保存，分析暂未受理",
    body: "重新分析会沿用已保存的决定。",
  },
  unknown: {
    title: "分析结果待核对",
    body: "决定已保存。先重读同一条目，确认这次分析是否已被受理。",
  },
} as const;

export function OrganizeReanalysis({
  phase,
  savedTitle,
  savedChoice,
  detail,
  actions,
}: {
  readonly phase: keyof typeof COPY;
  readonly savedTitle?: string;
  readonly savedChoice?: string | null;
  readonly detail?: string | null;
  readonly actions?: ReactNode;
}) {
  const copy = COPY[phase];
  const warning = phase === "refused" || phase === "unknown";
  return (
    <section
      aria-label="已保存决定的分析状态"
      className="mf-organize-reanalysis"
    >
      {savedTitle && <p role="status">{savedTitle}</p>}
      <div
        className={`mf-organize-reanalysis-hero${warning ? " mf-organize-reanalysis-warning" : ""}`}
        role="status"
      >
        <span className="mf-organize-reanalysis-icon" aria-hidden="true">
          ↻
        </span>
        <div>
          <h4>{copy.title}</h4>
          <p>{detail ?? copy.body}</p>
        </div>
      </div>
      {savedChoice ? (
        <dl className="mf-organize-reanalysis-facts">
          <div>
            <dt>已保存的决定</dt>
            <dd>{savedChoice}</dd>
          </div>
        </dl>
      ) : null}
      {actions}
    </section>
  );
}

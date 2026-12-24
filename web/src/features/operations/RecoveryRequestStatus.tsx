/** Operator-facing names for the exact request still awaiting its result. */
export const PENDING_ACTION_LABELS: Readonly<Record<string, string>> = {
  decision: "保存并重新分析",
  continue: "保存并重新分析",
  ignore: "忽略条目",
  search: "搜索元数据",
  prepare: "生成计划摘要",
  confirm: "确认计划摘要",
};

export function RecoveryReadbackButton({
  fetching,
  onReadback,
}: {
  readonly fetching: boolean;
  readonly onReadback: () => Promise<unknown>;
}) {
  return (
    <div className="mf-actions">
      <button
        type="button"
        className="mf-button mf-button-secondary"
        onClick={() => void onReadback()}
        disabled={fetching}
      >
        {fetching ? "正在重新读取…" : "重新读取条目后再继续"}
      </button>
    </div>
  );
}

export function RulesInventoryEmpty({
  label,
  onAdd,
  listEntry,
}: {
  readonly label: string;
  readonly onAdd?: () => void;
  readonly listEntry?: string;
}) {
  return (
    <div className="mf-rules-empty">
      <p>暂无{label}。</p>
      {onAdd && (
        <button
          type="button"
          className="mf-button mf-button-secondary"
          data-rules-list-entry={listEntry}
          onClick={onAdd}
        >
          添加第一条{label}
        </button>
      )}
    </div>
  );
}

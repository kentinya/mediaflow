import "./workspace-tab-wait.css";

/** A slow tab request is indicated on the retained list without taking space. */
export function WorkspaceTabWait() {
  return (
    <span className="mf-workspace-tab-wait" role="status">
      <span className="mf-visually-hidden">读取中</span>
    </span>
  );
}

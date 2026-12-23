export function ManualOrganizeReviewHeader({
  filename,
  pageLabel,
  source,
  problem,
  showDraft = false,
}: {
  readonly filename: string;
  readonly pageLabel: string;
  readonly source: string;
  readonly problem: string | null;
  readonly showDraft?: boolean;
}) {
  return (
    <header className="mf-organize-file-head mf-organize-files-file-head mf-organize-reanalysis-file">
      <span className="mf-organize-reanalysis-file-icon" aria-hidden="true">
        {(
          {
            recognition: "◎",
            metadata: "≡",
            metadata_correction: "≡",
            classification: "↳",
            conflict: "◇",
          } as Record<string, string>
        )[problem ?? ""] ?? "▷"}
      </span>
      <div className="mf-organize-file-title">
        <h3>
          <span className="mf-organize-file-eyebrow">{pageLabel}</span>
          <span className="mf-organize-file-name mf-exact-identity">
            {filename}
          </span>
        </h3>
        {source !== "" && (
          <p className="mf-organize-file-path mf-dashboard-meta">{source}</p>
        )}
        {showDraft && (
          <p className="mf-organize-file-draft" role="status">
            有未保存的修正
          </p>
        )}
      </div>
    </header>
  );
}

export function ManualOrganizeContinuationHeader({
  filename,
  pageLabel,
  status,
  libraryName,
  sourcePath,
}: {
  readonly filename: string;
  readonly pageLabel: string;
  readonly status: string;
  readonly libraryName: string;
  readonly sourcePath: string | null;
}) {
  return (
    <header className="mf-organize-file-head">
      <div className="mf-organize-file-title">
        <p className="mf-organize-file-eyebrow">当前文件</p>
        <h3>
          {pageLabel}
          <span className="mf-status-badge">{status}</span>
        </h3>
        <p className="mf-organize-file-name mf-exact-identity">{filename}</p>
        <p className="mf-organize-file-path mf-dashboard-meta">
          来源库：
          {libraryName}
          {sourcePath !== null ? (
            <>
              {" · "}
              <span className="mf-exact-identity">{sourcePath}</span>
            </>
          ) : null}
        </p>
      </div>
    </header>
  );
}

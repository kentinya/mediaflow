import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  useAuthAccount,
  useAuthGeneration,
  useAuthToken,
} from "../../shared/api/auth-context";
import {
  operationsLandingSearch,
  readOperationsReturnContext,
} from "../../shared/navigation/operations-return";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { ResourceFilesContent } from "./ResourceFilesContent";
import { useResourceFilesBrowse } from "./use-resource-files-browse";
import { useResourceFilesOrganize } from "./use-resource-files-organize";
import { useResourceLibraryEditor } from "./use-resource-library-editor";
import { useResourceLibraryRemoval } from "./use-resource-library-removal";

export { AddResourceLibraryDrawer } from "./ResourceLibraryConfigCard";
export {
  resourceLibraryCandidateMatches,
  resourceLibrarySaveFailure,
  type ResourceLibrarySaveFailureView,
} from "./resource-library-save";
export { removalFailureMessage } from "./use-resource-library-removal";

function FilesHeader({
  canAddResourceLibrary,
  addDisabledReason,
  onOpenDrawer,
}: {
  readonly canAddResourceLibrary: boolean;
  readonly addDisabledReason: string | null;
  readonly onOpenDrawer: () => void;
}) {
  return (
    <PageHeader
      className="mf-files-header"
      title="文件"
      titleId="mf-files-title"
      tabIndex={-1}
      headingLevel={1}
      description="浏览资源库中的文件，选择需要整理的文件。"
      actionsClassName="mf-files-header-actions"
      actions={
        <button
          id="mf-add-resource-library-button"
          className="mf-button mf-button-primary"
          type="button"
          onClick={onOpenDrawer}
          disabled={!canAddResourceLibrary}
          title={addDisabledReason ?? undefined}
        >
          + 添加资源库
        </button>
      }
    />
  );
}

export function StorageFilesPage() {
  const token = useAuthToken();
  const generation = useAuthGeneration();
  const account = useAuthAccount();
  const canPrepareOrganize =
    account === null || account.permissions.includes("submit_dry_run");
  const navigate = useNavigate();
  const searchParams = useSearch({ strict: false }) as Record<string, unknown>;
  // The task-center-originated organizing journey keeps one bounded return
  // context.  Read it from the router's committed search, not a one-time
  // `window.location` snapshot: an ordinary sidebar Files click must clear
  // the visible return surface in the same route instead of leaving a stale
  // mount-time copy behind.  The helper re-validates every inner key.
  const operationsReturn = readOperationsReturnContext(searchParams);

  const browse = useResourceFilesBrowse(token, generation);
  const {
    status,
    statusQuery,
    eligibleStorages,
    reloadPending,
    showReloadWait,
    directorySwitch,
  } = browse;
  const organize = useResourceFilesOrganize({
    token,
    operationsReturn,
    refreshFiles: () => void browse.filesQuery.refetch(),
  });
  const editor = useResourceLibraryEditor({
    token,
    eligibleStorages,
    cancelDirectorySwitch: directorySwitch.cancel,
    refreshAuthority: () => void statusQuery.refetch(),
    onPublished: (id, bindingChanged) => {
      browse.showPublishedLibrary(id, bindingChanged);
      organize.clearPreviewError();
    },
  });
  const removal = useResourceLibraryRemoval({
    token,
    cancelDirectorySwitch: directorySwitch.cancel,
    onRemoved: () => {
      browse.showLibraryAfterRemoval();
      organize.clearPreviewError();
    },
  });
  const { openDrawer, saveNotice } = editor;

  return (
    <div
      className="mf-files-page"
      data-page-reload={
        reloadPending ? (showReloadWait ? "waiting" : "pending") : undefined
      }
    >
      {operationsReturn !== null && (
        <nav className="mf-actions" aria-label="整理来源返回">
          <Link
            className="mf-button mf-button-secondary"
            to="/operations"
            search={operationsLandingSearch(operationsReturn, null)}
          >
            返回任务中心
          </Link>
        </nav>
      )}
      <FilesHeader
        canAddResourceLibrary={
          Boolean(status?.configurationActive) && eligibleStorages.length > 0
        }
        addDisabledReason={
          !status?.configurationActive
            ? "当前没有 Active 配置，请先激活配置"
            : eligibleStorages.length > 0
              ? null
              : "当前 Active 配置没有可用的已启用 Storage，请先启用 Storage"
        }
        onOpenDrawer={() => openDrawer("mf-add-resource-library-button")}
      />
      {saveNotice !== null && (
        <div className="mf-files-banner" role="status">
          <span className="mf-banner-icon" aria-hidden="true">
            <Icon name="info" />
          </span>
          <span className="mf-banner-text">{saveNotice}</span>
          <span className="mf-banner-actions">
            <button
              type="button"
              className="mf-link-button"
              onClick={() => navigate({ to: "/configuration" })}
              id="mf-resource-library-enable-handoff"
            >
              前往配置启用
            </button>
            <button
              type="button"
              className="mf-link-button"
              onClick={editor.dismissSaveNotice}
            >
              知道了
            </button>
          </span>
        </div>
      )}
      <ResourceFilesContent
        browse={browse}
        canPrepareOrganize={canPrepareOrganize}
        organizing={organize.organizing}
        previewError={organize.previewError}
        organizeDialogOpen={organize.organizeDialogOpen}
        clearPreviewError={organize.clearPreviewError}
        startOrganize={organize.startOrganize}
        openDrawer={openDrawer}
        openResourceLibraryEdit={editor.openResourceLibraryEdit}
        requestRemoval={removal.requestRemoval}
        removalBusy={removal.removalBusy}
      />
      {editor.editorDialog}
      {removal.removalDialog}
      {organize.organizeDialog}
    </div>
  );
}

export default StorageFilesPage;

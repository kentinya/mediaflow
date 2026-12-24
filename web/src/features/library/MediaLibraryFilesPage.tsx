import { useNavigate } from "@tanstack/react-router";
import { useAuthGeneration, useAuthToken } from "../../shared/api/auth-context";
import { Icon } from "../../shared/ui/Icons";
import { PageHeader } from "../../shared/ui/PageHeader";
import { MediaLibraryFilesContent } from "./MediaLibraryFilesContent";
import { useMediaLibraryBrowse } from "./use-media-library-browse";
import { useMediaLibraryEditor } from "./use-media-library-editor";
import { useMediaLibraryRemoval } from "./use-media-library-removal";

export { AddMediaLibraryDrawer } from "./MediaLibraryConfigCard";
export { DeleteMediaLibraryDialog } from "./DeleteMediaLibraryDialog";
export {
  mediaLibraryCandidateMatches,
  mediaLibrarySaveFailure,
} from "./media-library-save";
export { mediaLibraryRemovalFailureMessage } from "./use-media-library-removal";

function MediaLibraryHeader({
  canAdd,
  addDisabledReason,
  onOpenDrawer,
}: {
  readonly canAdd: boolean;
  readonly addDisabledReason: string | null;
  readonly onOpenDrawer: () => void;
}) {
  return (
    <PageHeader
      className="mf-files-header"
      title="媒体库"
      headingLevel={1}
      description="浏览媒体库中已整理的文件。"
      actionsClassName="mf-files-header-actions"
      actions={
        <button
          id="mf-add-media-library-button"
          className="mf-button mf-button-primary"
          type="button"
          onClick={onOpenDrawer}
          disabled={!canAdd}
          title={addDisabledReason ?? undefined}
        >
          + 添加媒体库
        </button>
      }
    />
  );
}

export function MediaLibraryFilesPage() {
  const token = useAuthToken();
  const generation = useAuthGeneration();
  const navigate = useNavigate();
  const browse = useMediaLibraryBrowse(token, generation);
  const {
    eligibleStorages,
    canAddMediaLibrary,
    addDisabledReason,
    reloadPending,
    showReloadWait,
    directorySwitch,
  } = browse;
  const editor = useMediaLibraryEditor({
    token,
    eligibleStorages,
    cancelDirectorySwitch: directorySwitch.cancel,
    refreshAuthority: browse.refreshAuthority,
    onPublished: browse.showPublishedLibrary,
  });
  const removal = useMediaLibraryRemoval({
    token,
    cancelDirectorySwitch: directorySwitch.cancel,
    onRemoved: browse.showLibraryAfterRemoval,
  });
  const { openDrawer, saveNotice } = editor;

  return (
    <div
      className="mf-files-page"
      data-page-reload={
        reloadPending ? (showReloadWait ? "waiting" : "pending") : undefined
      }
    >
      <MediaLibraryHeader
        canAdd={canAddMediaLibrary}
        addDisabledReason={addDisabledReason}
        onOpenDrawer={() => openDrawer("mf-add-media-library-button")}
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
              id="mf-media-library-enable-handoff"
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
      <MediaLibraryFilesContent
        browse={browse}
        openDrawer={openDrawer}
        openMediaLibraryEdit={editor.openMediaLibraryEdit}
        requestRemoval={removal.requestRemoval}
        removalBusy={removal.removalBusy}
      />
      {editor.editorDialog}
      {removal.removalDialog}
    </div>
  );
}

export default MediaLibraryFilesPage;

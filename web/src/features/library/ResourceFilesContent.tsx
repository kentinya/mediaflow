import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import type { StorageFilesModel } from "../../entities/library/storage-files";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { settingsReturnSearch } from "../../shared/navigation/settings-return";
import { Icon } from "../../shared/ui/Icons";
import { WorkspaceTabWait } from "../../shared/ui/workspace-tab-wait";
import type { FilesListEndProps } from "./FilesListEnd";
import { LibraryCardStrip } from "./LibraryCardStrip";
import { LibraryFileList, type LibrarySortState } from "./LibraryFileList";
import { LibraryLoadingPanel } from "./library-loading";
import type { ResourceFilesBrowse } from "./use-resource-files-browse";

function FilesState({
  title,
  children,
  onRetry,
  onRoot,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onRetry?: () => void;
  readonly onRoot?: () => void;
}) {
  return (
    <section className="mf-card mf-files-state" role="status">
      <h3>{title}</h3>
      <p>{children}</p>
      {(onRetry !== undefined || onRoot !== undefined) && (
        <div className="mf-actions">
          {onRetry !== undefined && (
            <button type="button" className="mf-button" onClick={onRetry}>
              重试
            </button>
          )}
          {onRoot !== undefined && (
            <button
              type="button"
              className="mf-button mf-button-secondary"
              onClick={onRoot}
            >
              返回资源库根目录
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function failureDetail(kind: string, path: string): string {
  const where = path === "" ? "资源库根目录" : "“" + path + "”";
  switch (kind) {
    case "storage_unavailable":
      return (
        "存储暂不可用，无法读取 " + where + " 的内容。请等待存储恢复后重试。"
      );
    case "resource_library_not_found":
      return "所选资源库在当前 Active 配置中不可用。请选择其他已启用的资源库。";
    case "resource_library_mismatch":
      return "请求与所选资源库不一致。请返回资源库根目录后重试。";
    case "invalid_path":
      return "请求的路径不是安全的资源库相对路径。请通过面包屑或返回根目录重新进入。";
    case "not_found":
      return "未在 " + where + " 找到该目录。请返回资源库根目录后重试。";
    case "not_directory":
      return "请求的路径不是目录。请通过面包屑或返回根目录重新进入。";
    case "invalid_cursor":
      return "分页游标已失效，与当前资源库或目录不匹配。请刷新本目录后重新浏览。";
    case "configuration_unavailable":
      return "托管 Active 配置快照暂不可用。请稍后重试。";
    case "storage_disabled":
      return "该资源库使用的存储已被禁用。请在配置中恢复存储后重试。";
    default:
      return "文件读取被拒绝。未修改任何文件，可以安全地重试。";
  }
}

function FileBrowseView({
  model,
  selected,
  sort,
  onSortChange,
  previewing,
  canPrepareOrganize,
  previewError,
  onToggle,
  onToggleAll,
  onPreviewOne,
  onPreviewSelected,
  onOpenPath,
  listEnd,
  onReturnRoot,
}: {
  readonly model: StorageFilesModel;
  readonly selected: ReadonlySet<string>;
  readonly sort: LibrarySortState | null;
  readonly onSortChange: (sort: LibrarySortState | null) => void;
  readonly previewing: boolean;
  readonly canPrepareOrganize: boolean;
  readonly previewError: string | null;
  readonly onToggle: (path: string) => void;
  readonly onToggleAll: () => void;
  readonly onPreviewOne: (path: string) => void;
  readonly onPreviewSelected: () => void;
  readonly onOpenPath: (path: string) => void;
  readonly listEnd: FilesListEndProps;
  readonly onReturnRoot: () => void;
}) {
  const selectedRows = model.entries.filter((row) => selected.has(row.path));
  const selectedCount = selectedRows.length;
  const organizeCount = selectedRows.filter(
    (row) => row.organizeEligible,
  ).length;
  // Both existing Files admission routes accept at most 100 selected scopes.
  const exceedsOrganizeLimit = organizeCount > 100;
  const organizeHint = !canPrepareOrganize
    ? "当前账号没有整理权限"
    : exceedsOrganizeLimit
      ? "每次最多整理 100 个项目，请减少选择。"
      : organizeCount === 0
        ? "所选项目无法整理。"
        : organizeCount !== selectedCount
          ? `可进入整理分析 ${organizeCount} 个。`
          : null;
  return (
    <LibraryFileList
      model={model}
      label="资源库"
      libraryId={model.resourceLibrary?.id ?? ""}
      sort={sort}
      onSortChange={onSortChange}
      selection={{ paths: selected, onToggle, onToggleAll }}
      organize={
        canPrepareOrganize
          ? { pending: previewing, onOpen: onPreviewOne }
          : undefined
      }
      onOpenPath={onOpenPath}
      listEnd={listEnd}
      onReturnRoot={onReturnRoot}
      beforeList={
        previewError !== null && (
          <p className="mf-error" role="status">
            {previewError}
          </p>
        )
      }
      afterList={
        <div
          className="mf-files-batch-action"
          data-visible={selectedCount > 0}
          aria-hidden={selectedCount === 0 ? true : undefined}
          inert={selectedCount === 0}
        >
          {selectedCount > 0 && organizeHint !== null && (
            <span id="files-batch-organize-hint" role="status">
              {organizeHint}
            </span>
          )}
          <button
            className="mf-button mf-files-batch-button"
            type="button"
            onClick={onPreviewSelected}
            aria-describedby={
              selectedCount === 0 || organizeHint === null
                ? undefined
                : "files-batch-organize-hint"
            }
            disabled={
              !canPrepareOrganize ||
              organizeCount === 0 ||
              exceedsOrganizeLimit ||
              previewing
            }
          >
            <Icon name="operations" />
            <span>批量整理</span>
          </button>
        </div>
      }
    />
  );
}

export function ResourceFilesContent({
  browse,
  canPrepareOrganize,
  organizing,
  previewError,
  organizeDialogOpen,
  clearPreviewError,
  startOrganize,
  openDrawer,
  openResourceLibraryEdit,
  requestRemoval,
  removalBusy,
}: {
  readonly browse: ResourceFilesBrowse;
  readonly canPrepareOrganize: boolean;
  readonly organizing: boolean;
  readonly previewError: string | null;
  readonly organizeDialogOpen: boolean;
  readonly clearPreviewError: () => void;
  readonly startOrganize: (libraryId: string, paths: readonly string[]) => void;
  readonly openDrawer: (invokerId: string) => void;
  readonly openResourceLibraryEdit: (id: string) => Promise<void>;
  readonly requestRemoval: (id: string) => void;
  readonly removalBusy: boolean;
}) {
  const {
    statusQuery,
    showStatusWait,
    activeLibraryId,
    effectivePath,
    libraryNotice,
    changeLibrary,
    invalidPath,
    openPath,
    recoverInvalidPath,
    directorySwitch,
    filesReadQuery,
    showFilesWait,
    refreshBrowse,
    selectedFiles,
    filesSort,
    setFilesSort,
    toggleSelection,
    toggleAll,
    filesQuery,
  } = browse;
  return (
    <AuthorizedReadBoundary query={statusQuery} unavailableTitle="文件页不可用">
      {({ data: currentStatus, refresh: refreshStatus }) => {
        if (currentStatus === undefined) {
          // The header above stays put through the un-revealed first frame;
          // a genuinely slow read then shows one stable panel.
          return showStatusWait ? (
            <LibraryLoadingPanel
              variant="cards"
              title="正在读取资源库信息"
              detail="正在读取 Active 配置、可用 Storage 与资源库列表..."
            />
          ) : null;
        }
        if (!currentStatus.configurationActive) {
          return (
            <FilesState title="没有 Active 配置">
              请先在配置中激活托管配置；激活后选择已启用的
              Storage，再添加资源库。
              <div className="mf-actions">
                <Link
                  className="mf-button mf-button-primary"
                  to="/configuration"
                  search={settingsReturnSearch({
                    target: "resource-files",
                    libraryId: activeLibraryId || undefined,
                    path: effectivePath,
                  })}
                >
                  前往系统设置
                </Link>
              </div>
            </FilesState>
          );
        }
        const currentEligibleStorages = currentStatus.storages.filter(
          (item) => item.enabled,
        );
        const currentLibraries = currentStatus.resourceLibraries.filter(
          (item) => item.enabled,
        );
        const currentLibrary =
          currentLibraries.find((item) => item.id === activeLibraryId) ??
          currentLibraries[0] ??
          null;
        if (currentLibrary === null) {
          // Full-width zero-ResourceLibrary state: no cards, paths,
          // breadcrumb, table rows or fabricated identity, and no
          // ResourceLibrary-scoped Files request.
          return (
            <div className="mf-library-empty-block">
              <div className="mf-files-banner" role="note">
                <span className="mf-banner-icon" aria-hidden="true">
                  i
                </span>
                尚未添加资源库。添加后即可在这里浏览和整理文件。
              </div>
              <section
                className="mf-card mf-library-empty"
                aria-label="尚未添加资源库"
              >
                <span className="mf-library-empty-icon" aria-hidden="true">
                  <Icon name="folder" />
                </span>
                <h3>尚未添加资源库</h3>
                <p>请先添加一个资源库，选择存储位置和文件根路径。</p>
                {currentEligibleStorages.length > 0 ? (
                  <button
                    id="mf-empty-add-resource-library-button"
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={() =>
                      openDrawer("mf-empty-add-resource-library-button")
                    }
                  >
                    + 添加资源库
                  </button>
                ) : (
                  <p className="mf-library-empty-prerequisite">
                    当前 Active 配置没有已启用的 Storage。请先启用
                    Storage，再添加资源库。
                  </p>
                )}
              </section>
            </div>
          );
        }

        const renderLibraryHeader = () => (
          <LibraryCardStrip
            libraries={currentLibraries}
            selectedLibraryId={activeLibraryId}
            rootPath={currentLibrary.rootPath}
            onLibraryChange={(id) => changeLibrary(id, clearPreviewError)}
            onRemoveRequest={requestRemoval}
            onEditRequest={(id) => void openResourceLibraryEdit(id)}
            removalBusy={removalBusy}
          />
        );
        // The one shared page context for every read state before the
        // directory body: notice, library cards and the exact path context.
        // Loading, failure and the browse success state each render it once.
        const renderBrowseContext = () => (
          <>
            {libraryNotice !== null && (
              <p className="mf-error" role="status">
                {libraryNotice}
              </p>
            )}
            {renderLibraryHeader()}
          </>
        );
        if (invalidPath) {
          return (
            <FilesState
              title="路径无效"
              onRoot={() => recoverInvalidPath(clearPreviewError)}
            >
              请求的路径不是安全的资源库相对路径。请通过面包屑或返回根目录重新进入。
            </FilesState>
          );
        }
        return (
          <div className="mf-files-layout">
            {renderBrowseContext()}
            {directorySwitch.waiting !== null && (
              <div className="mf-media-directory-wait">
                <WorkspaceTabWait />
              </div>
            )}
            <AuthorizedReadBoundary
              query={filesReadQuery}
              unavailableTitle="文件读取不可用"
            >
              {({ data: filesRead, refresh }) => {
                if (filesRead === undefined) {
                  return showFilesWait ? (
                    <LibraryLoadingPanel
                      variant="rows"
                      title="正在读取文件"
                      detail={
                        "正在读取" +
                        (effectivePath === ""
                          ? "资源库根目录"
                          : "“" + effectivePath + "”") +
                        "的文件..."
                      }
                    />
                  ) : null;
                }
                if (!filesRead.ok) {
                  return (
                    <FilesState
                      title={filesRead.failure.title}
                      onRetry={() => {
                        refreshStatus();
                        refreshBrowse(refresh);
                      }}
                      onRoot={
                        effectivePath === ""
                          ? undefined
                          : () => openPath("", clearPreviewError)
                      }
                    >
                      {failureDetail(filesRead.failure.kind, effectivePath) +
                        " " +
                        filesRead.failure.nextAction}
                    </FilesState>
                  );
                }
                const model = filesRead.model;
                return (
                  <FileBrowseView
                    model={model}
                    selected={selectedFiles}
                    sort={filesSort}
                    onSortChange={setFilesSort}
                    previewing={organizing || directorySwitch.pending !== null}
                    canPrepareOrganize={canPrepareOrganize}
                    previewError={previewError}
                    onToggle={toggleSelection}
                    onToggleAll={() =>
                      toggleAll(model.entries.map((entry) => entry.path))
                    }
                    onPreviewOne={(entryPath) =>
                      startOrganize(currentLibrary.id, [entryPath])
                    }
                    onPreviewSelected={() => {
                      const paths = model.entries
                        .filter(
                          (entry) =>
                            selectedFiles.has(entry.path) &&
                            entry.organizeEligible === true,
                        )
                        .map((entry) => entry.path);
                      startOrganize(currentLibrary.id, paths);
                    }}
                    onOpenPath={(nextPath) =>
                      openPath(nextPath, clearPreviewError)
                    }
                    listEnd={{
                      query: filesQuery,
                      paused: organizeDialogOpen,
                      onRefresh: () => refreshBrowse(refresh),
                    }}
                    onReturnRoot={() => openPath("", clearPreviewError)}
                  />
                );
              }}
            </AuthorizedReadBoundary>
          </div>
        );
      }}
    </AuthorizedReadBoundary>
  );
}

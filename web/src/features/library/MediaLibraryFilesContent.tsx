import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { AuthorizedReadBoundary } from "../../shared/auth/AuthorizedReadBoundary";
import { settingsReturnSearch } from "../../shared/navigation/settings-return";
import { Icon } from "../../shared/ui/Icons";
import { WorkspaceTabWait } from "../../shared/ui/workspace-tab-wait";
import { LibraryCardStrip } from "./LibraryCardStrip";
import { LibraryFileList } from "./LibraryFileList";
import { LibraryLoadingPanel } from "./library-loading";
import type { MediaLibraryBrowse } from "./use-media-library-browse";

function MediaState({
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
              返回媒体库根目录
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function failureDetail(kind: string, path: string): string {
  const where = path === "" ? "媒体库根目录" : "“" + path + "”";
  switch (kind) {
    case "storage_unavailable":
      return (
        "存储暂不可用，无法读取 " + where + " 的内容。请等待存储恢复后重试。"
      );
    case "media_library_not_found":
      return "所选媒体库在当前 Active 配置中不可用。请选择其他已启用的媒体库。";
    case "invalid_path":
      return "请求的路径不是安全的媒体库相对路径。请通过面包屑或返回根目录重新进入。";
    case "not_found":
      return "未在 " + where + " 找到该目录。它可能已在 MediaFlow 之外被删除。";
    case "not_directory":
      return "请求的路径不是目录。请通过面包屑或返回根目录重新进入。";
    case "invalid_cursor":
      return "分页游标已失效，与当前媒体库或目录不匹配。请刷新本目录后重新浏览。";
    case "configuration_unavailable":
      return "托管 Active 配置快照暂不可用。请稍后重试。";
    case "storage_disabled":
      return "该媒体库使用的存储已被禁用。请在配置中恢复存储后重试。";
    case "storage_not_found":
      return "该媒体库绑定的存储不在当前配置中。请检查配置后重试。";
    default:
      return "文件读取被拒绝。未修改任何文件，可以安全地重试。";
  }
}

export function MediaLibraryFilesContent({
  browse,
  openDrawer,
  openMediaLibraryEdit,
  requestRemoval,
  removalBusy,
}: {
  readonly browse: MediaLibraryBrowse;
  readonly openDrawer: (invokerId: string) => void;
  readonly openMediaLibraryEdit: (id: string) => Promise<void>;
  readonly requestRemoval: (id: string) => void;
  readonly removalBusy: boolean;
}) {
  const {
    listQuery,
    showLibrariesWait,
    libraries,
    activeLibrary,
    activeLibraryId,
    invalidPath,
    effectivePath,
    canAddMediaLibrary,
    addDisabledReason,
    changeLibrary,
    recoverInvalidPath,
    openPath,
    libraryNotice,
    directorySwitch,
    filesReadQuery,
    showFilesWait,
    refreshListAfterReadFailure,
    filesSort,
    setFilesSort,
    filesQuery,
  } = browse;
  return (
    <AuthorizedReadBoundary
      query={listQuery}
      unavailableTitle="媒体库列表不可用"
    >
      {({ isPending: librariesPending }) => {
        if (librariesPending && listQuery.data === undefined) {
          return showLibrariesWait ? (
            <LibraryLoadingPanel
              variant="cards"
              title="正在读取媒体库信息"
              detail="正在读取当前 Active 配置中已启用的媒体库..."
            />
          ) : null;
        }
        if (libraries.length === 0) {
          return (
            <div className="mf-library-empty-block">
              <section
                className="mf-card mf-library-empty"
                aria-label="尚未添加媒体库"
              >
                <span className="mf-library-empty-icon" aria-hidden="true">
                  <Icon name="library" />
                </span>
                <h3>尚未添加媒体库</h3>
                <p>
                  当前 Active
                  配置没有已启用的媒体库。添加后即可在这里浏览其中的文件。
                </p>
                {canAddMediaLibrary ? (
                  <button
                    id="mf-empty-add-media-library-button"
                    type="button"
                    className="mf-button mf-button-primary"
                    onClick={() =>
                      openDrawer("mf-empty-add-media-library-button")
                    }
                  >
                    + 添加媒体库
                  </button>
                ) : (
                  <>
                    <p className="mf-library-empty-prerequisite">
                      {addDisabledReason ?? ""}
                    </p>
                    <Link
                      className="mf-button mf-button-secondary"
                      to="/configuration"
                      search={settingsReturnSearch({
                        target: "media-files",
                        libraryId: activeLibraryId || undefined,
                        path: effectivePath,
                      })}
                    >
                      前往系统设置
                    </Link>
                  </>
                )}
              </section>
            </div>
          );
        }
        if (activeLibrary === null || invalidPath) {
          return (
            <MediaState title="路径无效" onRoot={recoverInvalidPath}>
              请求的路径不是安全的媒体库相对路径。请通过面包屑或返回根目录重新进入。
            </MediaState>
          );
        }
        return (
          <div className="mf-files-layout">
            <LibraryCardStrip
              libraries={libraries}
              selectedLibraryId={activeLibraryId}
              rootPath={activeLibrary.rootPath}
              onLibraryChange={changeLibrary}
              onRemoveRequest={requestRemoval}
              onEditRequest={(id) => void openMediaLibraryEdit(id)}
              removalBusy={removalBusy}
              iconName="library"
              actionLabel="媒体库"
              editLabel="编辑媒体库"
              removeLabel="移除媒体库"
            />
            {libraryNotice !== null && (
              <p className="mf-error" role="status">
                {libraryNotice}
              </p>
            )}
            {directorySwitch.waiting !== null && (
              <div className="mf-media-directory-wait">
                <WorkspaceTabWait />
              </div>
            )}
            <AuthorizedReadBoundary
              query={filesReadQuery}
              unavailableTitle="媒体库文件读取不可用"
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
                          ? "媒体库根目录"
                          : "“" + effectivePath + "”") +
                        "的文件..."
                      }
                    />
                  ) : null;
                }
                if (!filesRead.ok) {
                  return (
                    <MediaState
                      title={filesRead.failure.title}
                      onRetry={() => {
                        refresh();
                        refreshListAfterReadFailure();
                      }}
                      onRoot={
                        effectivePath === "" ? undefined : () => openPath("")
                      }
                    >
                      {failureDetail(filesRead.failure.kind, effectivePath) +
                        " " +
                        filesRead.failure.nextAction}
                    </MediaState>
                  );
                }
                const model = filesRead.model;
                return (
                  <LibraryFileList
                    label="媒体库"
                    libraryId={activeLibraryId}
                    model={model}
                    sort={filesSort}
                    onSortChange={setFilesSort}
                    onOpenPath={openPath}
                    listEnd={{
                      query: filesQuery,
                      onRefresh: refresh,
                    }}
                    onReturnRoot={() => openPath("")}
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

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import {
  fetchStorageFiles,
  type StorageFilesFailureKind,
} from "../../shared/api/api-client";
import { StorageFilesApiError } from "../../shared/api/api-errors";
import type { StorageFilesModel } from "../../entities/library/storage-files";
import { Button } from "../../shared/ui/Button";
import { Icon } from "../../shared/ui/Icons";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";

function directoryFailureCopy(kind: StorageFilesFailureKind): {
  readonly title: string;
  readonly message: string;
} {
  switch (kind) {
    case "storage_unavailable":
      return {
        title: "无法读取此目录",
        message: "存储暂时不可用或读取超时。请恢复连接后重试同一目录。",
      };
    case "configuration_unavailable":
      return {
        title: "当前没有可用的配置",
        message: "请先恢复已生效的运行时配置，再重试读取目录。",
      };
    case "storage_not_found":
    case "resource_library_mismatch":
      return {
        title: "资源库的存储不可用",
        message: "所选资源库没有可读取的存储绑定。请检查资源库配置后重试。",
      };
    case "storage_disabled":
      return {
        title: "存储已停用",
        message: "所选资源库的存储已停用。请先启用存储，再重试。",
      };
    case "invalid_path":
      return {
        title: "目录路径无效",
        message: "请使用资源库内的相对路径，不能以斜杠开头或包含 ..。",
      };
    case "not_found":
      return {
        title: "目录不存在",
        message: "该目录可能已被移动或删除。请返回资源库根目录重新选择。",
      };
    case "not_directory":
      return {
        title: "所选位置不是目录",
        message: "请返回资源库根目录并选择可遍历的子目录。",
      };
    case "invalid_cursor":
      return {
        title: "目录列表已过期",
        message: "请重新读取当前目录，再继续加载。",
      };
    case "resource_library_not_found":
      return {
        title: "资源库不可用",
        message: "所选资源库不存在或已停用。请重新选择资源库。",
      };
    case "rejected":
      return {
        title: "目录读取被拒绝",
        message: "当前身份没有读取该目录的权限。请检查权限后重试。",
      };
  }
}

interface Props {
  readonly host: HTMLDivElement;
  readonly token: string | null;
  readonly libraryId: string;
  readonly libraryName: string;
  readonly initialPath: string;
  readonly onClosed: () => void;
  readonly onChoose: (path: string) => void;
}

export function AutomationSourceDirectoryCard(props: Props) {
  const { host, token, libraryId, initialPath } = props;
  const [path, setPath] = useState(initialPath);
  const directory = useInfiniteQuery({
    queryKey: [
      "operations.automation-source-directory",
      token,
      libraryId,
      path,
    ],
    queryFn: async ({ pageParam }) => ({
      path,
      result: await fetchStorageFiles(token, {
        resourceLibraryId: libraryId,
        path,
        cursor: pageParam,
      }),
    }),
    initialPageParam: null as string | null,
    getNextPageParam: ({ result }) =>
      result.ok && result.model.hasNext ? result.model.nextCursor : null,
    placeholderData: keepPreviousData,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (directory.isPending) return null;

  const pages = directory.data?.pages ?? [];
  const listing = pages[0]?.result;
  const model = listing?.ok ? listing.model : null;
  const failedPage = pages.find(({ result }) => !result.ok)?.result;
  const failure = directory.isError
    ? directoryFailureCopy(
        directory.error instanceof StorageFilesApiError &&
          (directory.error.category === "unauthorized" ||
            directory.error.category === "forbidden")
          ? "rejected"
          : "storage_unavailable",
      )
    : failedPage && !failedPage.ok
      ? directoryFailureCopy(failedPage.failure.kind)
      : null;

  return createPortal(
    <SourceDirectoryDialog
      libraryName={props.libraryName}
      path={model?.path ?? pages[0]?.path ?? path}
      model={model}
      failure={failure}
      entries={pages.flatMap(({ result }) =>
        result.ok
          ? result.model.entries.filter((entry) => entry.isDirectory)
          : [],
      )}
      waiting={directory.isFetching || directory.isPlaceholderData}
      hasMore={directory.hasNextPage}
      onBrowse={setPath}
      onRetry={() => void directory.refetch()}
      onMore={() => void directory.fetchNextPage()}
      onClosed={props.onClosed}
      onChoose={props.onChoose}
    />,
    host,
  );
}

function SourceDirectoryDialog({
  libraryName,
  path,
  model,
  failure,
  entries,
  waiting,
  hasMore,
  onBrowse,
  onRetry,
  onMore,
  onClosed,
  onChoose,
}: {
  readonly libraryName: string;
  readonly path: string;
  readonly model: StorageFilesModel | null;
  readonly failure: ReturnType<typeof directoryFailureCopy> | null;
  readonly entries: StorageFilesModel["entries"];
  readonly waiting: boolean;
  readonly hasMore: boolean;
  readonly onBrowse: (path: string) => void;
  readonly onRetry: () => void;
  readonly onMore: () => void;
  readonly onClosed: () => void;
  readonly onChoose: (path: string) => void;
}) {
  const titleId = useId();
  const exit = useModalCardExit();
  const close = () => exit.beginClose(onClosed);
  const layer = useModalLayer({
    onEscape: close,
    escapeDisabled: () => exit.closing,
    scrollLock: false,
    fallbackFocusId: "automation-create-scope-mode",
  });
  useEffect(() => {
    layer.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [layer.layerRef]);
  useEffect(() => {
    const body = layer.layerRef.current?.querySelector(
      ".mf-automation-source-directory-body",
    );
    if (body) body.scrollTop = 0;
  }, [layer.layerRef, path]);
  const locked = waiting || exit.closing;
  const browse = (next: string) => {
    if (locked || next === path) return;
    // Keep focus on a stable control while the old directory is replaced.
    layer.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
    onBrowse(next);
  };
  const choose = (next: string) => {
    if (locked) return;
    // The scope changes during the picker fade, not in a second jump after it.
    onChoose(next);
    exit.beginClose(onClosed);
  };

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={waiting}
      title="选择来源子目录"
      titleId={titleId}
      description={libraryName}
      closeLabel="关闭目录选择"
      closeDisabled={exit.closing}
      keepCloseStyle
      onRequestClose={close}
      size="detail"
      cardClassName="mf-automation-source-directory-card"
      bodyClassName="mf-modal-body-scroll mf-automation-source-directory-body"
      bodyLabel="可选子目录"
      footerClassName="mf-automation-source-directory-footer"
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            aria-disabled={exit.closing || undefined}
            onClick={close}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={model === null}
            aria-disabled={locked || undefined}
            onClick={() => choose(path)}
          >
            {path === "" ? "选择资源库根目录" : "选择当前目录"}
          </Button>
        </>
      }
    >
      <nav className="mf-automation-create-breadcrumbs" aria-label="目录位置">
        {(
          model?.breadcrumbs ??
          (path ? [{ path: "", name: "", isRoot: true }] : [])
        ).map((crumb) => (
          <button
            key={crumb.path}
            type="button"
            aria-current={crumb.path === path ? "location" : undefined}
            aria-disabled={locked || undefined}
            onClick={() => browse(crumb.path)}
          >
            {crumb.isRoot ? "资源库根目录" : crumb.name}
          </button>
        ))}
      </nav>
      <p className="mf-automation-create-hint">
        当前目录：{path === "" ? "资源库根目录" : path}
      </p>
      {failure !== null && (
        <div className="mf-automation-create-directory-error" role="alert">
          <strong>{failure.title}</strong>
          <p>{failure.message}</p>
          <Button
            type="button"
            variant="secondary"
            aria-disabled={locked || undefined}
            onClick={() => {
              if (!locked) onRetry();
            }}
          >
            重试读取此目录
          </Button>
        </div>
      )}
      {entries.length > 0 ? (
        <ul className="mf-automation-create-directory-list">
          {entries.map((entry) => (
            <li key={entry.path}>
              <span className="mf-automation-source-directory-name">
                <Icon name="folder" width={18} height={18} aria-hidden="true" />
                <span>
                  {entry.name}
                  {entry.isSymlink ? "（符号链接）" : ""}
                </span>
              </span>
              {entry.traversable ? (
                <span className="mf-automation-create-directory-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    aria-disabled={locked || undefined}
                    onClick={() => browse(entry.path)}
                  >
                    进入
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-disabled={locked || undefined}
                    onClick={() => choose(entry.path)}
                  >
                    选择此目录
                  </Button>
                </span>
              ) : (
                <span className="mf-automation-create-hint">不可遍历</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        failure === null && (
          <p className="mf-automation-create-hint">
            此目录没有可遍历的子目录。
          </p>
        )
      )}
      {hasMore && (
        <Button
          type="button"
          variant="secondary"
          aria-disabled={locked || undefined}
          onClick={() => {
            if (!locked) onMore();
          }}
        >
          加载更多目录
        </Button>
      )}
    </ModalCardShell>
  );
}

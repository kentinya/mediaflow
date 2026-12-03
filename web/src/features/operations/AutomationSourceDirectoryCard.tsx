import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { fetchStorageFiles } from "../../shared/api/api-client";
import { CardOpeningHint } from "../../shared/ui/CardOpeningHint";
import { ReadFailureCard } from "../../shared/ui/ReadFailureCard";
import { readOpeningCard } from "../../shared/ui/card-opening-read";
import type { StorageFilesModel } from "../../entities/library/storage-files";
import { Button } from "../../shared/ui/Button";
import { Icon } from "../../shared/ui/Icons";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";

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
    queryFn: async ({ pageParam, signal }) => ({
      path,
      result: await readOpeningCard(
        (read) =>
          fetchStorageFiles(
            token,
            {
              resourceLibraryId: libraryId,
              path,
              cursor: pageParam,
            },
            read,
          ),
        signal,
      ),
    }),
    initialPageParam: null as string | null,
    getNextPageParam: ({ result }) =>
      result.ok && result.model.hasNext ? result.model.nextCursor : null,
    placeholderData: keepPreviousData,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const openingHint = (
    <CardOpeningHint
      entryId="automation-create-browse-directory"
      placement="right"
    />
  );
  if (directory.isPending) return openingHint;

  const pages = directory.data?.pages ?? [];
  const listing = pages[0]?.result;
  const model = listing?.ok ? listing.model : null;
  if (directory.isError || pages.some(({ result }) => !result.ok)) {
    if (directory.isFetching && !directory.isFetchedAfterMount)
      return openingHint;
    return createPortal(
      <ReadFailureCard
        onClose={props.onClosed}
        fallbackFocusId="automation-create-browse-directory"
        scrollLock={false}
      />,
      host,
    );
  }

  return createPortal(
    <SourceDirectoryDialog
      libraryName={props.libraryName}
      path={model?.path ?? pages[0]?.path ?? path}
      model={model}
      entries={pages.flatMap(({ result }) =>
        result.ok
          ? result.model.entries.filter((entry) => entry.isDirectory)
          : [],
      )}
      waiting={directory.isFetching || directory.isPlaceholderData}
      hasMore={directory.hasNextPage}
      onBrowse={setPath}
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
  entries,
  waiting,
  hasMore,
  onBrowse,
  onMore,
  onClosed,
  onChoose,
}: {
  readonly libraryName: string;
  readonly path: string;
  readonly model: StorageFilesModel | null;
  readonly entries: StorageFilesModel["entries"];
  readonly waiting: boolean;
  readonly hasMore: boolean;
  readonly onBrowse: (path: string) => void;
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
        <p className="mf-automation-create-hint">此目录没有可遍历的子目录。</p>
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

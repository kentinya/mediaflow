import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { fetchStorageFiles } from "../../../shared/api/library-browse-api";
import { readOpeningCard } from "../../../shared/ui/card-opening-read";
import type { StorageFilesModel } from "../../../entities/library/storage-files";
import { Button } from "../../../shared/ui/Button";
import { Icon } from "../../../shared/ui/Icons";
import { CardOpeningSurface } from "../../../shared/ui/CardOpening";
import type { CardOpeningViewPhase } from "../../../shared/ui/CardOpening";
import {
  ModalCardShell,
  useModalCardExit,
  WORKSPACE_CARD_EXIT_MS,
  useModalLayer,
} from "../../../shared/ui/modal-card";
import {
  automationOpeningUnauthorized,
  useAutomationQueryOpening,
  useAutomationUnauthorizedRecovery,
} from "./automation-opening";

interface Props {
  readonly host: HTMLDivElement;
  readonly token: string | null;
  readonly libraryId: string;
  readonly libraryName: string;
  readonly initialPath: string;
  readonly focusReturnId?: string;
  readonly onClosed: () => void;
  readonly onChoose: (path: string) => void;
}

export function AutomationSourceDirectoryCard(props: Props) {
  const { host, token, libraryId, initialPath, focusReturnId } = props;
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
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const pages = directory.data?.pages ?? [];
  const failedRead =
    directory.isError || pages.some(({ result }) => !result.ok);
  const unauthorized = automationOpeningUnauthorized([
    directory.error,
    ...pages.map((page) => page.result),
  ]);
  useAutomationUnauthorizedRecovery([
    directory.error,
    ...pages.map((page) => page.result),
  ]);
  const opening = useAutomationQueryOpening({
    subject: "automation:source-directory",
    ready: directory.data !== undefined && !failedRead,
    failed: failedRead,
    unauthorized,
  });
  if (
    opening.phase === "reading" ||
    (opening.phase === "failed" && unauthorized)
  )
    return null;

  const cancelOpening = () => opening.cancel();

  // A read that fails after the list has settled keeps the same card. The
  // initial opening keeps its shared compact stage before reporting failure.
  const phase: CardOpeningViewPhase | "ready" =
    opening.phase === "timeout"
      ? "timeout"
      : opening.phase === "failed" || (opening.phase === "ready" && failedRead)
        ? "failed"
        : opening.phase;
  const listing = pages[0]?.result;
  const model = listing?.ok ? listing.model : null;
  const entries = pages.flatMap(({ result }) =>
    result.ok ? result.model.entries.filter((entry) => entry.isDirectory) : [],
  );

  return createPortal(
    <SourceDirectoryDialog
      libraryName={props.libraryName}
      path={model?.path ?? pages[0]?.path ?? path}
      phase={phase}
      openingShown={opening.shown}
      model={model}
      entries={entries}
      waiting={
        phase === "ready" &&
        (directory.isFetching || directory.isPlaceholderData)
      }
      hasMore={directory.hasNextPage}
      focusReturnId={focusReturnId}
      onCancelOpening={cancelOpening}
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
  phase,
  openingShown,
  model,
  entries,
  waiting,
  hasMore,
  focusReturnId,
  onCancelOpening,
  onBrowse,
  onMore,
  onClosed,
  onChoose,
}: {
  readonly libraryName: string;
  readonly path: string;
  readonly phase: CardOpeningViewPhase | "ready";
  readonly openingShown: boolean;
  readonly model: StorageFilesModel | null;
  readonly entries: StorageFilesModel["entries"];
  readonly waiting: boolean;
  readonly hasMore: boolean;
  readonly focusReturnId: string | undefined;
  readonly onCancelOpening: () => void;
  readonly onBrowse: (path: string) => void;
  readonly onMore: () => void;
  readonly onClosed: () => void;
  readonly onChoose: (path: string) => void;
}) {
  const titleId = useId();
  const compactCloseRef = useRef<HTMLButtonElement | null>(null);
  const exit = useModalCardExit(WORKSPACE_CARD_EXIT_MS);
  const close = () => {
    onCancelOpening();
    exit.beginClose(onClosed);
  };
  const layer = useModalLayer({
    onEscape: close,
    escapeDisabled: () => exit.closing,
    scrollLock: false,
    invokerId: focusReturnId,
    fallbackFocusId: "automation-create-scope-mode",
  });
  useEffect(() => {
    layer.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [layer.layerRef]);
  useEffect(() => {
    if (phase === "ready") {
      const layerNode = layer.layerRef.current;
      if (layerNode !== null && !layerNode.contains(document.activeElement)) {
        layerNode
          .querySelector<HTMLElement>(".mf-modal-close")
          ?.focus({ preventScroll: true });
      }
      return;
    }
    layer.layerRef.current
      ?.querySelector<HTMLElement>(".mf-modal-close")
      ?.focus({ preventScroll: true });
  }, [layer.layerRef, phase]);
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
    onCancelOpening();
    onChoose(next);
    exit.beginClose(onClosed);
  };
  const compact = phase !== "ready";

  return (
    <ModalCardShell
      workspaceExit
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={phase === "loading" || waiting}
      title="选择来源子目录"
      titleId={titleId}
      description={compact ? null : libraryName}
      closeLabel="关闭目录选择"
      closeDisabled={exit.closing}
      keepCloseStyle
      onRequestClose={close}
      size="detail"
      cardClassName={[
        "mf-automation-source-directory-card",
        compact ? "mf-card-opening-compact" : "",
        phase === "failed" || phase === "timeout"
          ? "mf-card-opening-answered"
          : "",
        openingShown && phase === "ready" ? "mf-card-opening-handoff" : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      bodyClassName={[
        "mf-modal-body-scroll",
        "mf-automation-source-directory-body",
        compact ? "mf-card-opening-body" : "",
      ]
        .filter((value) => value !== "")
        .join(" ")}
      bodyLabel={compact ? undefined : "可选子目录"}
      footerClassName={
        compact ? undefined : "mf-automation-source-directory-footer"
      }
      footer={
        compact ? (
          <Button ref={compactCloseRef} type="button" onClick={close}>
            关闭
          </Button>
        ) : (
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
        )
      }
    >
      <CardOpeningSurface phase={phase} shown={openingShown}>
        {phase === "ready" ? (
          <DirectoryListing
            path={path}
            model={model}
            entries={entries}
            locked={locked}
            hasMore={hasMore}
            onBrowse={browse}
            onMore={onMore}
            onChoose={choose}
          />
        ) : null}
      </CardOpeningSurface>
    </ModalCardShell>
  );
}

function DirectoryListing({
  path,
  model,
  entries,
  locked,
  hasMore,
  onBrowse,
  onMore,
  onChoose,
}: {
  readonly path: string;
  readonly model: StorageFilesModel | null;
  readonly entries: StorageFilesModel["entries"];
  readonly locked: boolean;
  readonly hasMore: boolean;
  readonly onBrowse: (path: string) => void;
  readonly onMore: () => void;
  readonly onChoose: (path: string) => void;
}) {
  return (
    <>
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
            onClick={() => onBrowse(crumb.path)}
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
                    onClick={() => onBrowse(entry.path)}
                  >
                    进入
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    aria-disabled={locked || undefined}
                    onClick={() => onChoose(entry.path)}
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
    </>
  );
}

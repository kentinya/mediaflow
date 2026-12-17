import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  tmdbImageUrl,
  type ExploreMediaType,
  type ExploreWorkSummary,
} from "../../entities/explore/explore";
import { ExploreApiError } from "../../shared/api/explore-api";
import { useAuthToken } from "../../shared/api/auth-context";
import { useAuthorizedReadAuthorityRecovery } from "../../shared/auth/AuthorizedReadBoundary";
import { AuthStateBanner } from "../../shared/auth/AuthStateBanner";
import { Button } from "../../shared/ui/Button";
import {
  ModalCardShell,
  useModalCardExit,
  useModalLayer,
} from "../../shared/ui/modal-card";
import { useReadReveal } from "../../shared/ui/read-reveal";
import { exploreDetailQuery } from "./explore-query";
import { TMDB_LOGO_URL } from "../about/AboutAttribution";
import { EXPLORE_MEDIA_TYPE_LABELS } from "./explore-state";

import "./explore-detail-loading.css";

export interface ExploreDetailCardProps {
  readonly summary: ExploreWorkSummary | undefined;
  readonly mediaType: ExploreMediaType;
  readonly providerId: string;
  /** Leaving the detail search param after the coordinated exit finishes. */
  readonly onClose: () => void;
}

/**
 * One exact work detail on the list background (Slice 51 Task 51.1).
 *
 * Identity is Provider + media type + immutable ID — the card fetches its own
 * work and never matches by name. Card-side failure stays in the card: the
 * list behind remains readable and the same read can be retried in place.
 */
export function ExploreDetailCard({
  summary,
  mediaType,
  providerId,
  onClose,
}: ExploreDetailCardProps) {
  const exit = useModalCardExit();
  const requestClose = () => exit.beginClose(onClose);
  const layer = useModalLayer({
    onEscape: requestClose,
    fallbackFocusId: "explore-workspace",
  });
  const token = useAuthToken();
  const query = useQuery(exploreDetailQuery(token, mediaType, providerId));
  useAuthorizedReadAuthorityRecovery(query);

  const detail = query.data;
  const error = query.error instanceof ExploreApiError ? query.error : null;
  const showSkeleton = useReadReveal(query.isPending && query.isFetching);
  const work = detail ?? summary;
  const title = work?.title ?? "作品详情";
  const description = [
    work?.originalTitle !== work?.title ? work?.originalTitle : null,
    work?.year,
    work === undefined
      ? EXPLORE_MEDIA_TYPE_LABELS[mediaType]
      : `${EXPLORE_MEDIA_TYPE_LABELS[mediaType]} · TMDB`,
  ]
    .filter((value) => value != null)
    .join(" · ");

  let body;
  if (error !== null && detail === undefined) {
    body = (
      <div className="mf-explore-detail-error" role="alert">
        {error.kind === "unauthorized" ? (
          <AuthStateBanner
            variant="unauthorized"
            title="身份被拒绝"
            message={error.message}
          />
        ) : error.kind === "forbidden" ? (
          <AuthStateBanner
            variant="forbidden"
            title="没有读取权限"
            message={error.message}
          />
        ) : (
          <>
            <p className="mf-explore-detail-error-title">
              {error.kind === "not_found" ? "作品不存在" : "详情读取失败"}
            </p>
            <p>{error.message}</p>
            {error.nextAction !== null ? (
              <p className="mf-explore-detail-next-action">
                下一步:{error.nextAction}
              </p>
            ) : null}
            <div className="mf-actions">
              {error.kind === "not_found" ? null : (
                <Button
                  variant="secondary"
                  onClick={() => void query.refetch()}
                  disabled={query.isFetching}
                >
                  {query.isFetching ? "正在重试…" : "重试详情读取"}
                </Button>
              )}
              <Button variant="secondary" onClick={requestClose}>
                返回列表
              </Button>
            </div>
          </>
        )}
      </div>
    );
  } else if (query.isPending || detail !== undefined) {
    const posterPath = work?.posterPath ?? null;
    body = (
      <div className="mf-explore-detail-body">
        <div className="mf-explore-detail-art">
          {work !== undefined || showSkeleton ? (
            <DetailPoster
              key={posterPath}
              path={posterPath}
              title={work?.title ?? ""}
              rendition={
                mediaType === "movie" && posterPath !== summary?.posterPath
                  ? "w500"
                  : "w342"
              }
            />
          ) : null}
        </div>
        {detail === undefined ? (
          showSkeleton ? (
            <DetailSkeleton />
          ) : null
        ) : (
          <div className="mf-explore-detail-facts">
            <dl>
              <div>
                <dt>TMDB 评分</dt>
                <dd>
                  {detail.voteAverage !== null && detail.voteCount > 0
                    ? `${detail.voteAverage.toFixed(1)} / 10(共 ${detail.voteCount} 人评价)`
                    : "暂无评分"}
                </dd>
              </div>
              <div>
                <dt>类型</dt>
                <dd>
                  {detail.genres.length > 0
                    ? detail.genres.join(" / ")
                    : "缺项"}
                </dd>
              </div>
              <div>
                <dt>原名</dt>
                <dd>{detail.originalTitle ?? "缺项"}</dd>
              </div>
              <div>
                <dt>{mediaType === "movie" ? "上映日期" : "首播日期"}</dt>
                <dd>
                  {mediaType === "movie"
                    ? (detail.releaseDate ?? "缺项")
                    : (detail.firstAirDate ?? "缺项")}
                </dd>
              </div>
              {mediaType === "movie" ? (
                <div>
                  <dt>片长</dt>
                  <dd>
                    {detail.runtime !== null
                      ? `${detail.runtime} 分钟`
                      : "缺项"}
                  </dd>
                </div>
              ) : (
                <>
                  <div>
                    <dt>季数</dt>
                    <dd>
                      {detail.numberOfSeasons !== null
                        ? `${detail.numberOfSeasons} 季`
                        : "缺项"}
                    </dd>
                  </div>
                  <div>
                    <dt>集数</dt>
                    <dd>
                      {detail.numberOfEpisodes !== null
                        ? `${detail.numberOfEpisodes} 集`
                        : "缺项"}
                    </dd>
                  </div>
                </>
              )}
            </dl>
            <p className="mf-explore-detail-overview">
              {detail.overview ?? "数据源暂无简介。"}
            </p>
            <a
              className="mf-explore-detail-link"
              href={detail.externalUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              <img src={TMDB_LOGO_URL} alt="" aria-hidden="true" />
              <span>在 TMDB 查看</span>
              <span aria-hidden="true">↗</span>
            </a>
          </div>
        )}
      </div>
    );
  } else {
    body = null;
  }

  return (
    <ModalCardShell
      layerRef={layer.layerRef}
      closing={exit.closing}
      busy={query.isFetching}
      title={title}
      titleId="explore-detail-title"
      description={description}
      closeLabel="关闭作品详情"
      closeDisabled={exit.closing}
      onRequestClose={requestClose}
      size="detail"
      cardClassName="mf-explore-detail-card"
      bodyClassName="mf-explore-detail"
      bodyScroll
      layerBackground={
        <DetailBackdrop
          key={detail?.backdropPath ?? "none"}
          path={detail?.backdropPath ?? null}
        />
      }
    >
      {showSkeleton ? (
        <span className="mf-visually-hidden" role="status">
          正在读取作品详情…
        </span>
      ) : null}
      {body}
    </ModalCardShell>
  );
}

function DetailSkeleton() {
  return (
    <div className="mf-explore-detail-skeleton" aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </div>
  );
}

/**
 * The work's real backdrop (fixed w780) as one non-interactive decorative
 * layer behind the card; it never occupies a text row or changes the body's
 * starting position. Missing/failed art keeps the stable card surface while
 * poster, facts, external link and both close paths stay readable.
 */
function DetailBackdrop({ path }: { readonly path: string | null }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const url = tmdbImageUrl(path, "w780");
  return (
    <div
      className={`mf-explore-detail-backdrop${url === null || failed ? " is-empty" : ""}`}
      aria-hidden="true"
    >
      {url !== null && !failed ? (
        <img
          src={url}
          alt=""
          decoding="async"
          className={loaded ? "is-loaded" : undefined}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      ) : null}
    </div>
  );
}

function DetailPoster({
  path,
  title,
  rendition,
}: {
  readonly path: string | null;
  readonly title: string;
  readonly rendition: "w342" | "w500";
}) {
  const [failed, setFailed] = useState(false);
  const url = tmdbImageUrl(path, rendition);
  if (url === null || failed) {
    return (
      <span
        className="mf-explore-poster mf-explore-detail-poster-placeholder"
        aria-hidden="true"
      >
        {title.slice(0, 1)}
      </span>
    );
  }
  return (
    <img
      className="mf-explore-detail-poster"
      src={url}
      alt={`${title} 海报`}
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

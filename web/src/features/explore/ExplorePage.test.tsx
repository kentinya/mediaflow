import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import type { ExplorePageModel } from "../../entities/explore/explore";
import { authStore } from "../../shared/api/auth-store";
import {
  EXPLORE_PAGE_LIMIT,
  resetExploreContextOrder,
  retainExplorePage,
} from "./explore-query";
import { exploreResultNote } from "./explore-state";
import {
  EMPTY_EXPLORE_WINDOW,
  extendExploreWindow,
  windowItems,
} from "./explore-window";
import { renderApp } from "../../../tests/utils";
import {
  exploreBrowsePayload,
  exploreBrowsePage2Payload,
  exploreEmptyPagePayload,
  exploreOptionsPayload,
  exploreSearchPayload,
  exploreTvBrowsePayload,
  exploreTvOptionsPayload,
  exploreDetailPayload,
  exploreTvDetailPayload,
} from "../../../tests/fixtures";

const TOKEN = "explore-journey-token";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function providerEnvelope(code: string, status: number): Response {
  return jsonResponse(
    {
      error: {
        code,
        message: "上游细节不应外泄 details=secret-upstream",
        retryable: true,
        details: { nextAction: "Retry the same read" },
      },
    },
    status,
  );
}

interface BrowseBehavior {
  (url: string): Response | Promise<Response>;
}

/**
 * One collector over the real Explore read entries: every URL the page
 * actually requests is recorded, and each answer is steered by the mutable
 * behavior so a failure/recovery sequence happens through the same entry the
 * operator uses (the first-load error panel's own refresh control).
 *
 * The default browse/search answers echo exactly the conditions found in the
 * request URL — the way the real Python `applied` document behaves — so a test
 * can verify that the displayed conditions and the requested context really
 * match after mode round trips.
 */
function conditionsEchoedIn(url: string): Record<string, unknown> {
  const params = new URL(url, "http://explore.test").searchParams;
  const applied: Record<string, unknown> = {
    mediaType: params.get("mediaType") ?? "movie",
    page: Number(params.get("page") ?? "1"),
    sort: params.get("sort") ?? "popular",
  };
  for (const numeric of ["genreId", "year", "minRating", "minVotes"] as const) {
    const value = params.get(numeric);
    if (value !== null) applied[numeric] = Number(value);
  }
  const language = params.get("originalLanguage");
  if (language !== null) applied.originalLanguage = language;
  return applied;
}

function stubExploreFetch(): {
  urls: string[];
  count: (needle: string) => number;
  browse: BrowseBehavior | null;
  search: BrowseBehavior | null;
  detail: BrowseBehavior | null;
  options: BrowseBehavior | null;
  browseLater: BrowseBehavior | null;
} {
  const state = {
    browse: null as BrowseBehavior | null,
    search: null as BrowseBehavior | null,
    detail: null as BrowseBehavior | null,
    options: null as BrowseBehavior | null,
    browseLater: null as BrowseBehavior | null,
  };
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith("/api/explore/options")) {
        if (state.options !== null) return state.options(url);
        return jsonResponse(
          url.includes("mediaType=tv")
            ? exploreTvOptionsPayload
            : exploreOptionsPayload,
        );
      }
      if (url.startsWith("/api/explore/search")) {
        if (state.search !== null) return state.search(url);
        const params = new URL(url, "http://explore.test").searchParams;
        const mediaType = params.get("mediaType") ?? "movie";
        const base =
          mediaType === "tv" ? exploreTvBrowsePayload : exploreSearchPayload;
        return jsonResponse({
          ...base,
          applied: {
            mediaType,
            page: Number(params.get("page") ?? "1"),
            query: params.get("query") ?? "",
          },
        });
      }
      if (url.startsWith("/api/explore/browse")) {
        const behavior = state.browse ?? state.browseLater;
        if (behavior !== null) return behavior(url);
        const base = url.includes("mediaType=tv")
          ? exploreTvBrowsePayload
          : exploreBrowsePayload;
        return jsonResponse({
          ...base,
          applied: conditionsEchoedIn(url),
        });
      }
      if (/\/api\/explore\/(movie|tv)\/[1-9][0-9]*$/.test(url)) {
        if (state.detail !== null) return state.detail(url);
        if (url.includes("/tv/")) {
          return jsonResponse({
            ...exploreTvDetailPayload,
            providerId: "603",
            title: "同号剧集",
            externalUrl: "https://www.themoviedb.org/tv/603",
          });
        }
        return jsonResponse({
          ...exploreDetailPayload,
          providerId: "27205",
          title: "Inception",
          externalUrl: "https://www.themoviedb.org/movie/27205",
        });
      }
      return jsonResponse({ error: { code: "not_found" } }, 404);
    }),
  );
  return {
    urls,
    count: (needle: string) =>
      urls.filter((url) => url.includes(needle)).length,
    get browse() {
      return state.browse;
    },
    set browse(value: BrowseBehavior | null) {
      state.browse = value;
    },
    get search() {
      return state.search;
    },
    set search(value: BrowseBehavior | null) {
      state.search = value;
    },
    get detail() {
      return state.detail;
    },
    set detail(value: BrowseBehavior | null) {
      state.detail = value;
    },
    get options() {
      return state.options;
    },
    set options(value: BrowseBehavior | null) {
      state.options = value;
    },
    get browseLater() {
      return state.browseLater;
    },
    set browseLater(value: BrowseBehavior | null) {
      state.browseLater = value;
    },
  };
}

beforeEach(() => {
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetExploreContextOrder();
});

describe("Explore homepage journey", () => {
  it("lands on the defaulted browse context with honest card state", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    renderApp("/explore");

    expect(await screen.findByRole("region", { name: "探索" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "探索" })).toBeNull();
    const inception = await screen.findByRole("button", {
      name: "Inception (2019)",
    });
    expect(inception).toBeVisible();
    expect(document.querySelector(".mf-explore-poster-skeleton")).toBeNull();
    const unrated = screen.getByRole("button", { name: "未评分作品" });
    expect(within(unrated).getByText("暂无评分")).toBeVisible();
    // The unrated work never renders a fabricated score.
    expect(within(unrated).queryByLabelText(/^TMDB 评分/)).toBeNull();
    expect(screen.queryByText(/已应用:/)).toBeNull();
    expect(stub.count("/api/explore/browse?")).toBe(1);
    expect(stub.count("/api/explore/options?")).toBe(1);
  });

  it("shows only the poster skeletons for a slow first read, then immediately shows the results", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stub.browse = () => pending;
    renderApp("/explore");
    expect(document.querySelector(".mf-explore-poster-skeleton")).toBeNull();

    const status = await screen.findByText("正在读取作品列表...");
    expect(status).toHaveClass("mf-visually-hidden");
    expect(status).toHaveAttribute("role", "status");
    expect(
      document.querySelectorAll(".mf-explore-poster-skeleton"),
    ).toHaveLength(20);

    finish(jsonResponse(exploreBrowsePayload));
    expect(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    expect(document.querySelector(".mf-explore-poster-skeleton")).toBeNull();
    expect(screen.queryByText("正在读取作品列表...")).toBeNull();
  });

  it.each(["quick", "slow"])(
    "handles a %s filter read and gives a cached filter switch the quick arrival",
    async (speed) => {
      authStore.setToken(TOKEN);
      const stub = stubExploreFetch();
      renderApp("/explore");
      const movie = await screen.findByRole("button", {
        name: "Inception (2019)",
      });
      expect(movie).toBeVisible();

      let finish!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      stub.browse = () => pending;
      const movieType = screen.getByRole("button", { name: "电影" });
      const tvType = screen.getByRole("button", { name: "剧集" });
      fireEvent.click(tvType);
      expect(
        document.querySelector(".mf-explore-poster-skeleton"),
      ).not.toBeNull();
      expect(movie).not.toBeInTheDocument();
      expect(
        document.querySelector(".mf-explore-skeleton-sweeping"),
      ).toBeNull();
      if (speed === "slow") {
        await screen.findByText("正在读取作品列表...");
        expect(
          document.querySelector(".mf-explore-skeleton-sweeping"),
        ).not.toBeNull();
      }

      finish(jsonResponse(exploreTvBrowsePayload));
      const tv = await screen.findByRole("button", { name: "同号剧集 (2019)" });
      expect(tv).toBeEnabled();
      expect(document.querySelector(".mf-explore-poster-skeleton")).toBeNull();
      expect(Boolean(tv.closest(".mf-explore-results-arriving"))).toBe(
        speed === "quick",
      );

      fireEvent.click(movieType);
      expect(
        await screen.findByRole("button", { name: "Inception (2019)" }),
      ).toBeEnabled();
      fireEvent.click(tvType);
      const cached = await screen.findByRole("button", {
        name: "同号剧集 (2019)",
      });
      expect(cached.closest(".mf-explore-results-arriving")).not.toBeNull();
      expect(document.querySelector(".mf-explore-poster-skeleton")).toBeNull();
      expect(stub.count("explore/browse?mediaType=tv")).toBe(1);
    },
  );

  it("does not show the sign-in banner while restoring the session on Explore", async () => {
    const stub = stubExploreFetch();
    // Leave the real auth-status read pending until the Explore route is mounted.
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const fetchOther = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === "/api/auth/status"
          ? pending
          : fetchOther(input, init),
      ),
    );
    authStore.beginSessionRestore();
    renderApp("/explore");
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith("/api/auth/status", expect.anything()),
    );
    expect(screen.queryByRole("link", { name: "Go to sign in" })).toBeNull();
    expect(stub.count("/api/explore/browse?")).toBe(0);

    finish(
      jsonResponse({
        authenticated: true,
        firstAdministratorRequired: false,
        configurationRequired: false,
        account: {
          principalId: "explore-reader",
          accountId: "explore-reader",
          username: "reader",
          roles: ["viewer"],
          permissions: ["read"],
        },
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "Go to sign in" })).toBeNull();
  });

  it("round-trips an explicit search mode without refetching browse", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    await user.type(screen.getByLabelText("作品名搜索"), "matrix");
    await user.click(screen.getByRole("button", { name: "搜索" }));

    expect(await screen.findByText(/搜索模式/)).toBeVisible();
    expect(
      await screen.findByRole("button", { name: "The Matrix (1999)" }),
    ).toBeVisible();
    expect(stub.count("explore/search?mediaType=movie&query=matrix")).toBe(1);
    const browseCallsAfterSearch = stub.count("/api/explore/browse?");
    expect(browseCallsAfterSearch).toBe(1);

    await user.click(screen.getByRole("button", { name: "退出搜索" }));

    expect(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    expect(screen.queryByText(/搜索模式/)).toBeNull();
    // The browse context returns from its own bounded cache, not a new read.
    expect(stub.count("/api/explore/browse?")).toBe(browseCallsAfterSearch);
  });

  it("isolates the TV type in its own context", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    await user.click(screen.getByRole("button", { name: "剧集" }));

    expect(
      await screen.findByRole("button", { name: "同号剧集 (2019)" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Inception (2019)" }),
    ).toBeNull();
    expect(stub.count("explore/browse?mediaType=tv")).toBe(1);
    // The catalog for the new type arrives for it, not for the old one.
    const genreGroup = await screen.findByRole("group", { name: "题材" });
    expect(
      within(genreGroup).getByRole("button", { name: "动作与冒险" }),
    ).toBeVisible();
  });

  it("applies the language pills and single rating slider through the real query", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    renderApp("/explore");
    const group = await screen.findByRole("group", { name: "原始语言" });
    const english = await within(group).findByRole("button", { name: "英语" });
    await user.click(english);
    expect(english).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(stub.count("originalLanguage=en")).toBe(1));
    await user.click(english);
    expect(english).toHaveAttribute("aria-pressed", "false");
    const slider = screen.getByRole("slider", { name: "最低评分" });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "7" } });
    expect(slider).toHaveAttribute("aria-valuetext", "7 分以上");
    expect(stub.count("minRating=")).toBe(0);
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(stub.count("minRating=7")).toBe(1));
    fireEvent.change(slider, { target: { value: "0" } });
    expect(slider).toHaveAttribute("aria-valuetext", "全部");
    expect(stub.count("year=")).toBe(0);
    expect(stub.count("minVotes=")).toBe(0);
    expect(screen.queryByLabelText("最低评分人数")).toBeNull();
    expect(screen.queryByRole("button", { name: "更多筛选" })).toBeNull();
    expect(screen.queryByRole("button", { name: "应用筛选" })).toBeNull();
  });

  it("separates an honest empty result from any failure", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    stub.browseLater = () => jsonResponse(exploreEmptyPagePayload);
    renderApp("/explore");

    expect(await screen.findByText("没有符合条件的作品")).toBeVisible();
    // A true empty set still has one page: forward paging is honestly closed.
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
    expect(screen.queryByText("探索读取失败")).toBeNull();
  });

  it("shows an honest empty search inside the same journey", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    stub.search = () =>
      jsonResponse({
        ...exploreEmptyPagePayload,
        applied: { mediaType: "movie", page: 1, query: "不存在的影片" },
      });
    const user = userEvent.setup();
    renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    await user.type(screen.getByLabelText("作品名搜索"), "不存在的影片");
    await user.click(screen.getByRole("button", { name: "搜索" }));

    expect(await screen.findByText(/数据源没有匹配该作品名/)).toBeVisible();
    expect(stub.count("explore/search?")).toBe(1);
  });

  it("recovers a first-load provider failure through its own refresh", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    stub.browse = () => providerEnvelope("provider_unavailable", 502);
    const user = userEvent.setup();
    renderApp("/explore");

    const failed = await screen.findByText("探索读取失败");
    expect(failed).toBeVisible();
    expect(screen.getByText(/稍后可重试同一页/)).toBeVisible();
    expect(screen.queryByText(/Retry the same read/)).toBeNull();
    expect(screen.getByText(/没有产生任何媒体或任务效果/)).toBeVisible();
    // A provider family failure never clears the working authority.
    expect(authStore.getToken()).toBe(TOKEN);
    expect(screen.queryByText("身份被拒绝")).toBeNull();

    // Same entry, now answering with the real page: retry reaches the live read.
    stub.browse = null;
    await user.click(screen.getByRole("button", { name: "刷新" }));

    expect(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    expect(stub.count("/api/explore/browse?")).toBeGreaterThanOrEqual(2);
  });

  it("keeps an upstream credential rejection separate from the principal", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    stub.browse = () => providerEnvelope("provider_authentication_failed", 401);
    renderApp("/explore");

    expect(await screen.findByText("探索读取失败")).toBeVisible();
    expect(screen.queryByText("身份被拒绝")).toBeNull();
    // The valid API principal survives an upstream TMDB credential problem.
    expect(authStore.getToken()).toBe(TOKEN);
    expect(stub.count("explore/browse?")).toBe(1);
  });

  it("promotes this API's own 401 to the rejected authority state", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    stub.browse = () => providerEnvelope("unauthorized", 401);
    renderApp("/explore");

    expect(await screen.findByText("身份被拒绝")).toBeVisible();
    await waitFor(() => expect(authStore.getToken()).toBeNull());
    expect(authStore.isRejected()).toBe(true);
    expect(stub.count("explore/browse?")).toBe(1);
  });

  it("opens the detail card from one work and closes every declared path", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    const { router } = renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    // Path 1: close button.
    await user.click(screen.getByRole("button", { name: "Inception (2019)" }));
    expect(await screen.findByRole("dialog")).toBeVisible();
    expect(stub.count("/api/explore/movie/27205")).toBe(1);
    expect(router.state.location.search.detail).toBe("movie-27205");
    expect(
      await screen.findByRole("heading", { name: "Inception" }),
    ).toBeVisible();
    expect(await screen.findByText("136 分钟")).toBeVisible();
    expect(document.querySelector(".mf-explore-detail-skeleton")).toBeNull();
    await user.click(screen.getByRole("button", { name: "关闭作品详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.search.detail).toBeUndefined();

    // Path 2: Escape asks the owner to close.
    await user.click(screen.getByRole("button", { name: "Inception (2019)" }));
    const cached = await screen.findByRole("dialog");
    expect(within(cached).getByText("136 分钟")).toBeVisible();
    expect(cached.querySelector(".mf-explore-detail-skeleton")).toBeNull();
    expect(stub.count("/api/explore/movie/27205")).toBe(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Path 3: browser Back through the router's own history.
    await user.click(screen.getByRole("button", { name: "Inception (2019)" }));
    await screen.findByRole("dialog");
    router.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("retains successful cards and retries the failed next batch alone", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    let fail = true;
    stub.browse = (url) =>
      url.includes("page=2")
        ? fail
          ? providerEnvelope("provider_unavailable", 502)
          : jsonResponse(exploreBrowsePage2Payload)
        : jsonResponse(exploreBrowsePayload);
    renderApp("/explore");
    const first = await screen.findByRole("button", {
      name: "Inception (2019)",
    });
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    const retry = await screen.findByRole("button", { name: "重试加载" });
    expect(first).toBeVisible();
    expect(stub.count("page=2")).toBe(1);
    fail = false;
    await user.click(retry);
    await screen.findByText("已浏览全部 4 个结果。");
    expect(first).toBeVisible();
    expect(stub.count("page=2")).toBe(2);
    expect(stub.count("page=1")).toBe(1);
  });

  it("restores the browse anchor after a search-mode type switch", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    // Browse anchor: movie + genre 动作 (after the catalog arrives).
    const genreGroup = await screen.findByRole("group", { name: "题材" });
    await user.click(within(genreGroup).getByRole("button", { name: "动作" }));
    await waitFor(() => expect(stub.count("genreId=28")).toBeGreaterThan(0));
    const browseCalls = stub.count("/api/explore/browse?");

    // Enter search, then switch the search's own type to TV.
    await user.type(screen.getByLabelText("作品名搜索"), "matrix");
    await user.click(screen.getByRole("button", { name: "搜索" }));
    expect(
      await screen.findByRole("button", { name: "The Matrix (1999)" }),
    ).toBeVisible();
    expect(screen.getByText(/搜索模式.*matrix/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "剧集" }));
    expect(
      await screen.findByRole("button", { name: "同号剧集 (2019)" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "剧集" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // The browse conditions were never edited by the search-mode switch.
    expect(screen.queryByRole("group", { name: "题材" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "退出搜索" }));

    // Exit restores the exact browse anchor: type, genre, context works.
    expect(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    expect(
      within(screen.getByRole("group", { name: "题材" })).getByRole("button", {
        name: "动作",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/搜索模式/)).toBeNull();
    expect(document.querySelector(".mf-explore-results-arriving")).toBeNull();
    // The anchor context comes from its own bounded cache, not a new read.
    expect(stub.count("/api/explore/browse?")).toBe(browseCalls);
    expect(stub.count("explore/browse?mediaType=tv")).toBe(0);
  });

  it("only shows static placeholders for a slow new catalog and uses cached options on return", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    const renderedLoadingChips: Element[] = [];
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node instanceof Element) {
            if (node.matches(".mf-explore-filter-placeholder"))
              renderedLoadingChips.push(node);
            renderedLoadingChips.push(
              ...node.querySelectorAll(".mf-explore-filter-placeholder"),
            );
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      renderApp("/explore");
      expect(
        await screen.findByRole("button", { name: /^动作$/ }),
      ).toBeEnabled();
      expect(renderedLoadingChips).toEqual([]);
    } finally {
      observer.disconnect();
    }

    let finish!: (response: Response) => void;
    const slowCatalog = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stub.options = () => slowCatalog;
    await user.click(screen.getByRole("button", { name: "剧集" }));
    expect(
      await screen.findByRole("button", { name: "同号剧集 (2019)" }),
    ).toBeVisible();
    const groups = ["题材", "原始语言"].map((name) =>
      screen.getByRole("group", { name }),
    );
    for (const group of groups) {
      expect(group).toHaveClass("mf-explore-catalog-chips");
      expect(group.querySelector(".mf-explore-filter-placeholder")).toBeNull();
    }
    const status = await screen.findByText("正在读取筛选选项", { exact: true });
    expect(status).toHaveClass("mf-visually-hidden");
    for (const group of groups) {
      expect(group).toHaveAttribute("aria-busy", "true");
      expect(
        group.querySelectorAll(".mf-explore-filter-placeholder"),
      ).toHaveLength(4);
      expect(within(group).queryByRole("button")).toBeNull();
    }
    expect(screen.queryByText(/读取中|正在读取语言/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "电影" }));
    expect(await screen.findByRole("button", { name: /^动作$/ })).toBeEnabled();
    expect(document.querySelector(".mf-explore-filter-placeholder")).toBeNull();
    expect(screen.getByRole("group", { name: "题材" })).toBe(groups[0]);
    expect(screen.getByRole("group", { name: "原始语言" })).toBe(groups[1]);
    expect(stub.count("explore/options?mediaType=movie")).toBe(1);
    await act(async () => {
      finish(jsonResponse(exploreTvOptionsPayload));
    });
    expect(screen.queryByRole("button", { name: "动作与冒险" })).toBeNull();
  });

  it("keeps a failed filter catalog visible and recoverable beside the list", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    stub.options = () => providerEnvelope("provider_unavailable", 502);
    const user = userEvent.setup();
    renderApp("/explore");

    // The successful work list stays readable while the catalog fails.
    expect(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("筛选选项读取失败")).toBeVisible();
    expect(within(alert).getByText(/数据源暂时不可用/)).toBeVisible();
    expect(
      within(alert).getByRole("button", { name: "重新读取筛选选项" }),
    ).toBeVisible();
    // Not treated as a legitimate empty catalog: the genre row states the
    // failure and stays disabled instead of silently offering nothing.
    const genreGroup = screen.getByRole("group", { name: "题材" });
    expect(
      within(genreGroup).getByRole("button", {
        name: "筛选选项读取失败",
      }),
    ).toBeDisabled();
    // An upstream/provider family failure keeps this deployment's identity.
    expect(authStore.getToken()).toBe(TOKEN);
    expect(screen.queryByText("身份被拒绝")).toBeNull();

    const browseCalls = stub.count("/api/explore/browse?");
    let finish!: (response: Response) => void;
    const retry = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    stub.options = () => retry;
    await user.click(screen.getByRole("button", { name: "重新读取筛选选项" }));

    // The recovery re-reads only the current type's catalog.
    expect(
      await screen.findByText("正在读取筛选选项", { exact: true }),
    ).toHaveClass("mf-visually-hidden");
    expect(
      screen.getByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    finish(jsonResponse(exploreOptionsPayload));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    const recoveredGenre = await screen.findByRole("button", { name: "动作" });
    expect(recoveredGenre).toBeEnabled();
    expect(stub.count("/api/explore/browse?")).toBe(browseCalls);
    // Real catalog options are back and legal to apply.
    await user.click(recoveredGenre);
    await waitFor(() => expect(stub.count("genreId=28")).toBeGreaterThan(0));
  });

  it("shows the TV backdrop and episode counts with honest fallbacks", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    const { router, queryClient } = renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    await user.click(screen.getByRole("button", { name: "剧集" }));
    await user.click(screen.getByRole("button", { name: "同号剧集 (2019)" }));
    let dialog = await screen.findByRole("dialog");
    // The real backdrop is the card's decorative layer at the fixed w780
    // rendition, not a 16:9 row inside the scrolling body.
    const backdrop = dialog.querySelector<HTMLImageElement>(
      ".mf-explore-detail-backdrop img",
    );
    expect(backdrop).not.toBeNull();
    expect(backdrop).toHaveAttribute("src", expect.stringMatching(/\/w780\//));
    expect(backdrop?.closest(".mf-modal-body")).toBeNull();
    expect(
      dialog
        .querySelector(".mf-explore-detail-backdrop")
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
    // Season and total-episode counts of this exact show.
    expect(within(dialog).getByText("4 季")).toBeVisible();
    expect(within(dialog).getByText("42 集")).toBeVisible();
    // The card's only attribution tail is its one exact-work TMDB action.
    expect(
      within(dialog).getByRole("link", { name: "在 TMDB 查看" }),
    ).toHaveAttribute("href", "https://www.themoviedb.org/tv/603");

    // A broken backdrop image drops out while every fact stays readable and
    // the stable layer itself (not a page-sized hole) remains.
    if (backdrop === null) throw new Error("backdrop image missing");
    fireEvent.error(backdrop);
    await waitFor(() =>
      expect(
        dialog.querySelector(".mf-explore-detail-backdrop img"),
      ).toBeNull(),
    );
    expect(
      dialog.querySelector(".mf-explore-detail-backdrop.is-empty"),
    ).not.toBeNull();
    expect(within(dialog).getByText("42 集")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "关闭作品详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A TV detail without the episode count shows the honest missing value
    // (the second exact read is a fresh detail, not the retained first one).
    queryClient.removeQueries({ queryKey: ["explore", "detail"] });
    stub.detail = () =>
      jsonResponse({
        ...exploreTvDetailPayload,
        providerId: "603",
        numberOfEpisodes: null,
        title: "同号剧集",
        externalUrl: "https://www.themoviedb.org/tv/603",
      });
    await user.click(screen.getByRole("button", { name: "同号剧集 (2019)" }));
    dialog = await screen.findByRole("dialog");
    const episodesRow = within(dialog).getByText("集数").parentElement;
    expect(episodesRow).not.toBeNull();
    expect(within(episodesRow as HTMLElement).getByText("缺项")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // A movie detail carries no season/episode rows at all.
    stub.detail = null;
    await user.click(screen.getByRole("button", { name: "剧集" }));
    await user.click(screen.getByRole("button", { name: "电影" }));
    await user.click(screen.getByRole("button", { name: "Inception (2019)" }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText("集数")).toBeNull();
    expect(within(dialog).queryByText("季数")).toBeNull();
    expect(within(dialog).getByText("136 分钟")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.state.location.search.detail).toBeUndefined();
  });

  it("keeps the detail tail to one compact exact-work TMDB action", async () => {
    authStore.setToken(TOKEN);
    stubExploreFetch();
    const user = userEvent.setup();
    renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    // No full attribution strip repeats at the bottom of the ordinary list.
    expect(screen.queryByRole("region", { name: "数据来源与署名" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Inception (2019)" }));
    const dialog = await screen.findByRole("dialog");
    const link = within(dialog).getByRole("link", { name: "在 TMDB 查看" });
    expect(link).toHaveAttribute(
      "href",
      "https://www.themoviedb.org/movie/27205",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer noopener");
    expect(link.querySelector("img")).toHaveAttribute(
      "src",
      expect.stringContaining("tmdb-logo.svg"),
    );
    // The old repeated Chinese explanation and English notice are gone from
    // this tail; the single exact-work action is the last visible control.
    expect(
      within(dialog).queryByText(
        "This product uses the TMDB API but is not endorsed or certified by TMDB.",
      ),
    ).toBeNull();
    expect(
      within(dialog).queryByText(/信息来自 TMDB,与本地媒体库无关/),
    ).toBeNull();
    link.focus();
    expect(link).toHaveFocus();
  });

  it("shows the clicked summary during a cold detail read and swaps only the facts", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    let resolveDetail!: (response: Response) => void;
    const reply = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    stub.detail = () => reply;
    const user = userEvent.setup();
    renderApp("/explore");

    await user.click(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Inception" });
    const poster = within(dialog).getByRole("img", { name: "Inception 海报" });
    expect(poster).toHaveAttribute(
      "src",
      "https://image.tmdb.org/t/p/w342/poster-27205.jpg",
    );
    expect(dialog.querySelector(".mf-explore-detail-skeleton")).toBeNull();
    expect(
      within(dialog).queryByText("正在读取准确作品信息", { exact: false }),
    ).toBeNull();

    await waitFor(() => {
      expect(
        dialog.querySelector(".mf-explore-detail-skeleton"),
      ).toBeInTheDocument();
    });
    expect(within(dialog).getByRole("status")).toHaveClass(
      "mf-visually-hidden",
    );
    expect(within(dialog).queryByText("136 分钟")).toBeNull();

    resolveDetail(
      jsonResponse({
        ...exploreDetailPayload,
        providerId: "27205",
        title: "Inception",
        posterPath: "/poster-27205.jpg",
        externalUrl: "https://www.themoviedb.org/movie/27205",
      }),
    );
    expect(await within(dialog).findByText("136 分钟")).toBeVisible();
    expect(dialog.querySelector(".mf-explore-detail-skeleton")).toBeNull();
    expect(within(dialog).getByRole("img", { name: "Inception 海报" })).toBe(
      poster,
    );
  });

  it("closes a direct detail deep link back to the labelled workspace", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    let resolveDetail!: (response: Response) => void;
    const reply = new Promise<Response>((resolve) => {
      resolveDetail = resolve;
    });
    stub.detail = () => reply;
    const user = userEvent.setup();
    const { router } = renderApp("/explore?detail=movie-9999");

    const dialog = await screen.findByRole("dialog", { name: "作品详情" });
    expect(within(dialog).queryByRole("img", { name: /海报/ })).toBeNull();
    resolveDetail(
      jsonResponse({
        ...exploreDetailPayload,
        providerId: "9999",
        externalUrl: "https://www.themoviedb.org/movie/9999",
      }),
    );
    expect(
      await within(dialog).findByRole("heading", { name: "The Matrix" }),
    ).toBeVisible();
    expect(stub.count("/api/explore/movie/9999")).toBe(1);
    await user.click(screen.getByRole("button", { name: "关闭作品详情" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // No list poster was the invoker and the old page-title fallback is gone;
    // the labelled workspace receives focus without scrolling the list away.
    expect(screen.getByRole("region", { name: "探索" })).toHaveFocus();
    expect(router.state.location.search.detail).toBeUndefined();
  });

  it("keeps a detail read failure in the card and retries the exact work", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    stub.detail = () => providerEnvelope("provider_unavailable", 502);
    const user = userEvent.setup();
    renderApp("/explore");
    await screen.findByRole("button", { name: "Inception (2019)" });

    await user.click(screen.getByRole("button", { name: "Inception (2019)" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("详情读取失败")).toBeVisible();
    // The list behind stays readable and the failure names its own recovery.
    expect(
      screen.getByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    expect(stub.count("/api/explore/movie/27205")).toBe(1);

    stub.detail = null;
    await user.click(
      within(dialog).getByRole("button", { name: "重试详情读取" }),
    );
    expect(
      await within(dialog).findByRole("heading", { name: "Inception" }),
    ).toBeVisible();
    expect(within(dialog).getByText("136 分钟")).toBeVisible();
    expect(stub.count("/api/explore/movie/27205")).toBe(2);
  });

  it("keeps focus and accepted works when a delayed batch lands, then restores search", async () => {
    authStore.setToken(TOKEN);
    const stub = stubExploreFetch();
    const user = userEvent.setup();
    let finish: (response: Response) => void = () => {
      throw new Error("Missing read");
    };
    stub.browse = (url) =>
      url.includes("page=2")
        ? new Promise<Response>((resolve) => {
            finish = resolve;
          })
        : jsonResponse(exploreBrowsePayload);
    renderApp("/explore");
    const first = await screen.findByRole("button", {
      name: "Inception (2019)",
    });
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    await screen.findByText("正在加载更多作品…");
    expect(first).toBeVisible();
    const search = screen.getByLabelText("作品名搜索");
    await user.type(search, "matrix");
    finish(jsonResponse(exploreBrowsePage2Payload));
    await screen.findByText("已浏览全部 4 个结果。");
    expect(search).toHaveFocus();
    expect(first).toBeVisible();
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "The Matrix (1999)" });
    await user.click(screen.getByRole("button", { name: "退出搜索" }));
    await screen.findByText("已浏览全部 4 个结果。");
    expect(first.isConnected).toBe(false);
    expect(
      await screen.findByRole("button", { name: "Inception (2019)" }),
    ).toBeVisible();
    expect(search).toHaveFocus();
    expect(stub.count("explore/browse?")).toBe(2);
  });
});

describe("bounded Explore window", () => {
  it("keeps four contiguous batches and permits reading back into evicted history", () => {
    const batch = (page: number): ExplorePageModel => ({
      ...(exploreBrowsePayload as unknown as ExplorePageModel),
      page,
      items: (exploreBrowsePayload as unknown as ExplorePageModel).items.map(
        (item, index) => ({
          ...item,
          providerId: String(page * 10 + index),
        }),
      ),
    });
    let current = EMPTY_EXPLORE_WINDOW;
    for (let page = 1; page <= 22; page++)
      current = extendExploreWindow(current, batch(page));
    expect(current.pages.map((page) => page.page)).toEqual([19, 20, 21, 22]);
    current = extendExploreWindow(current, batch(18));
    expect(current.pages.map((page) => page.page)).toEqual([18, 19, 20, 21]);
    current = extendExploreWindow(current, { ...batch(18), page: 17 });
    expect(current.paused).toBe("earlier");
    expect(windowItems(current.pages)).toHaveLength(batch(18).items.length * 3);
  });

  it("keeps empty, beyond-range, end and service-window notes honest", () => {
    const base: ExplorePageModel = {
      provider: "tmdb",
      mediaType: "movie",
      page: 1,
      totalPages: 3,
      totalResults: 42,
      hasMore: true,
      pageLimit: 500,
      applied: { mediaType: "movie", page: 1, sort: "popular" },
      items: [],
    };
    // A rendered amount of items decides the phase: no fake empties.
    expect(exploreResultNote(undefined, 0, 1)).toBeNull();
    expect(exploreResultNote({ ...base, totalResults: 0 }, 0, 1)).toEqual({
      kind: "empty",
    });
    expect(exploreResultNote(base, 0, 4)).toEqual({
      kind: "beyond-range",
      page: 4,
      totalResults: 42,
    });
    expect(exploreResultNote({ ...base, hasMore: false }, 20, 3)).toEqual({
      kind: "end",
      totalResults: 42,
    });
    // The service window is labelled without claiming it is the whole set.
    expect(
      exploreResultNote(
        { ...base, totalPages: 900, hasMore: false, page: 500 },
        20,
        500,
      ),
    ).toEqual({ kind: "page-limit", totalResults: 42, pageLimit: 500 });
  });

  it("evicts the least recently used list page beyond the bounded cache", () => {
    const client = new QueryClient();
    const context = "browse|movie|popular|-|-|-|-|-";
    for (let page = 1; page <= EXPLORE_PAGE_LIMIT + 1; page += 1) {
      client.setQueryData(["explore", context, "page", page], { page });
      retainExplorePage(client, context, page);
    }
    // Exactly the cap survives; the oldest page is re-readable on demand.
    expect(
      client.getQueryData(["explore", context, "page", 1]),
    ).toBeUndefined();
    expect(client.getQueryData(["explore", context, "page", 2])).toBeDefined();
    expect(
      client.getQueryData(["explore", context, "page", EXPLORE_PAGE_LIMIT + 1]),
    ).toBeDefined();

    // Re-visiting page 2 refreshes it, so page 3 becomes the victim next.
    retainExplorePage(client, context, 2);
    client.setQueryData(["explore", context, "page", 18], { page: 18 });
    retainExplorePage(client, context, 18);
    expect(
      client.getQueryData(["explore", context, "page", 3]),
    ).toBeUndefined();
    expect(client.getQueryData(["explore", context, "page", 2])).toBeDefined();
  });
});

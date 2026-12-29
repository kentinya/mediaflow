import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

/**
 * MediaLibrary read-only browser proof for Slice 38 (RO-1/RO-3/RO-7).
 *
 * Runs against the built V2 artifact plus the local fake API only. Every token
 * below is a throwaway non-secret value; no production service, credential,
 * user media or Storage is involved. The specs prove the promised journey:
 * separate routes, live MediaLibrary browsing, exact whitespace identity,
 * independent pagination/cache authority, honest failure/recovery states and
 * a strictly read-only page with no statistics, thumbnails or organize
 * controls.
 */

const VIEWER_TOKEN = "e2e-viewer-token";
const LIMITED_TOKEN = "e2e-limited-token";

function apiRequestsOf(page: Page): Array<{ url: string; method: string }> {
  const seen: Array<{ url: string; method: string }> = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/")
    ) {
      seen.push({ url: request.url(), method: request.method() });
    }
  });
  return seen;
}

async function connectAs(page: Page, token = VIEWER_TOKEN): Promise<void> {
  await submitSignIn(page, accountForToken(token));
}

async function openMediaLibrary(
  page: Page,
  search = "",
  token = VIEWER_TOKEN,
): Promise<void> {
  await page.goto("/medialib/files" + search);
  await connectAs(page, token);
  await expect(
    page.getByRole("heading", { name: "媒体库", exact: true }),
  ).toBeVisible();
}

test("both new routes are distinct, sidebar-owned and reach live files", async ({
  page,
}) => {
  const requests = apiRequestsOf(page);
  await page.goto("/");
  await connectAs(page);
  await page.getByRole("link", { name: "Library" }).click();

  // The address records the library actually being browsed, at its root, so
  // the live read is recoverable rather than an anonymous page.
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=movies$/);
  await expect(
    page.getByRole("heading", { name: "媒体库", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("浏览媒体库中已整理的文件。")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Library", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  // Cards carry identity only; the selected context carries state and root.
  const summary = page.locator(".mf-library-root-summary");
  await expect(summary.getByText("路径", { exact: true })).toBeVisible();
  await expect(summary.getByText("/Movies", { exact: true })).toBeVisible();
  await expect(summary.getByText("状态", { exact: true })).toBeVisible();
  await expect(summary.getByText("已启用", { exact: true })).toBeVisible();
  await expect(summary.getByText("/TV Shows", { exact: true })).toHaveCount(0);
  await expect(page.getByText("存储: 115 Storage")).toHaveCount(0);
  await expect(page.getByText("存储: Quark Storage")).toHaveCount(0);
  // The MediaLibrary read is live Storage: never FileIndex-derived.
  expect(
    requests.every(
      (request) =>
        request.method === "GET" && !request.url.includes("file-index"),
    ),
  ).toBe(true);
  expect(
    requests.some((request) => request.url.includes("/api/media-libraries")),
  ).toBe(true);

  // 文件 is the separate ResourceLibrary Files page.
  await page.getByRole("link", { name: "Files" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files$/);
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Files", exact: true }),
  ).toHaveAttribute("aria-current", "page");
});

test("MediaLibrary sidebar entry waits for both first reads and uses each response once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await connectAs(page);
  const explore = page.getByRole("region", { name: "探索" });
  await expect(explore).toBeVisible();
  const requests = apiRequestsOf(page);
  let releaseLibraries!: () => void;
  let releaseFiles!: () => void;
  const waitForLibraries = new Promise<void>((resolve) => {
    releaseLibraries = resolve;
  });
  const waitForFiles = new Promise<void>((resolve) => {
    releaseFiles = resolve;
  });
  await page.route(
    "**/api/media-libraries",
    async (route) => {
      await waitForLibraries;
      await route.continue();
    },
    { times: 1 },
  );
  await page.route(
    "**/api/media-libraries/movies/files",
    async (route) => {
      await waitForFiles;
      await route.continue();
    },
    { times: 1 },
  );
  const readsOf = (path: string) =>
    requests.filter(({ url }) => {
      const read = new URL(url);
      return read.pathname === path && !read.searchParams.has("cursor");
    }).length;
  const line = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
  const heading = page.getByRole("heading", { name: "媒体库", exact: true });
  const row = page.getByRole("row", { name: "文件条目 Breaking Bad" });
  try {
    await page.getByRole("button", { name: "打开菜单" }).click();
    await page.getByRole("link", { name: "Library", exact: true }).click();
    await expect(line).toBeVisible();
    await expect(explore).toBeVisible();
    await expect(heading).toHaveCount(0);
    expect(readsOf("/api/media-libraries/movies/files")).toBe(0);

    releaseLibraries();
    await expect
      .poll(() => readsOf("/api/media-libraries/movies/files"))
      .toBe(1);
    await expect(line).toBeVisible();
    await expect(explore).toBeVisible();
    await expect(heading).toHaveCount(0);

    releaseFiles();
    await expect(heading).toBeVisible();
    await expect(row).toBeVisible();
    await expect(line).toHaveCount(0);
    await expect(page.getByRole("button", { name: "打开菜单" })).toBeVisible();
    expect(readsOf("/api/media-libraries")).toBe(1);
    expect(readsOf("/api/media-libraries/movies/files")).toBe(1);
  } finally {
    releaseLibraries();
    releaseFiles();
  }
});

test("MediaLibrary sidebar entry shows a failed first directory read with its existing retry", async ({
  page,
}) => {
  await page.goto("/");
  await connectAs(page);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  let failedReads = 0;
  await page.route(
    "**/api/media-libraries/movies/files",
    (route) => {
      failedReads += 1;
      return route.fulfill({
        status: 503,
        json: {
          error: {
            code: "storage_browser_connection_failed",
            details: { category: "connection_failed" },
          },
        },
      });
    },
    { times: 1 },
  );
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Storage read failed" }),
  ).toBeVisible();
  await expect(page.locator(".mf-shell-page-wait")).toHaveCount(0);
  expect(failedReads).toBe(1);
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(
    page.getByRole("row", { name: "文件条目 Breaking Bad" }),
  ).toBeVisible();
});

test("the reference hierarchy renders without statistics, thumbnails or organize controls", async ({
  page,
}) => {
  await openMediaLibrary(page);

  // The in-page directory tree is gone; the file pane owns the full width.
  await expect(page.getByRole("heading", { name: "目录" })).toHaveCount(0);
  await expect(page.getByRole("table")).toBeVisible();
  // Four-column table structure with type icons.
  await expect(page.getByRole("columnheader")).toHaveCount(4);
  for (const column of ["名称", "类型", "大小", "修改时间"]) {
    await expect(
      page.getByRole("columnheader", { name: new RegExp(column) }),
    ).toBeVisible();
  }
  await expect(page.getByRole("row", { name: /Breaking Bad/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Dune \(2021\)/ })).toBeVisible();
  const lastRow = page.getByRole("row", { name: "文件条目 fanart.jpg" });
  await expect(lastRow).toBeVisible();
  const pane = page.locator(".mf-files-pane");
  const rowBox = (await lastRow.boundingBox())!;
  const paneBox = (await pane.boundingBox())!;
  expect(paneBox.y + paneBox.height - rowBox.y - rowBox.height).toBeLessThan(
    24,
  );

  // The explicitly removed presentation must be absent everywhere.
  // Cards show no library totals.
  await expect(
    page.locator(".mf-library-card").getByText(/个文件/),
  ).toHaveCount(0);
  await expect(page.getByText(/\d[\d,]* 个文件 ·/)).toHaveCount(0);
  await expect(page.getByText("未统计")).toHaveCount(0);
  await expect(page.getByText(/TB/)).toHaveCount(0);
  await expect(page.getByText(/容量/)).toHaveCount(0);
  // No thumbnails/artwork requests and no organize/scan/preview controls.
  await expect(page.getByRole("button", { name: "整理" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "批量整理" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /扫描/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /预览/ })).toHaveCount(0);
  await expect(page.locator("img")).toHaveCount(0);
  // The RO-4 Add control exists, but normal entry never opens its drawer.
  await expect(
    page.getByRole("button", { name: "+ 添加媒体库" }),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "添加媒体库" })).toHaveCount(0);
});

test("directory navigation, return to root and library switching keep the route exact", async ({
  page,
}) => {
  await openMediaLibrary(page);

  // Entering a directory records the resolved library and the exact
  // library-relative directory in the address.
  await page
    .getByRole("row", { name: /Breaking Bad/ })
    .getByRole("button", { name: /Breaking Bad/ })
    .click();
  await expect(page.getByRole("row", { name: /Season 1/ })).toBeVisible();
  await expect(page).toHaveURL(
    /\/medialib\/files\?mediaLibraryId=movies&path=Breaking\+Bad$/,
  );

  // A reload with the still-valid server session restores that same
  // directory. The root listing must not silently replace it.
  await page.reload();
  await expect(page.getByRole("heading", { name: "登录" })).toHaveCount(0);
  await expect(page).toHaveURL(
    /\/medialib\/files\?mediaLibraryId=movies&path=Breaking\+Bad$/,
  );
  await expect(page.getByRole("row", { name: /Season 1/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /^Dune \(2021\)/ })).toHaveCount(
    0,
  );

  // Deeper navigation keeps the full exact relative path.
  await page
    .getByRole("row", { name: /Season 1/ })
    .getByRole("button", { name: /Season 1/ })
    .click();
  await expect(
    page.getByRole("row", { name: /Breaking\.Bad\.S01E01\.mkv/ }),
  ).toBeVisible();
  await expect(page).toHaveURL(/path=Breaking\+Bad%2FSeason\+1$/);

  // Returning to the library root clears the directory but keeps the library.
  await page.getByRole("button", { name: "返回媒体库根目录" }).click();
  await expect(page.getByRole("row", { name: /Dune \(2021\)/ })).toBeVisible();
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=movies$/);

  // Switching library from a path-bearing address selects the new library at
  // its own root: the previous library's directory never remains.
  await page.goto("/medialib/files?mediaLibraryId=movies&path=Breaking%20Bad");
  await connectAs(page);
  await expect(page.getByRole("row", { name: /Season 1/ })).toBeVisible();
  await page.getByRole("button", { name: "夸克网盘" }).click();
  await expect(page.getByRole("row", { name: /电影/ })).toBeVisible();
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=tv$/);
  await expect(page).not.toHaveURL(/path=/);

  // The new location survives a reload and reconnect on its own terms.
  await page.reload();
  await connectAs(page);
  await expect(page.getByRole("row", { name: /电影/ })).toBeVisible();
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=tv$/);
});

test("the narrow media library selector opens directly to the remaining libraries", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMediaLibrary(page);
  await expect(
    page.getByRole("button", { name: "115网盘", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const more = page.getByRole("button", { name: "更多媒体库" });
  const list = page.getByRole("dialog", { name: "更多媒体库" });
  const otherLibrary = list.getByRole("button", { name: "夸克网盘" });

  await more.click();
  await expect(otherLibrary).toBeInViewport({ ratio: 1 });
  await expect(list.getByRole("heading")).toHaveCount(0);
  await expect(list.getByRole("searchbox")).toHaveCount(0);
  await more.click();
  await expect(list).toHaveCount(0);

  await more.press("Enter");
  await page.keyboard.press("Tab");
  await expect(otherLibrary).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(more).toBeFocused();

  await more.press("Enter");
  await otherLibrary.click();
  await expect(list).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "夸克网盘", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("row", { name: "文件条目 电影" })).toBeVisible();
});

test("a slow subfolder read keeps the current list and fetches the new directory once", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMediaLibrary(page);
  const oldRow = page.getByRole("row", { name: "文件条目 Breaking Bad" });
  const newRow = page.getByRole("row", { name: "文件条目 Season 1" });
  const line = page.locator(".mf-media-directory-wait .mf-workspace-tab-wait");
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  await page.route(
    (url) =>
      url.pathname === "/api/media-libraries/movies/files" &&
      url.searchParams.get("path") === "Breaking Bad",
    async (route) => {
      reads += 1;
      await waiting;
      await route.continue();
    },
  );
  const position = (await oldRow.boundingBox())!.y;
  try {
    await oldRow
      .getByRole("button", { name: "Breaking Bad", exact: true })
      .click();
    await expect(line).toBeVisible();
    await expect(line).toHaveCSS("height", "2px");
    await expect(oldRow).toBeVisible();
    await expect(newRow).toHaveCount(0);
    expect((await oldRow.boundingBox())!.y).toBeCloseTo(position, 1);
    expect(new URL(page.url()).searchParams.has("path")).toBe(false);
    release();
    await expect(newRow).toBeVisible();
    await expect(line).toHaveCount(0);
    await expect(oldRow).toHaveCount(0);
    await expect(page).toHaveURL(/path=Breaking\+Bad$/);
    expect(reads).toBe(1);
  } finally {
    release();
  }
});

test("a slow library switch keeps the current library and ignores an earlier folder response", async ({
  page,
}) => {
  await openMediaLibrary(page);
  let releaseFolder!: () => void;
  let releaseLibrary!: () => void;
  const folderWait = new Promise<void>((resolve) => {
    releaseFolder = resolve;
  });
  const libraryWait = new Promise<void>((resolve) => {
    releaseLibrary = resolve;
  });
  const isFolderRead = (url: URL) =>
    url.pathname === "/api/media-libraries/movies/files" &&
    url.searchParams.get("path") === "Breaking Bad";
  let libraryReads = 0;
  await page.route(isFolderRead, async (route) => {
    await folderWait;
    await route.continue();
  });
  await page.route("**/api/media-libraries/tv/files", async (route) => {
    libraryReads += 1;
    await libraryWait;
    await route.continue();
  });
  const folderRequested = page.waitForRequest((request) =>
    isFolderRead(new URL(request.url())),
  );
  const original = page.getByRole("button", { name: "115网盘", exact: true });
  const target = page.getByRole("button", { name: "夸克网盘", exact: true });
  const line = page.locator(".mf-media-directory-wait .mf-workspace-tab-wait");
  try {
    await page
      .getByRole("button", { name: "Breaking Bad", exact: true })
      .click();
    await folderRequested;
    await target.click();
    await expect.poll(() => libraryReads).toBe(1);
    await expect(line).toBeVisible();
    await expect(original).toHaveAttribute("aria-pressed", "true");
    await expect(target).toHaveAttribute("aria-pressed", "false");
    await expect(
      page.getByRole("row", { name: "文件条目 Breaking Bad" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/mediaLibraryId=movies$/);
    releaseLibrary();
    await expect(
      page.getByRole("row", { name: "文件条目 电影" }),
    ).toBeVisible();
    await expect(line).toHaveCount(0);
    await expect(target).toHaveAttribute("aria-pressed", "true");
    const folderResponse = page.waitForResponse((response) =>
      isFolderRead(new URL(response.url())),
    );
    releaseFolder();
    await folderResponse;
    await expect(page).toHaveURL(/mediaLibraryId=tv$/);
    await expect(
      page.getByRole("row", { name: "文件条目 Season 1" }),
    ).toHaveCount(0);
    expect(libraryReads).toBe(1);
  } finally {
    releaseFolder();
    releaseLibrary();
  }
});

test("a failed subfolder read waits for an explicit retry of the target", async ({
  page,
}) => {
  await openMediaLibrary(page);
  let reads = 0;
  await page.route(
    (url) =>
      url.pathname === "/api/media-libraries/movies/files" &&
      url.searchParams.get("path") === "Breaking Bad",
    (route) => {
      reads += 1;
      return reads === 1 ? route.abort("failed") : route.continue();
    },
  );
  await page.getByRole("button", { name: "Breaking Bad", exact: true }).click();
  const retry = page.getByRole("button", { name: "Refresh", exact: true });
  await expect(retry).toBeVisible();
  await expect(page).toHaveURL(/path=Breaking\+Bad$/);
  expect(reads).toBe(1);

  await retry.click();
  await expect(
    page.getByRole("row", { name: "文件条目 Season 1" }),
  ).toBeVisible();
  expect(reads).toBe(2);
});

test("MediaLibrary browser reload covers both reads with the shared wait line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const directory = "Breaking Bad";
  await openMediaLibrary(page, "?mediaLibraryId=movies&path=Breaking%20Bad");
  const heading = page.getByRole("heading", { name: "媒体库", exact: true });
  const row = page.getByRole("row", { name: "文件条目 Season 1" });
  await expect(row).toBeVisible();

  let releaseLibraries!: () => void;
  let releaseDirectory!: () => void;
  const librariesWait = new Promise<void>((resolve) => {
    releaseLibraries = resolve;
  });
  const directoryWait = new Promise<void>((resolve) => {
    releaseDirectory = resolve;
  });
  await page.route(
    "**/api/media-libraries",
    async (route) => {
      await librariesWait;
      await route.continue();
    },
    { times: 1 },
  );
  const isDirectoryRead = (url: URL) =>
    url.pathname === "/api/media-libraries/movies/files" &&
    url.searchParams.get("path") === directory;
  await page.route(
    isDirectoryRead,
    async (route) => {
      await directoryWait;
      await route.continue();
    },
    { times: 1 },
  );
  const requestedDirectory = page.waitForRequest((request) =>
    isDirectoryRead(new URL(request.url())),
  );

  const line = page.locator(".mf-shell-page-wait .mf-workspace-tab-wait");
  try {
    await page.reload();
    await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
    await expect(line).toBeVisible();
    await expect(line).toHaveCSS("height", "2px");
    expect(
      await line.evaluate(
        (element) => getComputedStyle(element, "::before").animationName,
      ),
    ).toBe("none");
    await expect(heading).toBeHidden();
    releaseLibraries();
    await requestedDirectory;
    await expect(line).toBeVisible();
    await expect(heading).toBeHidden();
    await expect(row).toBeHidden();
    await expect(page.locator(".mf-library-loading")).toHaveCount(0);
    releaseDirectory();
    await expect(heading).toBeVisible();
    await expect(row).toBeVisible();
    await expect(line).toBeHidden();
    expect(new URL(page.url()).searchParams.get("path")).toBe(directory);
  } finally {
    releaseLibraries();
    releaseDirectory();
  }
});

test("MediaLibrary quick reload skips the line and failed reload exposes retry", async ({
  page,
}) => {
  await openMediaLibrary(page, "?mediaLibraryId=movies&path=Breaking%20Bad");
  const row = page.getByRole("row", { name: "文件条目 Season 1" });
  await expect(row).toBeVisible();
  await page.addInitScript(() => {
    const track = () => {
      const line = document.querySelector(".mf-shell-page-wait");
      if (line?.getClientRects().length)
        document.documentElement.dataset.reloadLineSeen = "true";
      requestAnimationFrame(track);
    };
    requestAnimationFrame(track);
  });
  await page.reload();
  await expect(row).toBeVisible();
  await expect(page.locator("html[data-reload-line-seen]")).toHaveCount(0);

  await page.route(
    /\/api\/media-libraries\/movies\/files\?/,
    (route) =>
      route.fulfill({
        status: 503,
        json: {
          error: {
            code: "storage_browser_connection_failed",
            details: { category: "connection_failed" },
          },
        },
      }),
    { times: 1 },
  );
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Storage read failed" }),
  ).toBeVisible();
  await expect(page.locator(".mf-shell-page-wait")).toBeHidden();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(row).toBeVisible();
  expect(new URL(page.url()).searchParams.get("path")).toBe("Breaking Bad");
});

test("focused MediaLibrary folder activation enters the folder instead of opening its row menu", async ({
  page,
}) => {
  await openMediaLibrary(page);
  const folder = page
    .getByRole("row", { name: /文件条目 Breaking Bad/ })
    .getByRole("button", { name: "Breaking Bad" });

  await folder.focus();
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(/path=Breaking\+Bad/);
  await expect(
    page.getByRole("menu", { name: /条目操作 Breaking Bad/ }),
  ).toHaveCount(0);
});

test("an unavailable requested library is replaced by the browsed one in the route", async ({
  page,
}) => {
  await page.goto(
    "/medialib/files?mediaLibraryId=disabled-lib&path=Breaking%20Bad",
  );
  await connectAs(page);

  await expect(
    page.getByText(/媒体库“disabled-lib”不可用或已停用/),
  ).toBeVisible();
  // The address records the library actually browsed, at its root, so a
  // reload cannot replay the unavailable request with a foreign directory.
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=movies$/);

  await page.reload();
  await connectAs(page);
  await expect(page).toHaveURL(/\/medialib\/files\?mediaLibraryId=movies$/);
  await expect(page.getByRole("row", { name: /Breaking Bad/ })).toBeVisible();
  await expect(page.getByText(/不可用或已停用/)).toHaveCount(0);
});

test("library selection, lazy navigation, breadcrumbs and refresh", async ({
  page,
}) => {
  const requests = apiRequestsOf(page);
  await openMediaLibrary(page);

  // Selecting the other library re-points the live read at its own root.
  await page.getByRole("button", { name: "夸克网盘" }).click();
  await expect(page.getByRole("row", { name: /电影/ })).toBeVisible();
  expect(
    requests.some((request) =>
      request.url.includes("/api/media-libraries/tv/files"),
    ),
  ).toBe(true);

  // Lazy directory navigation inside that library.
  await page
    .getByRole("row", { name: /电影/ })
    .getByRole("button", { name: /电影/ })
    .click();
  await expect(page.getByRole("row", { name: /SSH/ })).toBeVisible();
  const breadcrumbs = page.getByLabel("媒体库面包屑");
  await expect(breadcrumbs.getByRole("button", { name: /电影/ })).toBeVisible();

  // The topbar stays account-only and the full bounded directory remains
  // visible; the current folder row is reached by ordinary browsing.
  await expect(
    page.locator(".mf-shell-topbar").getByRole("searchbox"),
  ).toHaveCount(0);
  await expect(page.getByRole("row", { name: /SSH/ })).toBeVisible();

  // Refresh repeats the live read for the same still-valid location.
  const before = requests.filter((request) =>
    request.url.includes("/api/media-libraries/tv/files"),
  ).length;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
  });
  await expect
    .poll(
      () =>
        requests.filter((request) =>
          request.url.includes("/api/media-libraries/tv/files"),
        ).length,
    )
    .toBeGreaterThan(before);
});

test("boundary whitespace identity survives projection and navigation", async ({
  page,
}) => {
  await openMediaLibrary(page);
  await page.getByRole("button", { name: "夸克网盘" }).click();
  await page
    .getByRole("row", { name: /电影/ })
    .getByRole("button", { name: /电影/ })
    .click();

  // The real directory keeps its trailing space; the presentation marks it and
  // the resulting request keeps the exact identity.
  const sshRow = page.getByRole("row", { name: /SSH/ });
  await expect(sshRow).toBeVisible();
  await expect(sshRow.locator(".mf-ws-marker")).toHaveCount(1);
  await sshRow.getByRole("button", { name: /SSH/ }).click();
  await expect(page.getByRole("row", { name: /inside\.mkv/ })).toBeVisible();
  const breadcrumbs = page.getByLabel("媒体库面包屑");
  await expect(breadcrumbs.getByRole("button", { name: /SSH/ })).toBeVisible();
});

test("scroll loading works with no selection column or footer", async ({
  page,
}) => {
  await openMediaLibrary(page);
  await expect(
    page.getByRole("row", { name: "文件条目 fanart.jpg" }),
  ).toHaveCount(1);
  await expect(page.locator(".mf-files-footer")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^(上一页|下一页)$/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("table").getByRole("checkbox")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^(刷新|列表视图|网格视图|显示设置)$/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("separator", { name: /列宽/ })).toHaveCount(0);
  await expect(page.locator(".mf-files-grid")).toHaveCount(0);
});

test("missing directory, stale cursor and unavailable Storage offer scoped recovery", async ({
  page,
}) => {
  await openMediaLibrary(page, "?mediaLibraryId=movies&path=missing");
  await expect(
    page.getByRole("heading", { name: "Directory not found" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "返回媒体库根目录" }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);

  // A ResourceLibrary cursor can never continue a MediaLibrary browse.
  // The first batch stays on screen when its continuation is refused.
  await page.goto(
    "/medialib/files?mediaLibraryId=movies&path=cross-kind-cursor",
  );
  await connectAs(page);
  await expect(page.getByText("目录已变化，刷新后可继续浏览。")).toBeVisible();
  await expect(page.locator(".mf-files-table tbody tr")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "重新读取目录" }),
  ).toBeVisible();

  // An unavailable provider read keeps the bounded retry inside the shell.
  await page.goto("/medialib/files?mediaLibraryId=movies&path=unavailable");
  await connectAs(page);
  await expect(
    page.getByRole("heading", { name: "Storage read failed" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
  await expect(page.getByText("Bearer")).toHaveCount(0);
});

test("a disabled or unknown MediaLibrary is explained instead of browsed", async ({
  page,
}) => {
  const requests = apiRequestsOf(page);
  await openMediaLibrary(page, "?mediaLibraryId=disabled-lib");

  await expect(
    page.getByText(/媒体库“disabled-lib”不可用或已停用/),
  ).toBeVisible();
  // The enabled library is what actually got browsed; the disabled identity
  // never produced a browse request of its own.
  expect(
    requests.some((request) =>
      request.url.includes("/api/media-libraries/disabled-lib/files"),
    ),
  ).toBe(false);
  await expect(page.getByRole("table")).toBeVisible();
});

test("a limited principal is denied without leaking the token", async ({
  page,
}) => {
  const requests = apiRequestsOf(page);
  await page.goto("/medialib/files");
  await connectAs(page, LIMITED_TOKEN);

  await expect(page.getByRole("heading", { name: "Forbidden" })).toBeVisible();
  await expect(page.getByText(LIMITED_TOKEN)).toHaveCount(0);
  expect(requests.every((request) => request.method === "GET")).toBe(true);
});

test("the media path bar fits a deep path on a phone and opens hidden ancestors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const name = "幕后花絮".repeat(15);
  const parent = "Breaking Bad/Season 1";
  const path = `${parent}/${name}`;
  await openMediaLibrary(
    page,
    `?mediaLibraryId=movies&path=${encodeURIComponent(path)}`,
  );
  await expect(
    page.getByRole("row", { name: "文件条目 notes.txt" }),
  ).toBeVisible();
  const address = page.getByRole("navigation", { name: "媒体库面包屑" });
  const expand = address.getByRole("button", { name: "展开路径" });
  await expect(
    address.getByRole("button", { name: "返回媒体库根目录" }),
  ).toBeInViewport();
  const current = address.getByRole("button", { name, exact: true });
  await expect(current).toHaveAttribute("aria-current", "location");
  const track = address.locator(".mf-crumb-track");
  await expect
    .poll(() => track.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  await expect(
    address.getByRole("button", { name: "Season 1", exact: true }),
  ).toHaveCount(0);
  await expand.focus();
  await page.keyboard.press("Enter");
  const fullPath = address.getByRole("list", { name: "完整路径" });
  await expect(fullPath).toContainText(name);
  await expect(
    address.getByRole("button", { name: "收起路径" }),
  ).toBeInViewport();
  await expect(current).toBeInViewport();
  await expect
    .poll(() =>
      fullPath.evaluate((node) => node.scrollWidth - node.clientWidth),
    )
    .toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(fullPath).toHaveCount(0);
  await expect(expand).toBeFocused();
  await expand.click();
  await fullPath.getByRole("button", { name: "Season 1", exact: true }).click();
  await expect(
    page.getByRole("row", { name: "文件条目 Breaking.Bad.S01E01.mkv" }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get("path")).toBe(parent);
  await expect(fullPath).toHaveCount(0);
});

test("the read-only page stays usable at the supported narrow viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMediaLibrary(page);
  const imageRow = page.getByRole("row", { name: "文件条目 fanart.jpg" });
  const details = imageRow.locator(".mf-media-file-details");
  await expect(details).toHaveText(/图片 · 1\.5 MB · 2024-01-14/);
  await expect(details).toBeInViewport();
  const detailBox = (await details.boundingBox())!;
  expect(detailBox.x + detailBox.width).toBeLessThan(390);
  await expect(imageRow.getByRole("checkbox")).toHaveCount(0);

  const sort = page.getByRole("group", { name: "文件排序" });
  const list = page.getByRole("region", {
    name: "媒体库文件列表",
    exact: true,
  });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(() =>
        list.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(1);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
    for (const label of ["名称", "类型", "大小", "修改时间"]) {
      await expect(sort.getByRole("button", { name: label })).toBeInViewport();
    }
    const firstSort = (await sort
      .getByRole("button", { name: "名称" })
      .boundingBox())!;
    const lastSort = (await sort
      .getByRole("button", { name: "修改时间" })
      .boundingBox())!;
    expect(lastSort.y).toBe(firstSort.y);
  }
  const modified = sort.getByRole("button", { name: "修改时间" });
  await modified.click();
  await expect(sort.getByRole("status")).toHaveText("修改时间升序");
  await expect(
    page.locator(".mf-media-files-table tbody tr").first(),
  ).toHaveAttribute("aria-label", /jpg$/);
  await modified.click();
  await expect(sort.getByRole("status")).toHaveText("修改时间降序");

  await page.setViewportSize({ width: 760, height: 900 });
  await expect(sort).toHaveCount(0);
  await expect(
    page.getByRole("columnheader", { name: "修改时间" }),
  ).toHaveAttribute("aria-sort", "descending");
  const menu = page.getByRole("button", { name: "打开菜单" });
  await expect(menu).toBeVisible();
  await menu.click();
  await expect(page.getByRole("link", { name: "Library" })).toBeVisible();
  await expect(page.getByRole("table")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
});

test("MediaLibrary and ResourceLibrary reads never share request authority", async ({
  page,
}) => {
  const requests = apiRequestsOf(page);
  await openMediaLibrary(page);
  await page.getByRole("link", { name: "Files" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files$/);
  // The previous MediaLibrary page must not append its selected library to the
  // ResourceLibrary address during the shared main-page handoff.
  expect(page.url()).not.toContain("mediaLibraryId");
  await expect(page.getByRole("table")).toBeVisible();

  const mediaRequests = requests.filter((request) =>
    request.url.includes("/api/media-libraries"),
  );
  const resourceRequests = requests.filter((request) =>
    request.url.includes("/api/resource-libraries"),
  );
  expect(mediaRequests.length).toBeGreaterThan(0);
  expect(resourceRequests.length).toBeGreaterThan(0);
  // Neither kind is ever requested through the other's namespace.
  expect(
    mediaRequests.every(
      (request) => !request.url.includes("resource-libraries"),
    ),
  ).toBe(true);
  expect(
    resourceRequests.every(
      (request) => !request.url.includes("media-libraries"),
    ),
  ).toBe(true);
});

test("MediaLibrary updates the current list in the background", async ({
  page,
}) => {
  await page.clock.install();
  await openMediaLibrary(page);
  // The fixture automatically loads a second page; wait for it so its request
  // cannot stand in for the background refresh of the page containing poster.jpg.
  await expect(
    page.getByRole("row", { name: "文件条目 fanart.jpg" }),
  ).toBeVisible();
  const table = page.getByRole("table");
  const rowsBefore = (await table.boundingBox())!.y;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested = false;
  await page.route(/\/api\/media-libraries\/movies\/files$/, async (route) => {
    requested = true;
    const response = await route.fetch();
    const document = await response.json();
    await waiting;
    const entries = document.entries.map(
      (entry: { name: string; path: string }) =>
        entry.name === "poster.jpg"
          ? { ...entry, name: "updated.jpg", path: "updated.jpg" }
          : entry,
    );
    await route.fulfill({ response, json: { ...document, entries } });
  });
  try {
    await page.clock.fastForward(30_000);
    await expect.poll(() => requested).toBe(true);
    await expect(
      page.getByRole("row", { name: "文件条目 poster.jpg" }),
    ).toBeVisible();
    await expect(
      page.getByRole("row", { name: "文件条目 Breaking Bad" }),
    ).toBeVisible();
    expect((await table.boundingBox())!.y).toBeCloseTo(rowsBefore, 1);
    await expect(page.locator(".mf-files-refresh-slot")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(
    page.getByRole("row", { name: "文件条目 updated.jpg" }),
  ).toBeVisible();
  await expect(
    page.getByRole("row", { name: "文件条目 poster.jpg" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: "文件条目 Breaking Bad" }),
  ).toBeVisible();
});

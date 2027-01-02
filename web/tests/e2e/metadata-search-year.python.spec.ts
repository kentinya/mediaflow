import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { findAttentionEntry } from "./task-center-problems";
import { accountForToken, submitSignIn } from "./auth";
import { openOrganizingSource } from "./organizing-source";

/**
 * PATCH-20261111-1 real-Python browser proof: both Web entries of the
 * Metadata correction search — the Task Center per-item recovery panel and
 * the Files organize dialog's current-file card — submit the operator's
 * current year to the real recovery API, and the dedicated year-conditional
 * Provider returns candidates only for that exact year. An edited year is
 * queried as typed, a cleared year searches without one, and the parsed
 * original year stays a zero-result control. Saving the correction and
 * re-analyzing completes the existing journey with zero media mutation.
 *
 * The harness serves the built V2 artifact and the real MediaFlow API over
 * one temporary SQLite runtime with real Local Storage and the harness's own
 * synthetic Provider. `_YearSensitiveMetadataProvider` answers only the two
 * dedicated probe titles, so no other journey's candidates or data change.
 */

const BASE = "http://127.0.0.1:4183";
const ADMIN_TOKEN = "harness-admin-token";
const PROBE_FILE = "DialogYear.2025.mkv";

/** PATCH-20261120-1: the dedicated Season-probe source and its same-title
 * works. Only the 2019 identity owns Season 4 E01; the filename year 2024
 * names a different work that has no Season 4 at all. */
const SEASON_PROBE_TITLE = "黑袍纠察队";
const SEASON_PROBE_FILE = `${SEASON_PROBE_TITLE}.2024.S04E01.mkv`;

test("Files keeps the directory work when no season can verify its numeric candidates", async ({
  page,
  request,
}, testInfo) => {
  const root = "DirectoryWorks";
  const sorted = "剧集/02红色2014.[4Kx264]【242.62GB】豆瓣9.2[hongse]";
  const ambiguous = "剧集/归途 (2017)/22.mp4";
  const extras = "归途 (2017)/Extras/35高码.mp4";
  const conflicting = "1917 (2019)/独立作品.2019.mp4";
  const films = [
    { title: "1917", year: 2019 },
    { title: "2001 太空漫游", year: 1968 },
  ];
  const files = [
    `${sorted}/22.mp4`,
    `${sorted}/35高码.mp4`,
    ambiguous,
    extras,
    conflicting,
    ...films.map(({ title, year }) => `无关作品 (2024)/${title} (${year}).mp4`),
  ];
  const sourceState = async (file: string) =>
    adminGet(
      request,
      `/__harness__/manual-file-state?file=${encodeURIComponent(`${root}/${file}`)}`,
    );
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await openOrganizingSource(page);
  await page.getByRole("checkbox", { name: `选择 ${root}` }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get(
    "organizeDiscovery",
  )!;
  const read = async () => {
    const id = await driveDiscoveryFor(page, request, discoveryId);
    return (await adminGet(
      request,
      `/api/operations/organize/previews/${encodeURIComponent(id)}`,
    )) as {
      executionCandidateItemIds: string[];
      items: Array<{ source: { path: string }; itemId: string; plan: unknown }>;
    };
  };
  const preview = await read();
  expect(preview.items).toHaveLength(files.length);
  const itemFor = (file: string) =>
    preview.items.find((item) => item.source.path === `${root}/${file}`)!;
  for (const file of files.slice(0, 2)) {
    const item = itemFor(file);
    expect(item).toMatchObject({
      status: "blocked",
      zeroMutation: true,
      plan: {
        destination: null,
        analysis: {
          parse: {
            titleCandidate: "红色",
            year: 2014,
            season: null,
            episode: null,
          },
          metadata: {
            status: "matched",
            identity: {
              title: "红色",
              mediaType: "tv",
              year: 2014,
              episodes: [],
            },
          },
        },
      },
    });
    expect(preview.executionCandidateItemIds).not.toContain(item.itemId);
  }
  expect(itemFor(extras)).toMatchObject({
    plan: { analysis: { metadata: { status: "missing_work_information" } } },
  });
  expect(itemFor(conflicting)).toMatchObject({
    plan: {
      analysis: { metadata: { query: "独立作品", status: "not_found" } },
    },
  });
  for (const { title, year } of films) {
    expect(itemFor(`无关作品 (2024)/${title} (${year}).mp4`)).toMatchObject({
      plan: {
        analysis: {
          metadata: {
            query: title,
            status: "matched",
            identity: { title, mediaType: "movie" },
          },
        },
      },
    });
  }
  expect(await probeCalls(request)).toEqual(
    expect.arrayContaining([
      ...["movie", "tv"].flatMap((mediaType) => [
        { mediaType, title: "红色", year: 2014 },
        { mediaType, title: "归途", year: 2017 },
      ]),
      ...films.map(({ title, year }) => ({ mediaType: "movie", title, year })),
      { mediaType: "movie", title: "独立作品", year: 2019 },
    ]),
  );
  expect(itemFor(ambiguous)).toMatchObject({
    plan: { analysis: { metadata: { status: "ambiguous", identity: null } } },
  });
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await overview
    .getByRole("button", { name: "查看 35高码.mp4", exact: true })
    .filter({
      hasText: "无法从 TMDB 确定唯一常规季",
    })
    .click();
  await expect(
    card.getByText(/请补全文件名中的季集标记/).first(),
  ).toBeVisible();
  await expect(card.getByText(/已匹配剧集《红色》/).first()).toBeVisible();
  await card.screenshot({
    path: testInfo.outputPath("directory-work-desktop.png"),
  });
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await overview
    .getByRole("button", { name: "查看 22.mp4", exact: true })
    .filter({
      hasText: "元数据恢复",
    })
    .click();
  await page.setViewportSize({ width: 390, height: 680 });
  await expect(card.getByRole("radio", { name: /归途.*电影/ })).toBeVisible();
  const tv = card.getByRole("radio", { name: /归途.*剧集/ });
  await expect(tv).toBeVisible();
  await card.screenshot({
    path: testInfo.outputPath("directory-work-narrow.png"),
  });
  await tv.check();
  await saveDialogDecision(page, card);
  const updated = await read();
  expect(
    updated.items.find((item) => item.source.path === `${root}/${ambiguous}`),
  ).toMatchObject({
    status: "blocked",
    plan: {
      analysis: {
        metadata: {
          status: "matched",
          identity: {
            title: "归途",
            mediaType: "tv",
            season: null,
            episode: null,
          },
        },
      },
    },
  });
  for (const file of files) {
    expect(await sourceState(file)).toEqual({
      sourceExists: true,
      destinationTargets: [],
    });
  }
  expect(commands.some((command) => /\/execute$/.test(command.path))).toBe(
    false,
  );
});

test("Files accepts a bracketed bilingual title and asks for a missing work title without searching the library root", async ({
  page,
  request,
}, testInfo) => {
  const title = "[锦衣之下] Under the Power";
  const ready = `${title}.2019.S01E01.mkv`;
  const missing = "S01E02.mkv";
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await openOrganizingSource(page, "剧集标题测试");
  for (const filename of [ready, missing]) {
    await page.getByRole("checkbox", { name: `选择 ${filename}` }).check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get(
    "organizeDiscovery",
  )!;
  const initialId = await driveDiscoveryFor(page, request, discoveryId);
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await expect(
    overview.getByRole("button", { name: `查看 ${ready}` }),
  ).toContainText("可确认");
  expect(await probeCalls(request)).toEqual([
    { mediaType: "tv", title, year: 2019 },
    { providerId: "835", season: 1 },
  ]);
  await overview.getByRole("button", { name: `查看 ${missing}` }).click();
  await expect(
    card.getByText("缺少作品信息。请先输入作品标题并搜索，再选择正确的作品。"),
  ).toBeVisible();
  const searchTitle = card.getByLabel("搜索标题");
  await expect(searchTitle).toHaveValue("");
  const search = card.getByRole("button", { name: "搜索元数据" });
  await expect(search).toBeDisabled();
  await card.screenshot({
    path: testInfo.outputPath("missing-work-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 680 });
  await searchTitle.scrollIntoViewIfNeeded();
  await card.screenshot({
    path: testInfo.outputPath("missing-work-narrow.png"),
  });
  await searchTitle.fill("棋魂");
  await search.click();
  await card.getByRole("radio", { name: /棋魂 \(2020\).*剧集/ }).check();
  await saveDialogDecision(page, card);
  expect(await driveDiscoveryFor(page, request, discoveryId)).not.toBe(
    initialId,
  );
  await expect(
    overview.getByRole("button", { name: `查看 ${missing}` }),
  ).toContainText("可确认");
  await page.setViewportSize({ width: 1280, height: 720 });
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText("锦衣之下 - S01E01");
  await expect(targets).toContainText("棋魂 - S01E02");
  await expect(
    card.getByRole("button", { name: "确认整理 2 项" }),
  ).toBeEnabled();
  expect(commands.some((command) => /\/execute$/.test(command.path))).toBe(
    false,
  );
});

test("Files preview accepts bilingual TV titles at the unchanged 90-point threshold", async ({
  page,
  request,
}, testInfo) => {
  const works = [
    {
      query: "锦衣之下 Under the Power",
      title: "锦衣之下",
      year: 2019,
      id: "835",
    },
    {
      query: "绝代双骄 Handsome Siblings",
      title: "绝代双骄",
      year: 2020,
      id: "836",
    },
  ].map((work) => ({ ...work, file: `${work.query}.${work.year}.S01E01.mkv` }));
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await page.getByRole("button", { name: "电视剧", exact: true }).click();
  for (const work of works) {
    await page.getByRole("checkbox", { name: `选择 ${work.file}` }).check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const previewId = await driveDiscoveryFor(
    page,
    request,
    new URL(page.url()).searchParams.get("organizeDiscovery")!,
  );
  const preview = (await adminGet(
    request,
    `/api/operations/organize/previews/${encodeURIComponent(previewId)}`,
  )) as {
    items: Array<{ source: { filename: string }; plan: unknown }>;
  };
  expect(preview.items).toHaveLength(2);
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  for (const work of works) {
    expect(
      preview.items.find((item) => item.source.filename === work.file),
    ).toMatchObject({
      status: "previewed",
      zeroMutation: true,
      plan: {
        analysis: {
          metadata: {
            query: work.query,
            status: "matched",
            match: {
              score: 100,
              candidates: expect.arrayContaining([
                expect.objectContaining({
                  mediaType: "tv",
                  providerId: work.id,
                  score: 100,
                  exactTitle: true,
                  exactYear: true,
                }),
              ]),
            },
          },
        },
      },
    });
    await expect(
      overview.getByRole("button", { name: `查看 ${work.file}` }),
    ).toContainText("可确认");
  }
  const calls = await probeCalls(request);
  const searches = calls.filter((call) => "title" in call);
  expect(searches).toHaveLength(4);
  expect(searches.filter((call) => call.year === 2019)).toEqual([
    { mediaType: "tv", title: works[0]!.query, year: 2019 },
  ]);
  expect(searches.filter((call) => call.year === 2020)).toEqual([
    { mediaType: "tv", title: works[1]!.query, year: 2020 },
    { mediaType: "tv", title: "绝代双骄", year: 2020 },
    { mediaType: "tv", title: "Handsome Siblings", year: 2020 },
  ]);
  expect(calls.filter((call) => "season" in call)).toEqual(
    expect.arrayContaining(
      works.map((work) => ({ providerId: work.id, season: 1 })),
    ),
  );

  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  for (const work of works) {
    await expect(targets).toContainText(
      `Season 01/${work.title} - S01E01 - Episode 1.mkv`,
    );
  }
  await expect(
    card.getByRole("button", { name: "确认整理 2 项" }),
  ).toBeEnabled();
  await card.screenshot({
    path: testInfo.outputPath("bilingual-preview-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 640 });
  await expect(
    card.getByRole("button", { name: "确认整理 2 项" }),
  ).toBeEnabled();
  await card.screenshot({
    path: testInfo.outputPath("bilingual-preview-narrow.png"),
  });
  expect(
    commands.filter(
      (command) => command.method === "POST" && /\/execute$/.test(command.path),
    ),
  ).toHaveLength(0);
});

test("Files verifies yearless TV matches before offering the organize confirmation", async ({
  page,
  request,
}, testInfo) => {
  const works = [
    { query: "锦衣之下", title: "锦衣之下", id: "835" },
    {
      query: "远岸灯塔 Lanterns on the Far Shore",
      title: "远岸灯塔",
      id: "838",
    },
    {
      query: "山间来信，海上回声 Echoes Across the Water",
      title: "山間來信，海上回聲",
      id: "839",
    },
  ].map((work) => {
    const filename = `${work.query}.S01E01.mkv`;
    return {
      ...work,
      filename,
      statePath: `/__harness__/manual-file-state?file=${encodeURIComponent(`电视剧/${filename}`)}`,
    };
  });
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  const unchanged = { sourceExists: true, destinationTargets: [] };
  for (const { statePath } of works) {
    expect(await adminGet(request, statePath)).toEqual(unchanged);
  }
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await page.getByRole("button", { name: "电视剧", exact: true }).click();
  for (const { filename } of works) {
    await page.getByRole("checkbox", { name: `选择 ${filename}` }).check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const previewId = await driveDiscoveryFor(
    page,
    request,
    new URL(page.url()).searchParams.get("organizeDiscovery")!,
  );
  const preview = (await adminGet(
    request,
    `/api/operations/organize/previews/${encodeURIComponent(previewId)}`,
  )) as { items: Array<{ source: { filename: string } }> };
  expect(preview.items).toHaveLength(3);
  for (const { filename, query, id } of works) {
    expect(
      preview.items.find((item) => item.source.filename === filename),
    ).toMatchObject({
      status: "previewed",
      source: { filename },
      zeroMutation: true,
      plan: {
        analysis: {
          parse: { year: null, season: 1, episode: 1 },
          metadata: {
            query,
            status: "matched",
            match: {
              score: 95,
              reasons: expect.arrayContaining([
                expect.stringContaining("Season 1 episodes 1 verified"),
              ]),
            },
            identity: { providerId: id, season: 1, episode: 1 },
          },
        },
      },
    });
  }
  const calls = await probeCalls(request);
  expect(calls).toHaveLength(6);
  for (const { query, id } of works) {
    expect(
      calls.filter((call) => call.title === query || call.providerId === id),
    ).toEqual([
      { mediaType: "tv", title: query, year: null },
      { providerId: id, season: 1 },
    ]);
  }

  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  for (const { filename } of works) {
    await expect(
      overview.getByRole("button", { name: `查看 ${filename}` }),
    ).toContainText("可确认");
  }
  await card.getByRole("button", { name: /整批复核/ }).click();
  for (const { title } of works) {
    await expect(
      card.getByRole("region", { name: "来源与目标" }),
    ).toContainText(`Season 01/${title} - S01E01 - Episode 1.mkv`);
  }
  const confirm = card.getByRole("button", { name: "确认整理 3 项" });
  await expect(confirm).toBeEnabled();
  await card.screenshot({
    path: testInfo.outputPath("yearless-tv-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 640 });
  await expect(confirm).toBeEnabled();
  await card.screenshot({
    path: testInfo.outputPath("yearless-tv-narrow.png"),
  });
  expect(
    commands.filter(
      (command) =>
        command.method === "POST" && /\/(decision|execute)$/.test(command.path),
    ),
  ).toHaveLength(0);
  for (const { statePath } of works) {
    expect(await adminGet(request, statePath)).toEqual(unchanged);
  }
});

interface RecordedCommand {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
}

async function connect(page: Page): Promise<void> {
  await page.goto(`${BASE}/`);
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
}

function recordCommands(page: Page): RecordedCommand[] {
  const commands: RecordedCommand[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    let body: Record<string, unknown> | null;
    try {
      body = request.postDataJSON() as Record<string, unknown>;
    } catch {
      body = null;
    }
    commands.push({ method: request.method(), path: url.pathname, body });
  });
  return commands;
}

async function clearProbeCalls(request: APIRequestContext): Promise<void> {
  const cleared = await request.delete(
    `${BASE}/__harness__/metadata-search-calls`,
  );
  expect(cleared.ok()).toBe(true);
}

async function probeCalls(
  request: APIRequestContext,
): Promise<Record<string, unknown>[]> {
  const response = await request.get(
    `${BASE}/__harness__/metadata-search-calls`,
  );
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { calls: Record<string, unknown>[] })
    .calls;
}

async function probeFileState(
  request: APIRequestContext,
  name: string,
): Promise<{
  readonly sourceExists: boolean;
  readonly destinationTargets: readonly string[];
}> {
  const response = await request.get(
    `${BASE}/__harness__/manual-file-state?file=${encodeURIComponent(`YearProbe/${name}`)}`,
  );
  expect(response.ok()).toBe(true);
  return (await response.json()) as {
    sourceExists: boolean;
    destinationTargets: string[];
  };
}

/** Season-probe source/destination state for the zero-mutation checks. */
async function seasonProbeFileState(request: APIRequestContext): Promise<{
  readonly sourceExists: boolean;
  readonly destinationTargets: readonly string[];
}> {
  const response = await request.get(
    `${BASE}/__harness__/manual-file-state?file=${encodeURIComponent(
      `SeasonProbe/${SEASON_PROBE_FILE}`,
    )}`,
  );
  expect(response.ok()).toBe(true);
  return (await response.json()) as {
    sourceExists: boolean;
    destinationTargets: string[];
  };
}

/** One bounded admin read of a real product API document for the journey. */
async function adminGet(
  request: APIRequestContext,
  path: string,
): Promise<Record<string, unknown>> {
  const response = await request.get(`${BASE}${path}`, {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()) as Record<string, unknown>;
}

/** Advance this exact item's Task through the real resident engine pass.
 * One pass consumes the queued analysis; a second pass is a harmless no-op
 * when nothing is queued, so the loop never fabricates a stage. */
async function advanceRecoveryItem(
  request: APIRequestContext,
  itemId: string,
): Promise<void> {
  for (let step = 0; step < 2; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-task-item-recovery-worker?itemId=${encodeURIComponent(itemId)}`,
    );
    expect(advanced.ok()).toBe(true);
  }
}

async function driveDiscoveryFor(
  page: Page,
  request: APIRequestContext,
  discoveryId: string,
): Promise<string> {
  for (let step = 0; step < 30; step += 1) {
    const advanced = await request.post(
      `${BASE}/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(discoveryId)}`,
    );
    expect(advanced.ok()).toBe(true);
    const body = (await advanced.json()) as {
      advanced: boolean;
      previewId?: string | null;
    };
    if (body.advanced && body.previewId != null) return body.previewId;
    // Let the card's real interval observe the durable stage change between
    // bounded Worker passes, exactly like a resident Worker beside an open
    // page.  A correction-blocked item still settles into its exact plan.
    await page.waitForTimeout(1_700);
  }
  throw new Error("the exact discovery linked no plan summary");
}

async function openProbeDirectory(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "YearProbe", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: `选择 ${PROBE_FILE}` }),
  ).toBeVisible();
}

async function saveDialogDecision(page: Page, card: Locator): Promise<void> {
  const decision = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/decision$/.test(new URL(response.url()).pathname),
  );
  const continuation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/continue$/.test(new URL(response.url()).pathname),
  );
  await card.getByRole("button", { name: "保存并重新分析" }).click();
  expect((await decision).ok()).toBe(true);
  expect((await continuation).ok()).toBe(true);
}

test("the Task Center recovery search submits the current year to the Provider", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const seeded = await (
    await request.post(
      `${BASE}/__harness__/seed-task-item-recovery?kind=metadata_correction&title=YearRecovery&year=2025`,
    )
  ).json();
  expect(seeded).toMatchObject({
    taskId: expect.any(String),
    itemId: expect.any(String),
    sourcePath: "YearRecovery.2025.mkv",
  });
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const problemFiles = page.getByRole("region", { name: "问题文件" });
  const sourceItem = problemFiles
    .getByRole("listitem")
    .filter({ hasText: "YearRecovery.2025.mkv" });
  await findAttentionEntry(page, problemFiles, sourceItem);
  await expect(sourceItem).toHaveCount(1);
  await sourceItem.getByRole("button").click();
  const recovery = page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("region", { name: "条目审核与恢复" });
  await expect(recovery).toBeVisible();

  // The correction form starts from the saved original query and year.
  const title = recovery.getByRole("textbox", { name: "标题", exact: true });
  const year = recovery.getByRole("spinbutton", { name: "年份", exact: true });
  await expect(title).toHaveValue("YearRecovery");
  await expect(year).toHaveValue("2025");

  await recovery.getByRole("button", { name: "搜索元数据" }).click();
  await expect(page.getByText("未找到匹配作品", { exact: true })).toBeVisible();
  await expect(recovery.getByText("当前条件没有找到合适候选")).toHaveCount(0);
  await expect(
    recovery.getByRole("radio", { name: /保留当前搜索条件/ }),
  ).toBeEnabled();

  // An out-of-range year is refused by the real API before any Provider
  // call; the card must name the year rule and the correction instead of a
  // generic refusal, keep the typed input and save nothing.
  await year.fill("1869");
  const rejectedSearch = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/metadata-search`,
  );
  await recovery.getByRole("button", { name: "搜索元数据" }).click();
  expect((await rejectedSearch).status()).toBe(400);
  await expect(recovery.getByText(/本次搜索没有完成/)).toBeVisible();
  await expect(recovery.getByText(/1870–2100/)).toBeVisible();
  expect(await probeCalls(request)).not.toContainEqual(
    expect.objectContaining({ year: 1869 }),
  );
  expect(
    commands.filter(
      (command) =>
        command.method === "POST" &&
        command.path.endsWith("/recovery/decision"),
    ),
  ).toHaveLength(0);

  // The edited year 2024 is submitted exactly as typed; only that year's
  // candidate is grounded.
  await year.fill("2024");
  const firstSearch = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/metadata-search`,
  );
  await recovery.getByRole("button", { name: "搜索元数据" }).click();
  expect((await firstSearch).status()).toBe(200);
  await expect(
    recovery.getByRole("radio", { name: /TMDB #733/ }),
  ).toBeVisible();
  expect(await probeCalls(request)).toContainEqual({
    mediaType: "movie",
    title: "YearRecovery",
    year: 2024,
  });

  // Clearing the year invalidates the previous result and its selection, and
  // the explicit null reaches the Provider instead of the original 2025 (whose
  // search really returns nothing).
  await year.fill("");
  await recovery.getByRole("button", { name: "搜索元数据" }).click();
  await expect(recovery.getByRole("radio", { name: /TMDB #733/ })).toHaveCount(
    0,
  );
  await expect(
    recovery.getByRole("radio", { name: /TMDB #734/ }),
  ).toBeVisible();
  expect(await probeCalls(request)).toContainEqual({
    mediaType: "movie",
    title: "YearRecovery",
    year: null,
  });

  // Saving the cleared-year candidate re-analyzes through the same Provider.
  await recovery.getByRole("radio", { name: /TMDB #734/ }).check();
  const decision = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/decision`,
  );
  const continuation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/tasks/${seeded.taskId}/items/${seeded.itemId}/recovery/continue`,
  );
  await recovery.getByRole("button", { name: "保存并重新分析" }).click();
  expect((await decision).status()).toBe(200);
  expect((await continuation).status()).toBe(202);

  const searchBodies = commands
    .filter(
      (command) =>
        command.method === "POST" &&
        command.path.endsWith("/recovery/metadata-search"),
    )
    .map((command) => command.body);
  expect(searchBodies).toEqual([
    {
      expectedCheckpointVersion: expect.any(String),
      query: "YearRecovery",
      mediaType: "movie",
      year: 2025,
    },
    {
      expectedCheckpointVersion: expect.any(String),
      query: "YearRecovery",
      mediaType: "movie",
      year: 1869,
    },
    {
      expectedCheckpointVersion: expect.any(String),
      query: "YearRecovery",
      mediaType: "movie",
      year: 2024,
    },
    {
      expectedCheckpointVersion: expect.any(String),
      query: "YearRecovery",
      mediaType: "movie",
      year: null,
    },
  ]);
  const decisionBodies = commands
    .filter(
      (command) =>
        command.method === "POST" &&
        command.path.endsWith("/recovery/decision"),
    )
    .map((command) => command.body);
  expect(decisionBodies.at(-1)).toMatchObject({
    kind: "metadata_correction",
    query: "YearRecovery",
    year: null,
    mediaType: "movie",
    providerId: "734",
  });

  // The real Worker analysis completes on the same Task; the source stays in
  // place because a search and a saved decision never execute media work.
  const analysis = await (
    await request.post(
      `${BASE}/__harness__/run-task-item-recovery-worker?itemId=${encodeURIComponent(
        seeded.itemId,
      )}`,
    )
  ).json();
  expect(analysis).toMatchObject({ ran: true, analysisCompleted: true });
  const state = await (
    await request.get(
      `${BASE}/__harness__/task-item-recovery-state?itemId=${encodeURIComponent(seeded.itemId)}`,
    )
  ).json();
  expect(state).toMatchObject({ taskId: seeded.taskId, sourceExists: true });
});

test("the Files dialog search submits the current year and completes the corrected journey", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  const before = await probeFileState(request, PROBE_FILE);
  expect(before).toEqual({ sourceExists: true, destinationTargets: [] });

  await openProbeDirectory(page);
  await page.getByRole("checkbox", { name: `选择 ${PROBE_FILE}` }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get("organizeDiscovery");
  expect(discoveryId).toBeTruthy();
  await driveDiscoveryFor(page, request, discoveryId as string);
  // The Files entry lands on its shared overview first; the exact source is
  // one row there and opens the ordinary per-file review in place.
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await expect(overview).toBeVisible({ timeout: 30_000 });
  await overview.getByRole("button", { name: `查看 ${PROBE_FILE}` }).click();
  // The probe source matches its own rule, so the analysis reaches the real
  // Metadata correction card without a Recognition step.
  await expect(card.getByText("修正作品搜索")).toBeVisible({ timeout: 30_000 });

  const title = card.getByLabel("搜索标题");
  const year = card.getByLabel("年份（可留空）");
  await expect(title).toHaveValue("DialogYear");
  await expect(year).toHaveValue("2025");

  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 520 });
  const search = card.getByRole("button", { name: "搜索元数据" });
  await search.click();
  const noMatch = page.getByText("未找到匹配作品", { exact: true });
  await expect(noMatch).toBeVisible();
  await expect(
    page.locator(".mf-storage-success-feedback").filter({ has: noMatch }),
  ).toHaveCSS("position", "fixed");
  await expect(card.getByText("决定与重新分析状态")).toHaveCount(0);
  await expect(card.getByText("搜索结果（0 项）")).toHaveCount(0);
  await expect(title).toHaveValue("DialogYear");
  await expect(year).toHaveValue("2025");
  await expect(noMatch).toHaveCount(0, { timeout: 6_000 });
  await page.setViewportSize(viewport ?? { width: 1280, height: 720 });

  await year.fill("2024");
  await card.getByRole("button", { name: "搜索元数据" }).click();
  const yearCandidate = card.getByRole("radio", {
    name: /DialogYear \(2024\)/,
  });
  await expect(yearCandidate).toBeVisible({ timeout: 30_000 });
  expect(await probeCalls(request)).toContainEqual({
    mediaType: "movie",
    title: "DialogYear",
    year: 2024,
  });

  await year.fill("");
  await card.getByRole("button", { name: "搜索元数据" }).click();
  await expect(
    card.getByRole("radio", { name: /DialogYear \(2024\)/ }),
  ).toHaveCount(0);
  const clearedCandidate = card.getByRole("radio", { name: /DialogYear 电影/ });
  await expect(clearedCandidate).toBeVisible();
  expect(await probeCalls(request)).toContainEqual({
    mediaType: "movie",
    title: "DialogYear",
    year: null,
  });

  await clearedCandidate.check();
  await saveDialogDecision(page, card);
  const decisionBodies = commands
    .filter(
      (command) =>
        command.method === "POST" &&
        command.path.endsWith("/recovery/decision"),
    )
    .map((command) => command.body);
  expect(decisionBodies.at(-1)).toMatchObject({
    kind: "metadata_correction",
    query: "DialogYear",
    year: null,
    mediaType: "movie",
    providerId: "732",
  });
  // The saved correction and its analysis execute nothing.
  expect(await probeFileState(request, PROBE_FILE)).toEqual(before);

  await driveDiscoveryFor(page, request, discoveryId as string);
  // The resolved file returns to the same overview with its exact read-back.
  await expect(overview).toBeVisible({ timeout: 30_000 });
  await expect(
    overview.getByRole("heading", { name: "整理方案已更新" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    overview.getByRole("button", { name: `查看 ${PROBE_FILE}` }),
  ).toContainText("可确认");
  expect(
    commands.filter(
      (command) =>
        command.method === "POST" &&
        /\/organize\/previews\/[^/]+\/execute$/.test(command.path),
    ),
  ).toHaveLength(0);
  expect(await probeFileState(request, PROBE_FILE)).toEqual(before);
});

test("a wrong same-name candidate reaches the Task Center with its saved correction", async ({
  page,
  request,
}) => {
  test.setTimeout(360_000);
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  const before = await seasonProbeFileState(request);
  expect(before).toEqual({ sourceExists: true, destinationTargets: [] });

  // The Files journey admits the dedicated Season-probe source through the
  // real organize entry; its pinned two-request policy can verify neither
  // same-title candidate, so both stay an explicit operator choice.
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files/);
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "SeasonProbe", exact: true }).click();
  const probeCheckbox = page.getByRole("checkbox", {
    name: `选择 ${SEASON_PROBE_FILE}`,
  });
  await expect(probeCheckbox).toBeVisible();
  await probeCheckbox.check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get("organizeDiscovery");
  expect(discoveryId).toBeTruthy();
  await driveDiscoveryFor(page, request, discoveryId as string);
  // The Files entry lands on its shared overview first; the exact source is
  // one row there and opens the ordinary per-file review in place.
  const seasonOverview = card.getByRole("region", { name: "本次整理概览" });
  await expect(seasonOverview).toBeVisible({ timeout: 30_000 });
  await seasonOverview
    .getByRole("button", { name: `查看 ${SEASON_PROBE_FILE}` })
    .click();
  await expect(card.getByText("确认作品")).toBeVisible({
    timeout: 30_000,
  });
  expect(await seasonProbeFileState(request)).toEqual(before);

  // The operator deliberately picks the 2024 identity; its re-analysis proves
  // the work has no Season 4 and keeps the same file editable for correction.
  await card
    .getByRole("radio", { name: /黑袍纠察队 · 2024.*TMDB #831/ })
    .check();
  await saveDialogDecision(page, card);
  await driveDiscoveryFor(page, request, discoveryId as string);
  await expect(card.getByText("修正作品搜索")).toBeVisible({ timeout: 30_000 });
  await expect(
    card.getByText(/上次修正未通过验证：Season 4 is not available/),
  ).toBeVisible();
  await expect(card.getByLabel("搜索标题")).toHaveValue(SEASON_PROBE_TITLE);
  await expect(card.getByLabel("年份（可留空）")).toHaveValue("2024");
  await expect(card.getByLabel("作品类型")).toHaveValue("tv");
  expect(await seasonProbeFileState(request)).toEqual(before);

  // Close the dialog and continue the same file in the Task Center.
  await card.getByRole("button", { name: "关闭整理弹窗" }).click();
  await expect(card).toHaveCount(0);
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await expect(page).toHaveURL(/\/operations$/);
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const problemFiles = page.getByRole("region", { name: "问题文件" });
  const sourceItem = problemFiles
    .getByRole("listitem")
    .filter({ hasText: SEASON_PROBE_FILE });
  await findAttentionEntry(page, problemFiles, sourceItem);
  await expect(sourceItem).toHaveCount(1);
  await sourceItem.getByRole("button").click();
  const recovery = page
    .getByRole("dialog", { name: "运行详情" })
    .getByRole("region", { name: "条目审核与恢复" });
  await expect(recovery).toBeVisible();

  // The Task Center's first render reads the decision the Files dialog
  // already loaded for this exact item: saved title, year, TV type and the
  // failure reason — never an empty movie form.
  await expect(
    recovery.getByRole("textbox", { name: "标题", exact: true }),
  ).toHaveValue(SEASON_PROBE_TITLE);
  await expect(
    recovery.getByRole("spinbutton", { name: "年份", exact: true }),
  ).toHaveValue("2024");
  await expect(recovery.getByLabel("作品类型")).toHaveValue("tv");
  await expect(
    recovery.getByText("Season 4 is not available for '黑袍纠察队' (2024)", {
      exact: true,
    }),
  ).toBeVisible();
  const saveCorrection = recovery.getByRole("button", {
    name: "保存并重新分析",
  });
  // A rejected candidate is evidence, not an already selected correction.
  await expect(saveCorrection).toBeDisabled();

  // Resolve this exact TaskItem for the durable engine passes below. The
  // opened detail address names the exact run and item, and the same Task's
  // own file page must return that identity and its source.
  const opened = new URL(page.url());
  const problemRunId = opened.searchParams.get("run") ?? "";
  const openedItemId = opened.searchParams.get("item") ?? "";
  expect(problemRunId).not.toBe("");
  expect(openedItemId).not.toBe("");
  const problemItems = await adminGet(
    request,
    `/api/operations/runs/${problemRunId}/problem-items?problem=metadata&limit=20`,
  );
  const probeItem = (
    (problemItems["items"] as Record<string, unknown>[] | undefined) ?? []
  ).find(
    (item) => String(item["itemId"] ?? item["item_id"] ?? "") === openedItemId,
  );
  expect(probeItem).toBeTruthy();
  expect(
    String(
      probeItem?.["sourcePath"] ?? probeItem?.["source_path"] ?? "",
    ).endsWith(SEASON_PROBE_FILE),
  ).toBe(true);
  const itemId = openedItemId;

  // Only the year is cleared; the saved title and TV type stay. The save and
  // its zero-mutation re-analysis stay on the same Task with no file effect.
  const yearInput = recovery.getByRole("spinbutton", {
    name: "年份",
    exact: true,
  });
  await yearInput.fill("");
  await recovery.getByRole("button", { name: "搜索元数据" }).click();
  await recovery.getByRole("radio", { name: /保留当前搜索条件/ }).check();
  await expect(saveCorrection).toBeEnabled();
  // Assert the Worker search separately from the explicit form search.
  await clearProbeCalls(request);
  const decision = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/decision$/.test(new URL(response.url()).pathname),
  );
  const continuation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/continue$/.test(new URL(response.url()).pathname),
  );
  await saveCorrection.click();
  const decisionBody = (await decision).request().postDataJSON() as Record<
    string,
    unknown
  >;
  expect(decisionBody).toMatchObject({
    kind: "metadata_correction",
    query: SEASON_PROBE_TITLE,
    year: null,
    mediaType: "tv",
  });
  expect(decisionBody).not.toHaveProperty("providerId");
  expect((await continuation).status()).toBe(202);

  // The unbounded re-search reaches the Provider without the filename year.
  await advanceRecoveryItem(request, itemId);
  const wrongIdentity = recovery.getByRole("radio", {
    name: /黑袍纠察队 · 2024.*TMDB #831/,
  });
  const correctIdentity = recovery.getByRole("radio", {
    name: /黑袍纠察队 · 2019.*TMDB #832/,
  });
  await expect(wrongIdentity).toBeVisible({
    timeout: 60_000,
  });
  await expect(correctIdentity).toBeVisible();
  expect(await probeCalls(request)).toContainEqual({
    mediaType: "tv",
    title: SEASON_PROBE_TITLE,
    year: null,
  });

  // The 2019 identity owns Season 4 E01: choosing it prepares the real
  // summary on the same Task.
  await correctIdentity.check();
  const secondDecision = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/decision$/.test(new URL(response.url()).pathname),
  );
  const secondContinuation = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/recovery\/continue$/.test(new URL(response.url()).pathname),
  );
  await recovery.getByRole("button", { name: "保存并重新分析" }).click();
  const secondBody = (await secondDecision).request().postDataJSON() as Record<
    string,
    unknown
  >;
  expect(secondBody).toMatchObject({ kind: "metadata", candidateRank: 2 });
  expect((await secondContinuation).status()).toBe(202);
  await advanceRecoveryItem(request, itemId);

  // The pending summary is readable in the same Task Center panel. The search,
  // both saves and both re-analyses changed no source or destination file and
  // executed nothing, and the Provider never received the filename year.
  await expect(
    recovery.getByRole("region", { name: "新计划摘要" }),
  ).toBeVisible({ timeout: 60_000 });
  expect(await seasonProbeFileState(request)).toEqual(before);
  expect(
    commands.filter(
      (command) =>
        command.method === "POST" &&
        /\/organize\/previews\/[^/]+\/execute$/.test(command.path),
    ),
  ).toHaveLength(0);
  expect(await probeCalls(request)).not.toContainEqual(
    expect.objectContaining({ year: 2024 }),
  );
});

test("Files verifies episode-only TV in season one and defaults correction to TV", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const readyFile = "剧名 EP55.mkv";
  const missingFile = "误写剧名 EP56.mkv";
  await request.post(`${BASE}/__harness__/register-manual-worker`);
  await clearProbeCalls(request);
  await connect(page);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await page.getByRole("button", { name: "EpisodeProbe", exact: true }).click();
  for (const name of [readyFile, missingFile]) {
    await page.getByRole("checkbox", { name: `选择 ${name}` }).check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get(
    "organizeDiscovery",
  )!;
  const firstPreview = await driveDiscoveryFor(page, request, discoveryId);

  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await expect(
    overview.getByRole("button", { name: `查看 ${readyFile}` }),
  ).toContainText("可确认");
  const calls = await probeCalls(request);
  expect(calls).toHaveLength(4);
  expect(calls).toEqual(
    expect.arrayContaining([
      { mediaType: "tv", title: "剧名", year: null },
      { providerId: "833", season: 1 },
      { mediaType: "tv", title: "误写剧名", year: null },
      { providerId: "834", season: 1 },
    ]),
  );

  await overview.getByRole("button", { name: `查看 ${missingFile}` }).click();
  await expect(card.getByText("修正作品搜索")).toBeVisible();
  await expect(card.getByLabel("作品类型")).toHaveValue("tv");
  await expect(
    card.getByText(/^上次修正未通过验证：.*Season 1 .*missing episode\(s\) 56/),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 640 });
  await card.getByLabel("作品类型").scrollIntoViewIfNeeded();
  await card.screenshot({
    path: testInfo.outputPath("episode-correction-narrow.png"),
  });
  await card.getByLabel("搜索标题").fill("剧名");
  await card.getByRole("button", { name: "搜索元数据" }).click();
  await card.getByRole("radio", { name: /剧名 \(2020\).*剧集/ }).check();
  await saveDialogDecision(page, card);
  expect(await driveDiscoveryFor(page, request, discoveryId)).not.toBe(
    firstPreview,
  );
  await expect(
    overview.getByRole("heading", { name: "整理方案已更新" }),
  ).toBeVisible();
  await expect(
    overview.getByRole("button", { name: `查看 ${missingFile}` }),
  ).toContainText("可确认");

  await page.setViewportSize({ width: 1280, height: 720 });
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText(
    "Season 01/剧名 - S01E55 - Episode 55.mkv",
  );
  await expect(targets).toContainText(
    "Season 01/剧名 - S01E56 - Episode 56.mkv",
  );
  await card.screenshot({
    path: testInfo.outputPath("episode-targets-desktop.png"),
  });

  await card.getByRole("button", { name: "确认整理 2 项" }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files\?.*run=/);
  const taskId = new URL(page.url()).searchParams.get("run");
  const worker = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({
    completed: true,
    taskId,
    itemCount: 2,
    status: "completed",
  });
  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(
    detail
      .getByRole("region", { name: "文件结果" })
      .getByText("成功2", { exact: true }),
  ).toBeVisible();
});

test("Files verifies titled episode suffixes before offering confirmation", async ({
  page,
  request,
}, testInfo) => {
  const files = ["01", "45", "44"].map(
    (episode) => `父母爱情.H265.1080P.未删减版.${episode}.mkv`,
  );
  const fileState = async (name: string) =>
    adminGet(
      request,
      `/__harness__/manual-file-state?file=${encodeURIComponent(`EpisodeProbe/TitleTail/${name}`)}`,
    );
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await openOrganizingSource(page);
  await page.getByRole("button", { name: "EpisodeProbe", exact: true }).click();
  await page.getByRole("button", { name: "TitleTail", exact: true }).click();
  for (const file of files) {
    await page
      .getByRole("checkbox", { name: `选择 ${file}`, exact: true })
      .check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const id = await driveDiscoveryFor(
    page,
    request,
    new URL(page.url()).searchParams.get("organizeDiscovery")!,
  );
  const preview = (await adminGet(
    request,
    `/api/operations/organize/previews/${encodeURIComponent(id)}`,
  )) as {
    executionCandidateItemIds: string[];
    items: Array<{ source: { path: string }; itemId: string; plan: unknown }>;
  };
  const itemFor = (file: string) =>
    preview.items.find((item) => item.source.path.endsWith(`/${file}`))!;
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  for (const [file, episode] of [
    [files[0]!, 1],
    [files[1]!, 45],
  ] as const) {
    const item = itemFor(file);
    expect(preview.executionCandidateItemIds).toContain(item.itemId);
    expect(item.plan).toMatchObject({
      analysis: {
        parse: { season: null, episodes: [] },
        metadata: {
          identity: {
            mediaType: "tv",
            title: "父母爱情",
            season: 1,
            episodes: [episode],
          },
        },
      },
    });
    await expect(
      overview.getByRole("button", { name: `查看 ${file}` }),
    ).toContainText("可确认");
  }
  expect(preview.executionCandidateItemIds).toHaveLength(2);
  expect(itemFor(files[2]!).plan).toMatchObject({
    destination: null,
    analysis: { metadata: { identity: { title: "父母爱情", episodes: [] } } },
  });
  await overview.getByRole("button", { name: `查看 ${files[2]}` }).click();
  await expect(
    card.getByText(/TMDB 第 1 季缺少第 44 集/).first(),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 680 });
  await card.screenshot({
    path: testInfo.outputPath("title-tail-missing-episode-narrow.png"),
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText("Season 01/父母爱情 - S01E01");
  await expect(targets).toContainText("Season 01/父母爱情 - S01E45");
  await expect(
    card.getByRole("button", { name: "确认整理 2 项" }),
  ).toBeEnabled();
  await card.screenshot({
    path: testInfo.outputPath("title-tail-preview-desktop.png"),
  });
  expect(await probeCalls(request)).toEqual(
    expect.arrayContaining([
      { mediaType: "movie", title: "父母爱情", year: null },
      { mediaType: "tv", title: "父母爱情", year: null },
      { providerId: "858", season: 1 },
    ]),
  );
  expect(
    commands.filter((command) => /\/execute$/.test(command.path)),
  ).toHaveLength(0);
  for (const file of files) {
    expect(await fileState(file)).toEqual({
      sourceExists: true,
      destinationTargets: [],
    });
  }
});

test("Files analyzes a 115 episode folder and confirms readiness without moving media", async ({
  page,
  request,
}, testInfo) => {
  const folder = "匆匆那年 (2014)";
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await openOrganizingSource(page);
  await page.getByRole("button", { name: "EpisodeProbe", exact: true }).click();
  await page
    .getByRole("checkbox", { name: `选择 ${folder}`, exact: true })
    .check();
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const id = await driveDiscoveryFor(
    page,
    request,
    new URL(page.url()).searchParams.get("organizeDiscovery")!,
  );
  const preview = (await adminGet(
    request,
    `/api/operations/organize/previews/${encodeURIComponent(id)}`,
  )) as {
    executionCandidateItemIds: string[];
    items: Array<{ source: { path: string }; itemId: string; plan: unknown }>;
  };
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  expect(preview.executionCandidateItemIds).toHaveLength(2);
  for (const [suffix, episode] of [
    ["01", 1],
    ["16", 16],
  ] as const) {
    const name = `115___${suffix}.mp4`;
    const path = `EpisodeProbe/${folder}/${name}`;
    const item = preview.items.find((entry) => entry.source.path === path)!;
    expect(preview.executionCandidateItemIds).toContain(item.itemId);
    expect(item.plan).toMatchObject({
      analysis: {
        parse: { titleCandidate: "匆匆那年", year: 2014, episodes: [] },
        metadata: {
          identity: {
            providerId: "66616",
            title: "匆匆那年",
            year: 2014,
            season: 1,
            episodes: [episode],
          },
        },
      },
    });
    await expect(
      overview.getByRole("button", { name: `查看 ${name}` }),
    ).toContainText("可确认");
  }
  await overview.getByRole("button", { name: "查看 115___17.mp4" }).click();
  await expect(
    card.getByText(/TMDB 第 1 季缺少第 17 集/).first(),
  ).toBeVisible();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText("Season 01/匆匆那年 - S01E01");
  await expect(targets).toContainText("Season 01/匆匆那年 - S01E16");
  await expect(
    card.getByRole("button", { name: "确认整理 2 项" }),
  ).toBeEnabled();
  await card.screenshot({ path: testInfo.outputPath("115-preview.png") });
  expect(await probeCalls(request)).toEqual(
    expect.arrayContaining([
      { mediaType: "movie", title: "匆匆那年", year: 2014 },
      { mediaType: "tv", title: "匆匆那年", year: 2014 },
      { providerId: "66616", season: 1 },
    ]),
  );
  expect(
    commands.filter((command) => /\/execute$/.test(command.path)),
  ).toHaveLength(0);
  for (const suffix of ["01", "16", "17"]) {
    const path = `EpisodeProbe/${folder}/115___${suffix}.mp4`;
    expect(
      await adminGet(
        request,
        `/__harness__/manual-file-state?file=${encodeURIComponent(path)}`,
      ),
    ).toEqual({ sourceExists: true, destinationTargets: [] });
  }
});

test("Task Center verifies explicit episodes and keeps chosen works on numbering failures", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const first = "棋魂.2020.EP01.mp4";
  const cases = [
    { file: "他剧.EP02.mp4", target: "S01E02", season: 1, episode: 2 },
    { file: "他剧.EP36.mp4", target: "S01E36", season: 1, episode: 36 },
    { file: "他剧.S02E03.mp4", target: "S02E03", season: 2, episode: 3 },
    { file: "8.mp4", target: "S02E04", season: 2, episode: 4 },
    { file: "99.mkv", target: "数字电影", season: null, episode: null },
    { file: "他剧.EP37.mp4", problem: /Season 1 .*missing episode\(s\) 37/ },
    { file: "2.mp4", problem: /无法从 TMDB 确定唯一常规季/ },
  ];
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await connect(page);
  const commands = recordCommands(page);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await page
    .getByRole("button", { name: "NumericEpisodes", exact: true })
    .click();
  for (const file of [first, ...cases.map((value) => value.file)]) {
    await page.getByRole("checkbox", { name: `选择 ${file}` }).check();
  }
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get(
    "organizeDiscovery",
  )!;
  const initialId = await driveDiscoveryFor(page, request, discoveryId);
  const readPreview = async (id: string) =>
    (await adminGet(request, `/api/operations/organize/previews/${id}`)) as {
      configurationSnapshotId: string;
      intentVersion: number;
      executionCandidateItemIds: string[];
      items: Array<{
        itemId: string;
        source: { filename: string };
        status: string;
        plan: { destination: { storageRelativePath: string } | null };
      }>;
    };
  const initial = await readPreview(initialId);
  expect(
    initial.items
      .filter((item) => item.status === "previewed")
      .map((item) => item.source.filename),
  ).toEqual([first]);
  expect(
    initial.items.find((item) => item.source.filename === "2.mp4"),
  ).toMatchObject({
    status: "blocked",
    plan: { analysis: { parse: { season: null, episode: null } } },
  });
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await card.getByRole("button", { name: /整批复核/ }).click();
  await expect(card.getByRole("region", { name: "来源与目标" })).toContainText(
    "S01E01",
  );
  await card.getByRole("button", { name: "确认整理 1 项" }).click();
  await expect(page).toHaveURL(/run=/);
  const taskId = new URL(page.url()).searchParams.get("run")!;
  const worker = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({ taskId, itemCount: 1 });
  const detail = page.getByRole("dialog", { name: "运行详情" });
  const results = detail.getByRole("region", { name: "文件结果" });
  await expect(results.getByText("成功1", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "关闭详情" }).click();
  await page.getByRole("link", { name: "任务中心", exact: true }).click();
  await page.getByRole("button", { name: "需要处理", exact: true }).click();
  const problemFiles = page.getByRole("region", { name: "问题文件" });
  const recovery = detail.getByRole("region", { name: "条目审核与恢复" });
  const summary = detail.getByRole("region", { name: "新计划摘要" });
  const targets = new Set<string>();
  await clearProbeCalls(request);

  for (const probe of cases) {
    const row = problemFiles.getByRole("listitem").filter({
      hasText: new RegExp(
        `(?:^|[^\\d])${probe.file.replace(".", "\\.")}(?![\\w.])`,
      ),
    });
    await findAttentionEntry(page, problemFiles, row);
    await row.getByRole("button").click();
    expect(new URL(page.url()).searchParams.get("run")).toBe(taskId);
    const itemId = new URL(page.url()).searchParams.get("item")!;
    const title = probe.file === "99.mkv" ? "数字电影" : "棋魂";
    await recovery
      .getByRole("textbox", { name: "标题", exact: true })
      .fill(title);
    await recovery
      .getByRole("spinbutton", { name: "年份", exact: true })
      .fill("2020");
    await recovery.getByRole("button", { name: "搜索元数据" }).click();
    await recovery.getByRole("radio", { name: new RegExp(title) }).check();
    await saveDialogDecision(page, recovery);
    await advanceRecoveryItem(request, itemId);
    const discovery = await adminGet(
      request,
      `/api/operations/organize/discoveries/${discoveryId}`,
    );
    const previewId = String(discovery.previewId);
    const preview = await readPreview(previewId);
    expect(preview.configurationSnapshotId).toBe(
      initial.configurationSnapshotId,
    );
    const item = preview.items.find(
      (value) => value.source.filename === probe.file,
    )!;
    if (probe.target) {
      expect(item).toMatchObject({
        status: "previewed",
        plan: {
          analysis: {
            metadata: {
              identity: { season: probe.season, episode: probe.episode },
            },
          },
        },
      });
      const target = item.plan.destination!.storageRelativePath;
      expect(target).toContain(probe.target);
      expect(targets.has(target)).toBe(false);
      targets.add(target);
      await expect(summary).toContainText(target);
      await expect(
        summary.getByRole("checkbox", { name: `选择 ${probe.file}` }),
      ).toBeEnabled();
      if (probe.episode === 2) {
        const confirmation = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname ===
              `/api/operations/organize/previews/${previewId}/execute`,
        );
        await summary
          .getByRole("button", { name: "确认继续整理 1 项" })
          .click();
        const admitted = await confirmation;
        expect(admitted.ok()).toBe(true);
        expect(admitted.request().postDataJSON().itemIds).toEqual([
          item.itemId,
        ]);
        const executed = await request.post(
          `${BASE}/__harness__/run-manual-worker`,
        );
        expect(executed.ok()).toBe(true);
        expect(await executed.json()).toMatchObject({ taskId, itemCount: 1 });
      }
      if (probe.episode === 36) {
        await summary.screenshot({
          path: testInfo.outputPath("verified-episodes-desktop.png"),
        });
      }
    } else {
      expect(item.status).toBe("blocked");
      expect(item.plan.destination).toBeNull();
      expect(preview.executionCandidateItemIds).not.toContain(item.itemId);
      await expect(detail.getByText(probe.problem!).first()).toBeVisible();
      await expect(
        summary.getByRole("button", { name: /确认继续整理/ }),
      ).toHaveCount(0);
      if (probe.file === "他剧.EP37.mp4") {
        await expect(
          recovery.getByText(/请核对所选剧集和文件的季集标记/),
        ).toBeVisible();
        await page.setViewportSize({ width: 390, height: 680 });
        await recovery.screenshot({
          path: testInfo.outputPath("unverified-episode-narrow.png"),
        });
        await page.setViewportSize({ width: 1280, height: 720 });
      } else {
        await expect(
          detail.getByText(/请补全文件名中的季集标记/).first(),
        ).toBeVisible();
        const denied = await request.post(
          `${BASE}/api/operations/organize/previews/${previewId}/execute`,
          {
            headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
            data: {
              itemIds: [item.itemId],
              expectedIntentVersion: preview.intentVersion,
              confirmation: true,
            },
          },
        );
        expect(denied.status()).toBe(409);
      }
    }
    await expect(results.getByText("成功2", { exact: true })).toBeVisible();
    await detail.getByRole("button", { name: "关闭详情" }).click();
  }
  const follows = await probeCalls(request);
  expect(follows).toEqual(
    expect.arrayContaining([
      { providerId: "112217", season: 1 },
      { providerId: "112217", season: 2 },
    ]),
  );
  expect(
    commands.filter(
      (command) => command.method === "POST" && /\/execute$/.test(command.path),
    ),
  ).toHaveLength(2);
});

test("Files previews a verified episode total and blocks an incorrect total", async ({
  page,
  request,
}, testInfo) => {
  const folder = "美顺与长生 (2025) [tmdbid-286160]";
  const valid = "美顺与长生 1080P 1_3 - 国语中字.mp4";
  const wrong = "美顺与长生 1080P 1_4.mp4";
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await page
    .getByRole("button", { name: "NumericEpisodes", exact: true })
    .click();
  await page.getByRole("checkbox", { name: `选择 ${folder}` }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  await driveDiscoveryFor(
    page,
    request,
    new URL(page.url()).searchParams.get("organizeDiscovery")!,
  );
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await expect(
    overview.getByRole("button", { name: `查看 ${valid}` }),
  ).toContainText("可确认");
  await overview.getByRole("button", { name: `查看 ${wrong}` }).click();
  await expect(
    card.getByText(/TMDB 没有共 4 集且包含第 1 集的季/).first(),
  ).toBeVisible();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await card.getByRole("button", { name: /整批复核/ }).click();
  await expect(card.getByRole("region", { name: "来源与目标" })).toContainText(
    "美顺与长生 - S01E01 - Episode 1.mp4",
  );
  await expect(
    card.getByRole("button", { name: "确认整理 1 项" }),
  ).toBeEnabled();
  const passes = [
    { providerId: "286160" },
    { providerId: "286160", season: 1 },
    { providerId: "286160", season: 2 },
  ];
  expect(await probeCalls(request)).toEqual([...passes, ...passes]);
  expect(commands.some((command) => /\/execute$/.test(command.path))).toBe(
    false,
  );
  await card.screenshot({
    path: testInfo.outputPath("verified-total-desktop.png"),
  });
  await page.setViewportSize({ width: 390, height: 680 });
  await card.screenshot({
    path: testInfo.outputPath("verified-total-narrow.png"),
  });
});

test("tagged folders require a season for every bare number in a multi-season series", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const folder = "美顺与长生 [tmdbid-286160] [cinedock-任务ID]";
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await page
    .getByRole("button", { name: /source/ })
    .first()
    .click();
  await page
    .getByRole("button", { name: "NumericEpisodes", exact: true })
    .click();
  await page.getByRole("checkbox", { name: `选择 ${folder}` }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const previewId = await driveDiscoveryFor(
    page,
    request,
    new URL(page.url()).searchParams.get("organizeDiscovery")!,
  );
  const preview = (await adminGet(
    request,
    `/api/operations/organize/previews/${previewId}`,
  )) as {
    executionCandidateItemIds: string[];
    items: Array<{ source: { path: string }; itemId: string; plan: unknown }>;
  };
  expect(preview.items).toHaveLength(5);
  const itemFor = (relative: string) =>
    preview.items.find(
      (item) => item.source.path === `NumericEpisodes/${folder}/${relative}`,
    )!;
  const ready = itemFor("第一季/09.mp4");
  expect(ready).toMatchObject({
    status: "previewed",
    plan: {
      destination: { storageRelativePath: expect.stringContaining("S01E09") },
      analysis: {
        metadata: {
          identity: {
            providerId: "286160",
            season: 1,
            episode: 9,
            matchedBy: "directory_tmdb_id",
          },
        },
      },
    },
  });
  expect(preview.executionCandidateItemIds).toEqual([ready.itemId]);
  for (const number of [5, 9, 12, 77]) {
    const item = itemFor(`${String(number).padStart(2, "0")}.mp4`);
    expect(item).toMatchObject({
      status: "blocked",
      plan: {
        destination: null,
        analysis: {
          metadata: {
            identity: { providerId: "286160", season: null, episodes: [] },
            match: {
              reasons: [
                expect.stringContaining(`第 ${number} 集的编号不能确定`),
              ],
            },
          },
        },
      },
    });
    expect(preview.executionCandidateItemIds).not.toContain(item.itemId);
  }
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  await overview.getByRole("button", { name: "查看 12.mp4" }).click();
  await expect(card.getByText(/第 12 集的编号不能确定/).first()).toBeVisible();
  await expect(card.getByText(/请补充季号/).first()).toBeVisible();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  await expect(targets).toContainText("S01E09");
  await expect(
    card.getByRole("button", { name: "确认整理 1 项" }),
  ).toBeEnabled();
  const calls = await probeCalls(request);
  expect(calls.filter((call) => call.season === undefined)).toEqual(
    Array.from({ length: 5 }, () => ({ providerId: "286160" })),
  );
  expect(calls.filter((call) => call.season !== undefined)).toEqual([
    { providerId: "286160", season: 1 },
  ]);
  expect(commands.some((command) => /\/execute$/.test(command.path))).toBe(
    false,
  );
});

test("Files verifies weak season and episode evidence and keeps alternate copies separate", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(90_000);
  const root = "SeasonCandidates";
  const multi = "雾港 (2022)";
  const titled = `${multi} 第二季`;
  const normal = `${titled}/35.mp4`;
  const high = `${titled}/35高码.mp4`;
  const independent = `${multi}/Season 02/22.mp4`;
  const single = "灯塔笔记 (2023)/22.mp4";
  const ambiguous = `${multi}/22.mp4`;
  const missing = `${multi}/Season 02/99.mp4`;
  const conflicting = `${titled}/雾港.2022.S01E22.mp4`;
  const unavailable = "迟到的信 (2024) 第二季/22.mp4";
  const files = [
    normal,
    high,
    independent,
    single,
    ambiguous,
    missing,
    conflicting,
    unavailable,
  ];
  const fileState = async (file: string) =>
    (await adminGet(
      request,
      `/__harness__/manual-file-state?file=${encodeURIComponent(`${root}/${file}`)}`,
    )) as { sourceExists: boolean; destinationTargets: string[] };
  const readPreview = async () => {
    await expect(page).toHaveURL(/organizeDiscovery=/);
    const id = await driveDiscoveryFor(
      page,
      request,
      new URL(page.url()).searchParams.get("organizeDiscovery")!,
    );
    return (await adminGet(
      request,
      `/api/operations/organize/previews/${id}`,
    )) as {
      executionCandidateItemIds: string[];
      items: Array<{
        source: { path: string };
        itemId: string;
        plan: { destination: { storageRelativePath: string } | null };
      }>;
    };
  };

  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await clearProbeCalls(request);
  await connect(page);
  const commands = recordCommands(page);
  await openOrganizingSource(page);
  await page.getByRole("checkbox", { name: `选择 ${root}` }).check();
  await page.getByRole("button", { name: "批量整理" }).click();

  const preview = await readPreview();
  expect(preview.items).toHaveLength(files.length);
  const itemFor = (file: string) =>
    preview.items.find((item) => item.source.path === `${root}/${file}`)!;
  for (const [file, title, season, episode] of [
    [normal, "雾港", 2, 35],
    [high, "雾港", 2, 35],
    [independent, "雾港", 2, 22],
    [single, "灯塔笔记", 4, 22],
  ] as const) {
    expect(itemFor(file)).toMatchObject({
      status: "previewed",
      plan: {
        analysis: {
          parse: { episodes: [] },
          metadata: {
            identity: { mediaType: "tv", title, season, episodes: [episode] },
          },
        },
      },
    });
    expect(preview.executionCandidateItemIds).toContain(itemFor(file).itemId);
  }
  const sharedTarget = itemFor(normal).plan.destination!.storageRelativePath;
  expect(sharedTarget).toContain("S02E35");
  expect(itemFor(high)).toMatchObject({
    plan: {
      destination: { storageRelativePath: sharedTarget },
      analysis: { parse: { version: "高码" } },
    },
  });
  for (const [file, title, reason, status] of [
    [ambiguous, "雾港", "第 22 集的编号不能确定", "blocked"],
    [missing, "雾港", "第 2 季缺少第 99 集", "blocked"],
    [conflicting, "雾港", "文件名标注第 1 季，作品目录标注第 2 季", "blocked"],
    [unavailable, "迟到的信", "TMDB 季集核对请求未完成", "unavailable"],
  ] as const) {
    expect(itemFor(file)).toMatchObject({
      status,
      plan: {
        destination: null,
        analysis: {
          metadata: {
            status: file === unavailable ? "provider_error" : "matched",
            identity: { title, episodes: [] },
          },
        },
      },
    });
    expect(preview.executionCandidateItemIds).not.toContain(
      itemFor(file).itemId,
    );
    const card = page.getByRole("dialog", { name: "整理所选文件" });
    await card
      .getByRole("region", { name: "本次整理概览" })
      .getByRole("button", {
        name: `查看 ${file.split("/").at(-1)}`,
        exact: true,
      })
      .filter({ hasText: reason })
      .click();
    await expect(
      card.getByText(reason, { exact: false }).first(),
    ).toBeVisible();
    if (file === conflicting) {
      await page.setViewportSize({ width: 390, height: 680 });
      await card.screenshot({
        path: testInfo.outputPath("season-conflict-narrow.png"),
      });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    await card.getByRole("button", { name: "返回整理概览" }).click();
  }
  expect(await probeCalls(request)).not.toContainEqual({
    providerId: "856",
    season: 0,
  });
  expect(
    commands.filter((command) => /\/execute$/.test(command.path)),
  ).toHaveLength(0);
  for (const file of files) {
    expect(await fileState(file)).toEqual({
      sourceExists: true,
      destinationTargets: [],
    });
  }

  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await card
    .getByRole("button", { name: "查看 35高码.mp4", exact: true })
    .click();
  await card.getByRole("checkbox", { name: "纳入 35高码.mp4" }).uncheck();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  for (const label of ["S02E22", "S02E35", "S04E22"]) {
    await expect(targets).toContainText(label);
  }
  await card.screenshot({
    path: testInfo.outputPath("verified-numbers-desktop.png"),
  });
  await card.getByRole("button", { name: "确认整理 3 项" }).click();
  await expect(page).toHaveURL(/run=/);
  const taskId = new URL(page.url()).searchParams.get("run");
  const executed = await request.post(`${BASE}/__harness__/run-manual-worker`);
  expect(executed.ok()).toBe(true);
  expect(await executed.json()).toMatchObject({ taskId, itemCount: 3 });
  for (const file of [normal, independent, single]) {
    expect((await fileState(file)).sourceExists).toBe(false);
  }
  for (const file of [high, ambiguous, missing, conflicting, unavailable]) {
    expect((await fileState(file)).sourceExists).toBe(true);
  }
  const after = await fileState(high);
  expect(
    after.destinationTargets.filter((target) => target.includes("S02E35")),
  ).toHaveLength(1);
  expect(
    commands.filter((command) => /\/execute$/.test(command.path)),
  ).toHaveLength(1);
  await page.getByRole("button", { name: "关闭详情" }).click();

  // Another unowned alternate copy cannot overwrite the now-existing target.
  await page
    .getByRole("button", { name: "SeasonCandidateConflict", exact: true })
    .click();
  await page.getByRole("button", { name: titled, exact: true }).click();
  await page.getByRole("checkbox", { name: "选择 35高码.mp4" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  const collision = await readPreview();
  expect(collision.items).toHaveLength(1);
  expect(collision.executionCandidateItemIds).toEqual([]);
  expect(collision.items[0]).toMatchObject({
    status: "blocked",
    plan: {
      conflicts: [expect.objectContaining({ type: "DESTINATION_EXISTS" })],
    },
  });
  await expect(
    card.getByRole("button", { name: "查看 35高码.mp4" }),
  ).toContainText("冲突");
  expect(await fileState(high)).toEqual(after);
  expect(
    await adminGet(
      request,
      `/__harness__/manual-file-state?file=${encodeURIComponent(`SeasonCandidateConflict/${high}`)}`,
    ),
  ).toEqual(after);
  expect(
    commands.filter((command) => /\/execute$/.test(command.path)),
  ).toHaveLength(1);
});

test("Task Center explains a destination occupied after batch confirmation", async ({
  page,
  request,
}, testInfo) => {
  const scope = "SeasonCandidateConflict/雾港 (2022) 第一季";
  const sourcePaths = [`${scope}/22.mp4`, `${scope}/22高码.mp4`];
  const reason = "执行前发现目标文件已存在，且未获覆盖授权。本文件未执行整理";
  const fileState = async (path: string) =>
    (await adminGet(
      request,
      `/__harness__/manual-file-state?file=${encodeURIComponent(path)}`,
    )) as { sourceExists: boolean; destinationTargets: string[] };
  expect(
    (await request.post(`${BASE}/__harness__/register-manual-worker`)).ok(),
  ).toBe(true);
  await connect(page);
  await openOrganizingSource(page);
  const commands = recordCommands(page);
  await page
    .getByRole("button", { name: "SeasonCandidateConflict", exact: true })
    .click();
  await page.getByRole("checkbox", { name: "选择 雾港 (2022) 第一季" }).check();
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const previewId = await driveDiscoveryFor(
    page,
    request,
    new URL(page.url()).searchParams.get("organizeDiscovery")!,
  );
  const preview = (await adminGet(
    request,
    `/api/operations/organize/previews/${previewId}`,
  )) as {
    executionCandidateItemIds: string[];
    items: Array<{
      itemId: string;
      source: { path: string };
      plan: { destination: { storageRelativePath: string } };
    }>;
  };
  expect(preview.items.map((item) => item.source.path).sort()).toEqual(
    sourcePaths.sort(),
  );
  expect(preview.executionCandidateItemIds).toHaveLength(2);
  const target = preview.items[0]!.plan.destination.storageRelativePath;
  expect(target).toContain("S01E22");
  expect(preview.items[1]!.plan.destination.storageRelativePath).toBe(target);
  for (const source of sourcePaths) {
    const before = await fileState(source);
    expect(before.sourceExists).toBe(true);
    expect(before.destinationTargets).not.toContain(target);
  }
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await card.getByRole("button", { name: /整批复核/ }).click();
  await card.getByRole("button", { name: "确认整理 2 项" }).click();
  await expect(page).toHaveURL(/run=/);
  const taskId = new URL(page.url()).searchParams.get("run")!;
  const worker = await request.post(
    `${BASE}/__harness__/run-worker?taskId=${taskId}`,
  );
  expect(worker.ok()).toBe(true);
  expect(await worker.json()).toMatchObject({
    ran: true,
    taskId,
    status: "completed",
  });

  const readResults = () =>
    adminGet(request, `/__harness__/task-result-state?taskId=${taskId}`);
  const settled = (await readResults()) as {
    taskStatus: string;
    results: Array<{
      itemId: string;
      sourcePath: string;
      status: string;
      effectCertainty: string;
      completedOperations: string[];
    }>;
  };
  expect(settled.taskStatus).toBe("completed");
  expect(settled.results).toHaveLength(2);
  const failed = settled.results.find((result) => result.status === "FAILED")!;
  const succeeded = settled.results.find(
    (result) => result.status === "SUCCESS",
  )!;
  expect(failed).toMatchObject({
    effectCertainty: "none",
    completedOperations: [],
  });
  expect(succeeded).toMatchObject({ effectCertainty: "verified_complete" });
  expect((await fileState(failed.sourcePath)).sourceExists).toBe(true);
  expect((await fileState(succeeded.sourcePath)).sourceExists).toBe(false);
  expect(
    (await fileState(failed.sourcePath)).destinationTargets.filter(
      (path) => path === target,
    ),
  ).toHaveLength(1);

  // Open the ended Task from the real inventory, not from the preparation card.
  await page.goto(`${BASE}/operations`);
  const rowId = `mf-task-center-run-${encodeURIComponent(taskId)}`;
  const row = page
    .getByRole("row")
    .filter({ has: page.locator(`[id="${rowId}"]`) });
  await expect(row.getByText("已完成", { exact: true })).toBeVisible();
  await row.getByRole("button").first().click();
  const detail = page.getByRole("dialog", { name: "运行详情" });
  const failedRow = detail.locator(`[data-run-item="${failed.itemId}"]`);
  const evidence = detail.getByRole("region", { name: "条目证据" });
  const current = evidence
    .locator(".mf-run-evidence-facts > div")
    .filter({ has: page.getByText("当前结果", { exact: true }) });
  const latest = evidence.getByRole("region", { name: "最近一次执行" });
  async function checkCurrentResult() {
    await expect(
      detail.getByRole("heading", {
        name: "流程已完成，文件结果不一",
        exact: true,
      }),
    ).toBeVisible();
    const fileResults = detail.getByRole("region", { name: "文件结果" });
    await expect(fileResults.getByText("成功1", { exact: true })).toBeVisible();
    await expect(fileResults.getByText("失败1", { exact: true })).toBeVisible();
    const failedButton = failedRow.getByRole("button", {
      name: /失败.*查看证据/,
    });
    await expect(failedButton).toBeVisible();
    if ((await failedButton.getAttribute("aria-expanded")) === "false")
      await failedButton.click();
    await expect(current.getByText("处理失败", { exact: true })).toBeVisible();
    await expect(
      current.getByText(`${reason}。`, { exact: true }),
    ).toBeVisible();
    await expect(
      evidence.getByRole("region", { name: "条目审核与恢复" }),
    ).toHaveCount(0);
  }
  async function checkLatestAttempt() {
    const diagnostics = evidence.getByText("技术诊断", { exact: true });
    if (!(await latest.isVisible())) await diagnostics.click();
    await expect(
      latest.getByText(`失败原因：${reason}`, { exact: true }),
    ).toBeVisible();
    await expect(
      latest.getByText("效果：无存储变更", { exact: true }),
    ).toBeVisible();
    await expect(
      latest.getByText("没有已完成的存储步骤", { exact: true }),
    ).toBeVisible();
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await checkCurrentResult();
    await current.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(
        `destination-revalidation-current-${width}.png`,
      ),
    });
    await checkLatestAttempt();
    await latest.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(
        `destination-revalidation-diagnostic-${width}.png`,
      ),
    });
    if (width === 1440) await page.reload();
  }
  expect(await readResults()).toEqual(settled);
  expect(
    commands.filter((command) => /\/execute$/.test(command.path)),
  ).toHaveLength(1);
});

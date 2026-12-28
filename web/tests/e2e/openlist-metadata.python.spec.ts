/**
 * OpenList metadata-only browse, organize preview and native move proof.
 *
 * Run after `npm run build` under the dedicated real-Python harness:
 *
 *   npm run test:e2e -- --config=playwright.openlist-metadata.python.config.ts \
 *     tests/e2e/openlist-metadata.python.spec.ts
 *
 * The provider always answers `/api/fs/get` with HTTP 405.  The complete Files
 * journey must therefore browse, analyze, summarize, confirm and finish with
 * only `refresh: false` directory listings plus native move/rename.  No
 * download link, content read or unapproved mutation is allowed at any stage,
 * including the Worker's post-execution verification.
 */

import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import { mkdirSync, writeFileSync } from "node:fs";

const ADMIN_TOKEN = "harness-admin-token";
const SOURCES = ["One.2001.mkv", "Two.2002.mkv"] as const;
const SOURCE_PATHS = SOURCES.map((name) => `/Downloads/${name}`);
const TARGETS = [
  "/Downloads/Movies/Movies/Anime/One (2001) [tmdbid-101]/One (2001).mkv",
  "/Downloads/Movies/Movies/Anime/Two (2002) [tmdbid-102]/Two (2002).mkv",
];
const EVIDENCE_DIR =
  process.env.MF_OPENLIST_EVIDENCE ?? "test-results/openlist-metadata";

interface ProviderCall {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
  readonly authorized: boolean;
}

interface ProviderEntry {
  readonly path: string;
  readonly directory: boolean;
  readonly size: number;
  readonly sha256: string;
}

interface ProviderState {
  readonly entries: ProviderEntry[];
  readonly calls: ProviderCall[];
}

interface DiscoveryAdvance {
  readonly advanced: boolean;
  readonly previewId?: string | null;
}

interface ManualWorkerResult {
  readonly completed: boolean;
  readonly taskId?: string;
}

function contentEndpoints(state: ProviderState): ProviderCall[] {
  return state.calls.filter(
    (call) =>
      call.path === "/api/fs/get" ||
      call.path === "/api/fs/put" ||
      call.path === "/api/fs/copy" ||
      call.path === "/api/fs/remove" ||
      call.path === "/api/fs/mkdir" ||
      (call.method === "GET" && call.path !== "/ping"),
  );
}

function mutations(state: ProviderState): ProviderCall[] {
  return state.calls.filter(
    (call) => call.path === "/api/fs/move" || call.path === "/api/fs/rename",
  );
}

async function providerState(page: Page): Promise<ProviderState> {
  const response = await page.request.get("/__harness__/openlist-state");
  expect(response.ok()).toBe(true);
  return (await response.json()) as ProviderState;
}

async function openFiles(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.goto("/resourcelib/files?resourceLibraryId=source");
  await submitSignIn(page, accountForToken(ADMIN_TOKEN));
  await expect(
    page.getByRole("heading", { name: "文件", exact: true }),
  ).toBeVisible();
}

async function previewSelectedFiles(page: Page): Promise<string> {
  await page.getByRole("button", { name: "批量整理" }).click();
  await expect(page).toHaveURL(/organizeDiscovery=/);
  const discoveryId = new URL(page.url()).searchParams.get(
    "organizeDiscovery",
  )!;
  for (let step = 0; step < 24; step += 1) {
    const response = await page.request.post(
      `/__harness__/run-discovery-worker?discoveryId=${encodeURIComponent(discoveryId)}`,
    );
    expect(response.ok()).toBe(true);
    const advanced = (await response.json()) as DiscoveryAdvance;
    if (advanced.advanced && advanced.previewId != null) {
      return advanced.previewId;
    }
  }
  throw new Error("The discovery did not link a preview.");
}

test("OpenList metadata-only stat completes a native move and rename with fs/get 405", async ({
  page,
}) => {
  const registered = await page.request.post(
    "/__harness__/register-manual-worker",
  );
  expect(registered.ok()).toBe(true);
  await openFiles(page);
  const initial = await providerState(page);
  const initialEntries = new Map(
    initial.entries.map((entry) => [entry.path, entry]),
  );
  expect(initialEntries.has(SOURCE_PATHS[0])).toBe(true);
  expect(initialEntries.has(SOURCE_PATHS[1])).toBe(true);

  for (const name of SOURCES) {
    await page.getByRole("checkbox", { name: `选择 ${name}` }).check();
  }
  await previewSelectedFiles(page);
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  await expect(card).toBeVisible();
  await card
    .getByRole("region", { name: "本次整理概览" })
    .getByRole("button", { name: "查看 One.2001.mkv" })
    .click();
  await expect(
    card.getByRole("heading", { name: /第 1 \/ 2 个/ }),
  ).toBeVisible();

  const beforeConfirmation = await providerState(page);
  expect(mutations(beforeConfirmation)).toHaveLength(0);
  for (const path of SOURCE_PATHS) {
    expect(
      beforeConfirmation.entries.some((entry) => entry.path === path),
    ).toBe(true);
  }
  for (const call of beforeConfirmation.calls) {
    if (call.path === "/api/fs/list") {
      expect(call.body?.refresh).toBe(false);
    }
    if (call.method === "POST") {
      expect(["/api/fs/list"]).toContain(call.path);
    }
  }

  // The batch review opens from the same overview after leaving this file.
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await expect(
    card.getByRole("region", { name: "本次整理概览" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /整批复核/ }).click();
  await page.getByRole("button", { name: /^确认整理 2 项$/ }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files\?.*run=/);
  await expect(page.getByRole("dialog", { name: "运行详情" })).toBeVisible();

  let worker: ManualWorkerResult | null = null;
  for (let step = 0; step < 30; step += 1) {
    const response = await page.request.post("/__harness__/run-manual-worker");
    worker = (await response.json()) as ManualWorkerResult;
    const state = await providerState(page);
    const sourcesGone = SOURCE_PATHS.every(
      (path) => !state.entries.some((entry) => entry.path === path),
    );
    if (worker.completed && sourcesGone) break;
  }
  expect(worker?.completed).toBe(true);
  expect(worker?.taskId).toBeTruthy();
  expect(new URL(page.url()).searchParams.get("run")).toBe(worker?.taskId);

  const after = await providerState(page);
  for (const path of SOURCE_PATHS) {
    expect(after.entries.some((entry) => entry.path === path)).toBe(false);
  }
  TARGETS.forEach((target, index) => {
    const entry = after.entries.find((value) => value.path === target);
    const source = initialEntries.get(SOURCE_PATHS[index]);
    expect(entry).toBeDefined();
    expect(entry?.directory).toBe(false);
    expect(entry?.size).toBe(source?.size);
    expect(entry?.sha256).toBe(source?.sha256);
  });

  expect(contentEndpoints(after)).toHaveLength(0);
  const applied = mutations(after);
  expect(applied.length).toBe(4);
  expect(new Set(applied.map((call) => call.path))).toEqual(
    new Set(["/api/fs/move", "/api/fs/rename"]),
  );
  for (const call of after.calls) {
    if (call.path === "/api/fs/list") {
      expect(call.body?.refresh).toBe(false);
    }
    if (call.method === "POST") {
      expect(["/api/fs/list", "/api/fs/move", "/api/fs/rename"]).toContain(
        call.path,
      );
    } else {
      expect(call.path).toBe("/ping");
    }
    expect(call.authorized).toBe(true);
  }

  const taskResponse = await page.request.get(
    `/__harness__/task-result-state?taskId=${encodeURIComponent(worker!.taskId!)}`,
  );
  const task = (await taskResponse.json()) as {
    readonly available: boolean;
    readonly taskStatus: string;
    readonly results: Array<{
      readonly status: string;
      readonly effectCertainty: string;
    }>;
  };
  expect(task.available).toBe(true);
  expect(task.taskStatus).toBe("completed");
  expect(task.results).toHaveLength(2);
  for (const result of task.results) {
    expect(result.status).toBe("SUCCESS");
    expect(result.effectCertainty).toBe("verified_complete");
  }

  const detail = page.getByRole("dialog", { name: "运行详情" });
  await expect(detail).toBeVisible();
  await expect(
    detail
      .getByRole("region", { name: "文件结果" })
      .getByText("成功2", { exact: true }),
  ).toBeVisible({ timeout: 15_000 });

  const final = await providerState(page);
  expect(mutations(final).length).toBe(4);
  expect(contentEndpoints(final)).toHaveLength(0);

  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(
    `${EVIDENCE_DIR}/openlist-metadata.json`,
    JSON.stringify(
      {
        taskId: worker!.taskId,
        sources: SOURCE_PATHS,
        targets: TARGETS,
        entries: final.entries,
        calls: final.calls,
        contentEndpointCalls: contentEndpoints(final).length,
        mutationCalls: mutations(final).length,
        task: {
          status: task.taskStatus,
          results: task.results,
        },
      },
      null,
      2,
    ),
  );
  await page.screenshot({
    path: `${EVIDENCE_DIR}/openlist-metadata.png`,
    fullPage: true,
  });
});

test("Files preview distinguishes an absent OpenList season directory from a conflict and a read failure", async ({
  page,
}, testInfo) => {
  const registered = await page.request.post(
    "/__harness__/register-manual-worker",
  );
  expect(registered.ok()).toBe(true);
  await openFiles(page);
  const episodes = ["剧名.2020.S01E55.mkv", "剧名.2020.S01E56.mkv"];
  const occupiedSource = "Three.2003.mkv";
  const unreadableSource = "Four.2004.mkv";
  const classification = "/Downloads/TV Shows/TV Shows/Series";
  const show = `${classification}/剧名 (2020)`;
  const missingParent = `${show}/Season 01`;
  const occupiedParent =
    "/Downloads/Movies/Movies/Anime/Three (2003) [tmdbid-103]";
  const unreadableParent =
    "/Downloads/Movies/Movies/Anime/Four (2004) [tmdbid-104]";
  const before = await providerState(page);
  const paths = before.entries.map((entry) => entry.path);
  expect(paths).toContain(classification);
  expect(paths).not.toContain(show);
  expect(paths).not.toContain(missingParent);
  expect(paths).toContain(`${occupiedParent}/Three (2003).mkv`);

  for (const name of ["EpisodeProbe", occupiedSource, unreadableSource]) {
    await page.getByRole("checkbox", { name: `选择 ${name}` }).check();
  }
  const previewId = await previewSelectedFiles(page);
  const card = page.getByRole("dialog", { name: "整理所选文件" });
  const overview = card.getByRole("region", { name: "本次整理概览" });
  for (const episode of episodes) {
    await expect(
      overview.getByRole("button", { name: `查看 ${episode}` }),
    ).toContainText("可确认");
  }

  const result = await page.request.get(
    `/api/operations/organize/previews/${encodeURIComponent(previewId)}`,
    { headers: { Authorization: `Bearer ${ADMIN_TOKEN}` } },
  );
  expect(result.ok()).toBe(true);
  const preview = (await result.json()) as {
    items: Array<{
      source: { filename: string };
      status: string;
      plan: { conflicts: Array<{ type: string; details: string }> };
    }>;
  };
  expect(preview.items).toHaveLength(4);
  const items = new Map(
    preview.items.map((item) => [item.source.filename, item]),
  );
  for (const episode of episodes) {
    expect(items.get(episode)).toMatchObject({
      status: "previewed",
      plan: { conflicts: [] },
    });
  }
  expect(items.get(occupiedSource)).toMatchObject({
    status: "blocked",
    plan: { conflicts: [{ type: "DESTINATION_EXISTS" }] },
  });
  expect(items.get(unreadableSource)).toMatchObject({
    status: "blocked",
    plan: {
      conflicts: [
        {
          type: "UNKNOWN",
          details: expect.stringContaining("connection_lost"),
        },
      ],
    },
  });

  await overview
    .getByRole("button", { name: `查看 ${occupiedSource}` })
    .click();
  await expect(card.getByText("目标路径已有文件").first()).toBeVisible();
  await card.getByRole("button", { name: "返回整理概览" }).click();
  await card.getByRole("button", { name: /整批复核/ }).click();
  const targets = card.getByRole("region", { name: "来源与目标" });
  for (const episode of [55, 56]) {
    await expect(targets).toContainText(
      `Season 01/剧名 - S01E${episode} - Episode ${episode}.mkv`,
    );
  }
  await expect(
    card.getByRole("button", { name: "确认整理 2 项" }),
  ).toBeEnabled();
  await card.screenshot({ path: testInfo.outputPath("openlist-preview.png") });
  await page.setViewportSize({ width: 390, height: 640 });
  await expect(targets).toBeVisible();
  await expect(
    card.getByRole("button", { name: "确认整理 2 项" }),
  ).toBeEnabled();
  await card.screenshot({
    path: testInfo.outputPath("openlist-preview-narrow.png"),
  });

  const after = await providerState(page);
  expect(after.entries).toEqual(before.entries);
  const calls = after.calls.slice(before.calls.length);
  for (const call of calls) {
    expect(call).toMatchObject({
      method: "POST",
      path: "/api/fs/list",
      body: { refresh: false },
      authorized: true,
    });
  }
  expect(calls.map((call) => call.body?.path)).toEqual(
    expect.arrayContaining([missingParent, occupiedParent, unreadableParent]),
  );
});

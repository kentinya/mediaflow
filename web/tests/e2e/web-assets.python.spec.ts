import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./auth";

// Run against the built app and real Python HTTP serving with
// playwright.python.config.ts.
const RULES_CHUNK = /\/assets\/RulesWorkspacePage-[\w-]+\.js$/;
const SETTINGS_CHUNK = /\/assets\/ConfigurationPage-[\w-]+\.js$/;
const IMMUTABLE = "public, max-age=31536000, immutable";

async function scripts(page: Page) {
  return page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter(
        (entry): entry is PerformanceResourceTiming =>
          entry instanceof PerformanceResourceTiming &&
          new URL(entry.name).pathname.startsWith("/assets/") &&
          entry.name.endsWith(".js"),
      )
      .map((entry) => ({
        path: new URL(entry.name).pathname,
        decoded: entry.decodedBodySize,
        transferred: entry.transferSize,
      })),
  );
}

test("login and Explore defer business chunks, which a later deep link can reuse", async ({
  page,
  context,
}, testInfo) => {
  const entry = await page.goto("/");
  expect(entry?.headers()["cache-control"]).toBe("no-store");
  await expect(
    page.getByRole("heading", { name: "登录", exact: true }),
  ).toBeVisible();

  const login = await scripts(page);
  expect(login.some(({ path }) => /\/index-[\w-]+\.js$/.test(path))).toBe(true);
  expect(login.some(({ path }) => path.includes("/ExplorePage-"))).toBe(false);

  await signIn(page, "admin");
  const explore = await scripts(page);
  expect(explore.some(({ path }) => path.includes("/ExplorePage-"))).toBe(true);
  for (const prefix of [
    "RulesWorkspacePage",
    "AutomationListPage",
    "ConfigurationPage",
  ]) {
    expect(explore.some(({ path }) => path.includes(`/${prefix}-`))).toBe(
      false,
    );
  }
  expect(
    explore.reduce((total, { decoded }) => total + decoded, 0),
  ).toBeLessThan(900_000);
  await testInfo.attach("cold Javascript resources", {
    contentType: "application/json",
    body: JSON.stringify({ login, explore }, null, 2),
  });

  const requested = page.waitForResponse(RULES_CHUNK);
  await page.getByRole("link", { name: "Organizing rules" }).click();
  const chunk = await requested;
  expect(chunk.ok()).toBe(true);
  expect(chunk.headers()["cache-control"]).toBe(IMMUTABLE);
  await expect(
    page.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();

  const deepLink = await context.newPage();
  const document = await deepLink.goto("/rules?section=namingPolicies");
  expect(document?.headers()["cache-control"]).toBe("no-store");
  await expect(
    deepLink.getByRole("heading", { name: "整理规则", exact: true }),
  ).toBeVisible();
  expect(
    (await scripts(deepLink)).find(({ path }) => RULES_CHUNK.test(path)),
  ).toMatchObject({
    transferred: 0,
  });
});

test("a slow route chunk loads alongside the read without replacing the current workspace", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page, "admin");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(RULES_CHUNK, async (route) => {
    await gate;
    await route.continue();
  });
  try {
    const chunk = page.waitForRequest(RULES_CHUNK);
    const data = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname ===
        "/api/operations/rules/recognition-configurations",
    );
    await page.getByRole("link", { name: "Organizing rules" }).click();
    await Promise.all([chunk, data]);
    await expect(page).toHaveURL(/\/explore$/);
    await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
    release();
    await expect(
      page.getByRole("heading", { name: "整理规则", exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/rules$/);
    await page.goBack();
    await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  } finally {
    release();
  }
});

test("a replaced deployment chunk reloads the document once and keeps the requested route", async ({
  page,
}) => {
  await page.goto("/");
  await signIn(page, "admin");
  let missed = 0;
  let documents = 0;
  page.on("request", (request) => {
    if (
      request.resourceType() === "document" &&
      new URL(request.url()).pathname === "/configuration"
    )
      documents += 1;
  });
  await page.route(
    SETTINGS_CHUNK,
    (route) => {
      missed += 1;
      return route.fulfill({
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    },
    { times: 1 },
  );
  await page.getByRole("link", { name: "Configuration" }).click();
  await expect(
    page.getByRole("heading", { name: "系统设置", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/configuration$/);
  expect(missed).toBe(1);
  expect(documents).toBe(1);
});

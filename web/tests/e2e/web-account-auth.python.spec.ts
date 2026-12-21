import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { expectSettledSurface, measureTextCarrier } from "./text-carrier";

/**
 * Real Python/SQLite empty-instance account journey.
 *
 * The spec starts the packaged Python API over one temporary empty database
 * and the built V2 artifact. Every account, code and session mutation goes
 * through the real application service and HTTP endpoints; only the host-side
 * code issuance and same-version restart are test controls.
 */

const PORT = 4195;
const BASE = `http://127.0.0.1:${PORT}`;
const INITIAL_PASSWORD = "初始密码12345";
const CHANGED_PASSWORD = "全新密码ABCD1234";
const RESET_PASSWORD = "重置密码XYZ9876";
const ADMIN_PASSWORD = "跨标签管理员密码9";
const READONLY_PASSWORD = "只读用户密码2468";
const LOST_CHANGE_PASSWORD = "改密丢回包密码55";
const RESET_LOST_PASSWORD = "重置丢回包密码66";
const COMPETING_SETUP_PASSWORD = "竞争管理员密码321";
const TASK60_1_OUTPUT = "test-results/task60.1";
const TASK60_3_OUTPUT = "test-results/task60.3";

let server: ChildProcess | undefined;
let databaseDirectory: string | undefined;

async function waitForServer(
  request: APIRequestContext,
  base = BASE,
): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await request.get(`${base}/__harness__/health`);
      if (response.ok()) return;
    } catch {
      // The process is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  throw new Error("web account harness did not become ready");
}

interface AccountHarness {
  readonly server: ChildProcess;
  readonly directory: string;
  readonly base: string;
}

async function startAccountHarness(
  request: APIRequestContext,
  port: number,
): Promise<AccountHarness> {
  const directory = await mkdtemp(join(tmpdir(), "mediaflow-account-e2e-"));
  const repositoryRoot = resolve(process.cwd(), "..");
  const child = spawn(
    join(repositoryRoot, ".venv", "bin", "python"),
    [
      join(repositoryRoot, "scripts", "web_account_auth_harness.py"),
      "--port",
      String(port),
      "--database",
      join(directory, "runtime.sqlite3"),
    ],
    {
      cwd: repositoryRoot,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  child.on("exit", (code) => {
    if (code !== null && code !== 0) {
      console.error(`web account harness exited ${code}: ${stderr}`);
    }
  });
  await waitForServer(request, `http://127.0.0.1:${port}`);
  return {
    server: child,
    directory,
    base: `http://127.0.0.1:${port}`,
  };
}

interface LostReply {
  readonly attempts: () => number;
  /**
   * Completes a submission whose upstream was still running when the gateway
   * timed out.  It sends the captured browser submission once to the real API
   * without delivering the answer or its cookie to the browser.
   */
  readonly completeUpstream?: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

/**
 * Forward one real browser submission to the exact server, then lose the
 * answer before it reaches the browser.  A detached request models a reply
 * lost together with its cookie; `deliverCookies` models a lost body after the
 * response header already set the browser session cookie.  `gateway` returns a
 * proxy 504 instead of a transport abort.  `holdUpstream` makes that 504
 * arrive while the forwarded submission is still pending; the returned
 * `completeUpstream` finishes the same real request later.
 * `dropBeforeUpstream` models a gateway that answered before the submission
 * ever reached the API, so the original write cannot commit later.
 */
async function loseReplyAfterUpstream(
  page: Page,
  request: APIRequestContext,
  path: string,
  options: {
    readonly base?: string;
    readonly deliverCookies?: boolean;
    readonly gateway?: boolean;
    readonly holdUpstream?: boolean;
    readonly dropBeforeUpstream?: boolean;
  } = {},
): Promise<LostReply> {
  const base = options.base ?? BASE;
  const pattern = `**${path}`;
  let attempts = 0;
  let deferred: {
    readonly headers: Record<string, string>;
    readonly body: Buffer;
  } | null = null;
  await page.route(pattern, async (route) => {
    const browserRequest = route.request();
    if (browserRequest.method() !== "POST") {
      await route.continue();
      return;
    }
    attempts += 1;
    if (options.dropBeforeUpstream) {
      await route.fulfill({
        status: 504,
        contentType: "text/html",
        body: "<html><body>Gateway Timeout</body></html>",
      });
      return;
    }
    const headers = { ...(await browserRequest.allHeaders()) };
    delete headers["content-length"];
    delete headers["host"];
    if (options.deliverCookies) delete headers.cookie;
    const body = browserRequest.postDataBuffer() ?? Buffer.from("");
    if (options.gateway && options.holdUpstream) {
      deferred = { headers, body };
      await route.fulfill({
        status: 504,
        contentType: "text/html",
        body: "<html><body>Gateway Timeout</body></html>",
      });
      return;
    }
    const forward = options.deliverCookies ? page.request : request;
    const upstream = await forward.post(`${base}${path}`, {
      headers,
      data: body,
    });
    expect(upstream.ok(), `real ${path} completed`).toBe(true);
    if (options.gateway) {
      await route.fulfill({
        status: 504,
        contentType: "text/html",
        body: "<html><body>Gateway Timeout</body></html>",
      });
    } else {
      await route.abort("connectionreset");
    }
  });
  return {
    attempts: () => attempts,
    completeUpstream: async () => {
      if (deferred === null) {
        throw new Error(`no held upstream ${path} submission`);
      }
      const held = deferred;
      deferred = null;
      const upstream = await request.post(`${base}${path}`, {
        headers: held.headers,
        data: held.body,
      });
      expect(upstream.ok(), `real ${path} completed`).toBe(true);
    },
    dispose: () => page.unroute(pattern),
  };
}

async function issueSetupCode(
  request: APIRequestContext,
  base = BASE,
): Promise<string> {
  const response = await request.post(`${base}/__harness__/issue-setup-code`);
  expect(response.ok()).toBe(true);
  return (await response.json()).code as string;
}

async function issueResetCode(
  request: APIRequestContext,
  username: string,
): Promise<string> {
  const response = await request.post(
    `${BASE}/__harness__/issue-reset-code?username=${encodeURIComponent(username)}`,
  );
  expect(response.ok()).toBe(true);
  return (await response.json()).code as string;
}

async function submitSignIn(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
  await page.getByLabel("账号").fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录" }).click();
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "账号菜单" }).click();
  await page.getByRole("menuitem", { name: "退出登录" }).click();
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
}

async function changePasswordFromAccountMenu(
  page: Page,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await page.getByRole("button", { name: "账号菜单" }).click();
  await page.getByRole("menuitem", { name: "修改密码" }).click();
  await expect(page.getByRole("heading", { name: "修改密码" })).toBeVisible();
  await page.getByLabel("当前密码").fill(currentPassword);
  await page.getByLabel("新密码", { exact: true }).fill(newPassword);
  await page.getByLabel("确认新密码").fill(newPassword);
  await page.getByRole("button", { name: "保存新密码" }).click();
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "创建首位管理员" }),
  ).toHaveCount(0);
}

async function selectAvatar(page: Page, color: string) {
  const image = await page.evaluate((fill) => {
    const canvas = document.createElement("canvas");
    canvas.width = 420;
    canvas.height = 300;
    const context = canvas.getContext("2d")!;
    context.fillStyle = fill;
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  }, color);
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: /上传头像|更换头像/ }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: "avatar.png",
    mimeType: "image/png",
    buffer: Buffer.from(image, "base64"),
  });
}

async function sessionCookie(page: Page): Promise<string> {
  const cookies = await page.context().cookies(BASE);
  const value = cookies.find((cookie) => cookie.name === "mediaflow_session");
  expect(value, "session cookie exists").toBeTruthy();
  return `mediaflow_session=${value!.value}`;
}

async function sessionStatusWithCookie(
  request: APIRequestContext,
  cookie: string,
): Promise<number> {
  const response = await request.get(`${BASE}/api/auth/session`, {
    headers: { Cookie: cookie },
  });
  return response.status();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  const harness = await startAccountHarness(request, PORT);
  server = harness.server;
  databaseDirectory = harness.directory;
});

test.afterAll(async () => {
  server?.kill("SIGTERM");
  if (databaseDirectory !== undefined) {
    await rm(databaseDirectory, { recursive: true, force: true });
  }
});

test("a first administrator created after a lost reply is read back and signed in from the entry", async ({
  page,
  request,
}) => {
  const statusReads: string[] = [];
  page.on("request", (browserRequest) => {
    if (new URL(browserRequest.url()).pathname === "/api/auth/status") {
      statusReads.push(browserRequest.method());
    }
  });
  await page.goto(`${BASE}/`);
  await expect(
    page.getByRole("heading", { name: "创建首位管理员" }),
  ).toBeVisible();
  expect(statusReads).toEqual(["GET"]);

  const code = await issueSetupCode(request);
  const lost = await loseReplyAfterUpstream(
    page,
    request,
    "/api/auth/bootstrap",
  );
  await page.getByLabel("一次性设置码").fill(code);
  await page.getByLabel("账号").fill("admin");
  await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
  await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
  await page.getByRole("checkbox", { name: "在此设备保持登录" }).check();
  await page.getByRole("button", { name: "创建管理员" }).click();

  await expect(page.getByText("首位管理员已创建")).toBeVisible();
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
  await expect(page.getByLabel("账号")).toHaveValue("admin");
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");
  await expect(
    page.getByRole("heading", { name: "创建首位管理员" }),
  ).toHaveCount(0);
  expect(lost.attempts()).toBe(1);
  await expect(
    page.getByText("no account or session changed", { exact: false }),
  ).toHaveCount(0);
  const state = await (
    await request.get(`${BASE}/__harness__/account-state`)
  ).json();
  expect(state).toEqual({ accountCount: 1, firstAdministratorRequired: false });
  await lost.dispose();

  await submitSignIn(page, "admin", INITIAL_PASSWORD);
  await expect(page).toHaveURL(/\/configuration$/);
  await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
});

test("a deep link, refresh and same-version restart restore the session without replay", async ({
  page,
  request,
}) => {
  await page.goto(`${BASE}/`);
  await submitSignIn(page, "admin", INITIAL_PASSWORD);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await signOut(page);
  const mutations: string[] = [];
  page.on("request", (browserRequest) => {
    const method = browserRequest.method();
    const path = new URL(browserRequest.url()).pathname;
    if (
      path.startsWith("/api/") &&
      !path.startsWith("/api/auth/") &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(method)
    ) {
      mutations.push(`${method} ${path}`);
    }
  });

  await page.goto(`${BASE}/operations?view=attention`);
  await expect(page).toHaveURL(`${BASE}/`);
  // [Task60.3] The ordinary login shows only the brand, title, form and
  // actions: neither the cookie mechanics nor the recorded target address
  // leaks into the card copy. The original page is still restored below.
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
  await expect(
    page.getByText(/After signing in you will return to/),
  ).toHaveCount(0);
  await expect(page.getByText(/HttpOnly|server-issued cookie/)).toHaveCount(0);
  const entryCardText = await page.locator(".mf-entry-card").innerText();
  expect(entryCardText).not.toContain("/operations");
  expect(entryCardText).not.toContain("view=attention");
  await submitSignIn(page, "admin", INITIAL_PASSWORD);
  await expect(page).toHaveURL(`${BASE}/operations?view=attention`);
  await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(`${BASE}/operations?view=attention`);
  await expect(page.getByRole("heading", { name: "登录" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();

  const newTab = await page.context().newPage();
  await newTab.goto(`${BASE}/operations?view=attention`);
  await expect(newTab.getByRole("heading", { name: "登录" })).toHaveCount(0);
  await expect(newTab.getByRole("button", { name: "账号菜单" })).toBeVisible();
  await newTab.close();

  const restart = await request.post(`${BASE}/__harness__/restart`);
  expect(restart.ok()).toBe(true);
  await page.reload();
  await expect(page).toHaveURL(`${BASE}/operations?view=attention`);
  await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();

  const status = await page.request.get(`${BASE}/api/auth/session`);
  expect(status.status()).toBe(200);
  expect(mutations).toEqual([]);
});

test("the account card replaces, remembers and restores the avatar at a mobile viewport", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(`${BASE}/`);
  await submitSignIn(page, "admin", INITIAL_PASSWORD);

  const account = page.getByRole("button", { name: "账号菜单" });
  const menu = page.getByRole("menu", { name: "账号操作" });
  const avatar = account.locator("canvas");
  const pixel = () =>
    avatar.evaluate((canvas: HTMLCanvasElement) =>
      Array.from(canvas.getContext("2d")!.getImageData(5, 5, 1, 1).data),
    );
  const upload = () =>
    page.locator('input[type="file"][aria-label="头像图片"]');
  await account.click();
  await expect(menu).toBeVisible();
  await selectAvatar(page, "#339966");
  await expect(avatar).toBeVisible();
  await expect.poll(async () => (await pixel())[1]).toBeGreaterThan(120);

  await upload().setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("invalid image"),
  });
  await expect(menu.getByRole("alert")).toHaveText(
    "无法读取这张图片，请换一张再试。",
  );
  await expect.poll(async () => (await pixel())[1]).toBeGreaterThan(120);
  await selectAvatar(page, "#cc5599");
  await expect.poll(async () => (await pixel())[0]).toBeGreaterThan(180);

  await page.reload();
  await expect(avatar).toBeVisible();
  await expect.poll(async () => (await pixel())[0]).toBeGreaterThan(180);
  await account.click();
  const width = await menu.boundingBox();
  expect(width!.x).toBeGreaterThanOrEqual(0);
  expect(width!.x + width!.width).toBeLessThanOrEqual(320);
  await menu.screenshot({ path: testInfo.outputPath("account-menu.png") });

  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(account).toBeFocused();
  await account.click();
  const restoreAvatar = page.getByRole("menuitem", { name: "恢复默认头像" });
  await restoreAvatar.click();
  await expect(avatar).toHaveCount(0);
  await selectAvatar(page, "#cc5599");
  await expect.poll(async () => (await pixel())[0]).toBeGreaterThan(180);
  await restoreAvatar.click();
  await page.reload();
  await expect(account).toBeVisible();
  await expect(avatar).toHaveCount(0);
});

test("a Chinese password change signs in with the new password and revokes the old session", async ({
  page,
  request,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto(`${BASE}/`);
  await submitSignIn(page, "admin", INITIAL_PASSWORD);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  const oldCookie = await sessionCookie(page);
  expect(await sessionStatusWithCookie(request, oldCookie)).toBe(200);

  await page.getByRole("button", { name: "账号菜单" }).click();
  await page.getByRole("menuitem", { name: "修改密码" }).click();
  await expect(page.getByRole("heading", { name: "修改密码" })).toBeVisible();
  expect(await page.title()).toBe("修改密码 | MediaFlow");
  await expect(page.getByLabel("当前密码")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await expectSettledSurface(page);
  await page.screenshot({
    path: testInfo.outputPath("change-password-mobile.png"),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: testInfo.outputPath("change-password-desktop.png"),
  });
  await page.getByLabel("当前密码").fill("wrong-current-password");
  await page.getByLabel("新密码", { exact: true }).fill(CHANGED_PASSWORD);
  await page.getByLabel("确认新密码").fill(CHANGED_PASSWORD);
  await page.getByRole("checkbox", { name: "显示密码" }).check();
  await expect(page.getByLabel("当前密码")).toHaveAttribute("type", "text");
  await page.getByRole("checkbox", { name: "显示密码" }).uncheck();
  await page.getByRole("button", { name: "保存新密码" }).click();
  await expect(page.getByText("当前密码不正确")).toBeVisible();
  expect(await sessionStatusWithCookie(request, oldCookie)).toBe(200);

  await changePasswordFromAccountMenu(page, INITIAL_PASSWORD, CHANGED_PASSWORD);
  await expect(page.getByText("密码已修改。")).toBeVisible();
  expect(await sessionStatusWithCookie(request, oldCookie)).toBe(401);

  await submitSignIn(page, "admin", INITIAL_PASSWORD);
  await expect(page.getByText("账号或密码不正确")).toBeVisible();
  await page.getByLabel("密码", { exact: true }).fill(CHANGED_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
});

test("a host reset code sets a new Chinese password and revokes the existing Web session", async ({
  page,
  request,
  browser,
}) => {
  await page.goto(`${BASE}/`);
  await submitSignIn(page, "admin", CHANGED_PASSWORD);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  const oldCookie = await sessionCookie(page);
  expect(await sessionStatusWithCookie(request, oldCookie)).toBe(200);
  const resetCode = await issueResetCode(request, "admin");

  const resetContext = await browser.newContext();
  const resetPage = await resetContext.newPage();
  await resetPage.goto(`${BASE}/`);
  await resetPage.getByRole("button", { name: "忘记密码？" }).click();
  await resetPage.getByLabel("一次性重置码").fill(resetCode);
  await resetPage.getByLabel("新密码", { exact: true }).fill(RESET_PASSWORD);
  await resetPage.getByLabel("确认新密码").fill(RESET_PASSWORD);
  await resetPage.getByRole("button", { name: "重置密码" }).click();
  await expect(resetPage.getByText("密码已重置。")).toBeVisible();
  await expect(resetPage.getByRole("heading", { name: "登录" })).toBeVisible();
  await resetContext.close();

  expect(await sessionStatusWithCookie(request, oldCookie)).toBe(401);
  await signOut(page);
  await submitSignIn(page, "admin", CHANGED_PASSWORD);
  await expect(page.getByText("账号或密码不正确")).toBeVisible();
  await page.getByLabel("密码", { exact: true }).fill(RESET_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
});

test("a same-browser account switch reconciles the other tab before its next read", async ({
  page,
  request,
}) => {
  const resetCode = await issueResetCode(request, "admin");
  const reset = await request.post(`${BASE}/api/auth/reset`, {
    data: { code: resetCode, newPassword: ADMIN_PASSWORD },
  });
  expect(reset.ok()).toBe(true);
  const created = await request.post(`${BASE}/__harness__/create-account`, {
    data: {
      username: "readonly",
      password: READONLY_PASSWORD,
      role: "viewer",
    },
  });
  expect(created.status()).toBe(201);

  // Tab A reads the task center as the administrator.
  await page.goto(`${BASE}/`);
  await submitSignIn(page, "admin", ADMIN_PASSWORD);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await page.goto(`${BASE}/operations`);
  await expect(page.getByRole("heading", { name: "任务中心" })).toBeVisible();
  const accountButton = page.getByRole("button", { name: "账号菜单" });
  await expect(accountButton).toContainText("admin");
  await accountButton.click();
  await selectAvatar(page, "#339966");
  await expect(accountButton.locator("canvas")).toBeVisible();
  await page.keyboard.press("Escape");

  // Tab B shares the cookie but ends the administrator session and signs in
  // as the ordinary read-only account.
  const second = await page.context().newPage();
  await second.goto(`${BASE}/`);
  await expect(second.getByRole("button", { name: "账号菜单" })).toBeVisible();
  await signOut(second);
  await submitSignIn(second, "readonly", READONLY_PASSWORD);
  await expect(second.getByRole("region", { name: "探索" })).toBeVisible();

  // Returning to tab A confirms the server session before the next protected
  // read.  The task-center path is preserved, but the page re-reads it as the
  // current account rather than keeping the administrator identity/cache.
  const nextRead = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      new URL(response.url()).pathname === "/api/operations/runs",
  );
  await page.bringToFront();
  await expect(accountButton).toContainText("readonly");
  await expect(accountButton).not.toContainText("admin");
  await expect(accountButton.locator("canvas")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "任务中心" })).toBeVisible();
  expect((await nextRead).ok()).toBe(true);
  await expect(accountButton).toContainText("readonly");
  const session = await page.request.get(`${BASE}/api/auth/session`);
  expect(session.status()).toBe(200);
  const account = (await session.json()).account;
  expect(account.username).toBe("readonly");
  expect(account.roles).toEqual(["viewer"]);
  expect(account.permissions).toEqual(["read"]);
  await second.close();
});

test("a lost password-change reply is read from the ended session and the new password signs in", async ({
  page,
  request,
}) => {
  await page.goto(`${BASE}/`);
  await submitSignIn(page, "admin", ADMIN_PASSWORD);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  const oldCookie = await sessionCookie(page);
  expect(await sessionStatusWithCookie(request, oldCookie)).toBe(200);

  const second = await page.context().newPage();
  await second.goto(`${BASE}/`);
  await expect(second.getByRole("region", { name: "探索" })).toBeVisible();

  const lost = await loseReplyAfterUpstream(
    page,
    request,
    "/api/auth/password",
  );
  await page.getByRole("button", { name: "账号菜单" }).click();
  await page.getByRole("menuitem", { name: "修改密码" }).click();
  await expect(page.getByRole("heading", { name: "修改密码" })).toBeVisible();
  await page.getByLabel("当前密码").fill(ADMIN_PASSWORD);
  await page.getByLabel("新密码", { exact: true }).fill(LOST_CHANGE_PASSWORD);
  await page.getByLabel("确认新密码").fill(LOST_CHANGE_PASSWORD);
  await page.getByRole("button", { name: "保存新密码" }).click();

  await expect(page.getByText("网页会话已结束。")).toBeVisible();
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
  expect(lost.attempts()).toBe(1);
  expect(await sessionStatusWithCookie(request, oldCookie)).toBe(401);
  await lost.dispose();

  await second.bringToFront();
  await expect(second.getByRole("heading", { name: "登录" })).toBeVisible();
  await second.close();

  await submitSignIn(page, "admin", ADMIN_PASSWORD);
  await expect(page.getByText("账号或密码不正确")).toBeVisible();
  await page.getByLabel("密码", { exact: true }).fill(LOST_CHANGE_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
});

test("a lost reset reply keeps the new-password sign-in path", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/`);
  await page.getByRole("button", { name: "忘记密码？" }).click();
  const code = await issueResetCode(request, "admin");
  const lost = await loseReplyAfterUpstream(page, request, "/api/auth/reset");
  await page.getByLabel("一次性重置码").fill(code);
  await page.getByLabel("新密码", { exact: true }).fill(RESET_LOST_PASSWORD);
  await page.getByLabel("确认新密码").fill(RESET_LOST_PASSWORD);
  await page.getByRole("button", { name: "重置密码" }).click();

  await expect(page.getByText("密码重置结果未确认")).toBeVisible();
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
  expect(lost.attempts()).toBe(1);
  await lost.dispose();

  await submitSignIn(page, "admin", LOST_CHANGE_PASSWORD);
  await expect(page.getByText("账号或密码不正确")).toBeVisible();
  await page.getByLabel("密码", { exact: true }).fill(RESET_LOST_PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
});

test("a lost sign-out reply retains the pending check and resolves to sign in", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/`);
  await submitSignIn(page, "admin", RESET_LOST_PASSWORD);
  await expect(page.getByRole("region", { name: "探索" })).toBeVisible();
  await page.getByRole("button", { name: "账号菜单" }).click();

  let statusDown = true;
  await page.route("**/api/auth/status", async (route) => {
    if (statusDown) {
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  });
  const lost = await loseReplyAfterUpstream(page, request, "/api/auth/logout");
  await page.getByRole("menuitem", { name: "退出登录" }).click();

  await expect(
    page.getByText("退出结果未确认，且暂时无法读取登录状态。请重新检查。"),
  ).toBeVisible();
  expect(lost.attempts()).toBe(1);
  await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();

  statusDown = false;
  await page.unroute("**/api/auth/status");
  await page.getByRole("menuitem", { name: /检查登录状态/ }).click();
  await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
  await lost.dispose();
});

test("a proxy 504 on a committed sign-in is reconciled through the delivered session", async ({
  page,
  request,
}) => {
  await page.goto(`${BASE}/operations?view=attention`);
  await expect(page).toHaveURL(`${BASE}/`);
  const lost = await loseReplyAfterUpstream(page, request, "/api/auth/login", {
    deliverCookies: true,
    gateway: true,
  });
  await submitSignIn(page, "admin", RESET_LOST_PASSWORD);
  await expect(page).toHaveURL(`${BASE}/operations?view=attention`);
  await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
  expect(lost.attempts()).toBe(1);
  await lost.dispose();
});

test("a lost bootstrap reply with the delivered session continues directly to System Settings", async ({
  page,
  request,
}) => {
  const harness = await startAccountHarness(request, PORT + 1);
  try {
    await page.goto(`${harness.base}/`);
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    const codeResponse = await request.post(
      `${harness.base}/__harness__/issue-setup-code`,
    );
    expect(codeResponse.ok()).toBe(true);
    const code = (await codeResponse.json()).code as string;
    const lost = await loseReplyAfterUpstream(
      page,
      request,
      "/api/auth/bootstrap",
      { base: harness.base, deliverCookies: true },
    );
    await page.getByLabel("一次性设置码").fill(code);
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();

    await expect(page).toHaveURL(/\/configuration$/);
    await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
    expect(lost.attempts()).toBe(1);
    const state = await (
      await request.get(`${harness.base}/__harness__/account-state`)
    ).json();
    expect(state).toEqual({
      accountCount: 1,
      firstAdministratorRequired: false,
    });
    await lost.dispose();
  } finally {
    harness.server.kill("SIGTERM");
    await rm(harness.directory, { recursive: true, force: true });
  }
});

test("a setup 504 keeps the pending check until the real submission completes", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const harness = await startAccountHarness(request, PORT + 3);
  try {
    const statusReads: string[] = [];
    const bootstrapRequests: string[] = [];
    page.on("request", (browserRequest) => {
      const path = new URL(browserRequest.url()).pathname;
      if (path === "/api/auth/status") {
        statusReads.push(browserRequest.method());
      }
      if (path === "/api/auth/bootstrap") {
        bootstrapRequests.push(browserRequest.method());
      }
    });
    await page.goto(`${harness.base}/`);
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    expect(statusReads).toEqual(["GET"]);

    const codeResponse = await request.post(
      `${harness.base}/__harness__/issue-setup-code`,
    );
    expect(codeResponse.ok()).toBe(true);
    const code = (await codeResponse.json()).code as string;
    // The gateway answers 504 before the upstream bootstrap commits, exactly
    // like a proxy timeout while the original request is still running.
    const lost = await loseReplyAfterUpstream(
      page,
      request,
      "/api/auth/bootstrap",
      { base: harness.base, gateway: true, holdUpstream: true },
    );
    await page.getByLabel("一次性设置码").fill(code);
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();

    await expect(page.getByText("正在等待首次设置结果")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "检查当前状态" }),
    ).toBeVisible();
    await expect(page.getByText("尚未创建管理员。")).toHaveCount(0);
    await expect(
      page.getByText(/Issue a new setup code on the MediaFlow host/),
    ).toHaveCount(0);
    expect(lost.attempts()).toBe(1);
    expect(bootstrapRequests).toEqual(["POST"]);
    expect(statusReads).toEqual(["GET", "GET"]);
    expect(
      await (
        await request.get(`${harness.base}/__harness__/account-state`)
      ).json(),
    ).toEqual({ accountCount: 0, firstAdministratorRequired: true });

    await lost.completeUpstream!();
    expect(
      await (
        await request.get(`${harness.base}/__harness__/account-state`)
      ).json(),
    ).toEqual({ accountCount: 1, firstAdministratorRequired: false });

    await page.getByRole("button", { name: "检查当前状态" }).click();
    await expect(page.getByText("首位管理员已创建")).toBeVisible();
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
    await expect(page.getByLabel("账号")).toHaveValue("admin");
    expect(statusReads).toEqual(["GET", "GET", "GET"]);
    expect(bootstrapRequests).toEqual(["POST"]);
    await lost.dispose();

    await submitSignIn(page, "admin", INITIAL_PASSWORD);
    await expect(page).toHaveURL(/\/configuration$/);
    await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
    const state = await (
      await request.get(`${harness.base}/__harness__/account-state`)
    ).json();
    expect(state).toEqual({
      accountCount: 1,
      firstAdministratorRequired: false,
    });
    expect(bootstrapRequests).toEqual(["POST"]);
  } finally {
    harness.server.kill("SIGTERM");
    await rm(harness.directory, { recursive: true, force: true });
  }
});

test("[Task60.1] a setup 504 before the API recovers with a new code and the real sign-in handoff", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const harness = await startAccountHarness(request, PORT + 4);
  try {
    const statusReads: string[] = [];
    const bootstrapRequests: string[] = [];
    page.on("request", (browserRequest) => {
      const path = new URL(browserRequest.url()).pathname;
      if (path === "/api/auth/status") {
        statusReads.push(browserRequest.method());
      }
      if (path === "/api/auth/bootstrap") {
        bootstrapRequests.push(browserRequest.method());
      }
    });
    await page.goto(`${harness.base}/`);
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    expect(statusReads).toEqual(["GET"]);

    const firstCode = await issueSetupCode(request, harness.base);
    // The gateway answers 504 before the submission reaches the API. Unlike
    // the existing late-commit case, this original write can never land.
    const firstLost = await loseReplyAfterUpstream(
      page,
      request,
      "/api/auth/bootstrap",
      { base: harness.base, gateway: true, dropBeforeUpstream: true },
    );
    await page.getByLabel("一次性设置码").fill(firstCode);
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();

    await expect(page.getByText("正在等待首次设置结果")).toBeVisible();
    await expect(page.getByText("尚未创建管理员。")).toHaveCount(0);
    // The automatic early read keeps the original submission unconfirmed and
    // does not invite a competing setup yet.
    await expect(
      page.getByRole("button", { name: "使用新的设置码" }),
    ).toHaveCount(0);
    expect(statusReads).toEqual(["GET", "GET"]);
    expect(bootstrapRequests).toEqual(["POST"]);
    expect(firstLost.attempts()).toBe(1);
    expect(
      await (
        await request.get(`${harness.base}/__harness__/account-state`)
      ).json(),
    ).toEqual({ accountCount: 0, firstAdministratorRequired: true });

    // The submit button and the keyboard submit obey the same pending-write
    // guard. Pressing Enter in the form cannot send a second bootstrap.
    await expect(
      page.getByRole("button", { name: "创建管理员" }),
    ).toBeDisabled();
    await page.getByLabel("一次性设置码").press("Enter");
    expect(bootstrapRequests).toEqual(["POST"]);

    // After the gateway has recovered, the explicit read still finds setup
    // required and offers the actionable recovery.
    await page.getByRole("button", { name: "检查当前状态" }).click();
    await expect(
      page.getByRole("button", { name: "使用新的设置码" }),
    ).toBeVisible();
    expect(statusReads).toEqual(["GET", "GET", "GET"]);
    expect(bootstrapRequests).toEqual(["POST"]);

    // The recovery action reads the current state again before it clears the
    // unusable form. The login name stays; old code and passwords do not.
    await page.getByRole("button", { name: "使用新的设置码" }).click();
    await expect(page.getByText("请输入新的设置码")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    await expect(page.getByLabel("账号")).toHaveValue("admin");
    await expect(page.getByLabel("一次性设置码")).toHaveValue("");
    await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");
    await expect(page.getByLabel("确认密码")).toHaveValue("");
    await expect(page.getByLabel("一次性设置码")).toBeFocused();
    expect(statusReads).toEqual(["GET", "GET", "GET", "GET"]);
    expect(bootstrapRequests).toEqual(["POST"]);

    const recoveryCode = await issueSetupCode(request, harness.base);
    // This explicit submission reaches the real API and creates the only
    // administrator, but its reply and cookie are lost to this browser. The
    // readback must hand off to sign-in rather than pretend a session exists.
    const secondLost = await loseReplyAfterUpstream(
      page,
      request,
      "/api/auth/bootstrap",
      { base: harness.base },
    );
    await page.getByLabel("一次性设置码").fill(recoveryCode);
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();

    await expect(page.getByText("首位管理员已创建")).toBeVisible();
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
    await expect(page.getByLabel("账号")).toHaveValue("admin");
    expect(secondLost.attempts()).toBe(1);
    expect(statusReads).toEqual(["GET", "GET", "GET", "GET", "GET"]);
    expect(bootstrapRequests).toEqual(["POST", "POST"]);
    expect(
      await (
        await request.get(`${harness.base}/__harness__/account-state`)
      ).json(),
    ).toEqual({ accountCount: 1, firstAdministratorRequired: false });
    await secondLost.dispose();
    await firstLost.dispose();

    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "登录" }).click();
    await expect(page).toHaveURL(/\/configuration$/);
    await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
    expect(bootstrapRequests).toEqual(["POST", "POST"]);
  } finally {
    harness.server.kill("SIGTERM");
    await rm(harness.directory, { recursive: true, force: true });
  }
});

test("[Task60.1] a competing setup submission is rejected and points the operator to the existing administrator", async ({
  browser,
  request,
}) => {
  const harness = await startAccountHarness(request, PORT + 5);
  const firstContext = await browser.newContext();
  const secondContext = await browser.newContext();
  const firstPage = await firstContext.newPage();
  const secondPage = await secondContext.newPage();
  try {
    // Two operators open the same empty instance in independent browsers and
    // each issues a host setup code before either form is submitted.
    await firstPage.goto(`${harness.base}/`);
    await expect(
      firstPage.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    await firstPage
      .getByLabel("一次性设置码")
      .fill(await issueSetupCode(request, harness.base));
    await firstPage.getByLabel("账号").fill("admin");
    await firstPage.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await firstPage.getByLabel("确认密码").fill(INITIAL_PASSWORD);

    await secondPage.goto(`${harness.base}/`);
    await expect(
      secondPage.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    await secondPage
      .getByLabel("一次性设置码")
      .fill(await issueSetupCode(request, harness.base));
    await secondPage.getByLabel("账号").fill("second-operator");
    await secondPage
      .getByLabel("密码", { exact: true })
      .fill(COMPETING_SETUP_PASSWORD);
    await secondPage.getByLabel("确认密码").fill(COMPETING_SETUP_PASSWORD);

    const competingResponses: number[] = [];
    secondPage.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/auth/bootstrap") {
        competingResponses.push(response.status());
      }
    });

    // The first operator completes the only setup and the real backend shell
    // takes over the System Settings destination.
    await firstPage.getByRole("button", { name: "创建管理员" }).click();
    await expect(firstPage).toHaveURL(/\/configuration$/);
    await expect(
      firstPage.getByRole("button", { name: "账号菜单" }),
    ).toBeVisible();
    // The real backend shell owns the destination; the entry scene is gone.
    await expect(firstPage.locator(".mf-shell-sidebar")).toBeVisible();
    await expect(firstPage.locator(".mf-shell-entry")).toHaveCount(0);

    // The second operator submits the form that was filled before the account
    // existed. The server rejects the competing submission; the page reads the
    // real state and must not present the just-entered credentials as the
    // account to use.
    await secondPage.getByRole("button", { name: "创建管理员" }).click();
    await expect(secondPage.getByText("首位管理员已创建")).toBeVisible();
    await expect(
      secondPage.getByRole("heading", { name: "登录" }),
    ).toBeVisible();
    await expect(secondPage.getByLabel("账号")).toHaveValue("second-operator");
    await expect(
      secondPage.getByText("只有完成设置的那次提交创建了管理员账号。"),
    ).toBeVisible();
    await expect(
      secondPage.getByText(
        "请用已创建的管理员账号登录，继续进入系统设置；账号和密码来自完成设置的那次提交。",
      ),
    ).toBeVisible();
    expect(competingResponses).toEqual([409]);
    expect(
      await (
        await request.get(`${harness.base}/__harness__/account-state`)
      ).json(),
    ).toEqual({ accountCount: 1, firstAdministratorRequired: false });

    // The rejected setup credentials are not an account here; the existing
    // administrator is the one that continues to the real System Settings.
    await secondPage
      .getByLabel("密码", { exact: true })
      .fill(COMPETING_SETUP_PASSWORD);
    await secondPage.getByRole("button", { name: "登录" }).click();
    await expect(secondPage.getByText("账号或密码不正确")).toBeVisible();
    await expect(secondPage.getByLabel("账号")).toHaveValue("second-operator");

    await secondPage.getByLabel("账号").fill("admin");
    await secondPage.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await secondPage.getByRole("button", { name: "登录" }).click();
    await expect(secondPage).toHaveURL(/\/configuration$/);
    await expect(
      secondPage.getByRole("button", { name: "账号菜单" }),
    ).toContainText("admin");
    await expect(secondPage.locator(".mf-shell-sidebar")).toBeVisible();
    await expect(secondPage.locator(".mf-shell-entry")).toHaveCount(0);
    expect(
      await (
        await request.get(`${harness.base}/__harness__/account-state`)
      ).json(),
    ).toEqual({ accountCount: 1, firstAdministratorRequired: false });
  } finally {
    await firstContext.close();
    await secondContext.close();
    harness.server.kill("SIGTERM");
    await rm(harness.directory, { recursive: true, force: true });
  }
});

test("an empty instance completes first-administrator setup and issues two token scopes", async ({
  page,
  request,
}) => {
  const harness = await startAccountHarness(request, PORT + 2);
  try {
    await page.goto(`${harness.base}/`);
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    const codeResponse = await request.post(
      `${harness.base}/__harness__/issue-setup-code`,
    );
    expect(codeResponse.ok()).toBe(true);
    const code = (await codeResponse.json()).code as string;
    await page.getByLabel("一次性设置码").fill(code);
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();

    await expect(page).toHaveURL(/\/configuration$/);
    await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
    expect(
      await (
        await request.get(`${harness.base}/__harness__/account-state`)
      ).json(),
    ).toEqual({ accountCount: 1, firstAdministratorRequired: false });

    await page.getByRole("button", { name: "API 令牌", exact: true }).click();
    const panel = page.getByRole("region", { name: "API 令牌" });
    const name = panel.getByLabel("令牌名称");
    const scope = panel.getByLabel("权限");
    const days = panel.getByLabel("有效期（天）");
    const issue = panel.getByRole("button", { name: "签发令牌" });
    const issueRequests: unknown[] = [];
    page.on("request", (submission) => {
      if (
        submission.method() === "POST" &&
        new URL(submission.url()).pathname === "/api/auth/tokens"
      ) {
        issueRequests.push(submission.postDataJSON());
      }
    });

    const readList = async () => {
      const response = await page.request.get(
        `${harness.base}/api/auth/tokens`,
      );
      expect(response.status()).toBe(200);
      const { items } = (await response.json()) as {
        items: {
          name: string;
          scope: string;
          createdAt: string;
          expiresAt: string;
        }[];
      };
      return items.map((item) => ({
        name: item.name,
        scope: item.scope,
        days:
          (Date.parse(item.expiresAt) - Date.parse(item.createdAt)) /
          86_400_000,
      }));
    };

    await expect(panel.getByText("尚未签发 API 令牌。")).toBeVisible();
    await expect(scope).toHaveValue("read_only");
    await expect(days).toHaveValue("90");
    await expect(issue).toBeDisabled();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await name.press("Enter");

    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"], {
        origin: harness.base,
      });
    const invalidName = "monitor\tinvalid";
    await page.evaluate(
      (value) => navigator.clipboard.writeText(value),
      invalidName,
    );
    await name.press("ControlOrMeta+V");
    await expect(name).toHaveValue(invalidName);
    await expect(name).toHaveAccessibleDescription(
      "令牌名称不能包含制表符，请重新输入。",
    );
    await expect(issue).toBeDisabled();
    await name.press("Enter");

    await days.fill("366");
    await expect(days).toHaveAccessibleDescription(
      "有效期必须是 1–365 的整数天。",
    );
    await expect(days).toHaveValue("366");
    await name.fill("manager");
    await expect(name).not.toHaveAttribute("aria-invalid", "true");
    await expect(issue).toBeDisabled();
    await days.press("Enter");
    expect(await readList()).toEqual([]);
    expect(issueRequests).toHaveLength(0);

    await scope.selectOption("admin");
    await days.fill("30");
    await expect(days).not.toHaveAttribute("aria-invalid", "true");
    await expect(issue).toBeEnabled();
    await issue.click();
    const plaintext = panel.getByLabel("新令牌明文");
    await expect(plaintext).toHaveText(/^mf_/);
    const managerToken = await plaintext.innerText();
    await panel.getByRole("button", { name: "我已保存" }).click();
    await expect(plaintext).toHaveCount(0);
    await expect(
      panel
        .getByRole("row", { name: /manager/ })
        .getByRole("cell", { name: "管理员", exact: true }),
    ).toBeVisible();
    expect(await readList()).toEqual([
      { name: "manager", scope: "admin", days: 30 },
    ]);
    const managerAudit = await request.get(
      `${harness.base}/api/security-audit`,
      {
        headers: { Authorization: `Bearer ${managerToken}` },
      },
    );
    expect(managerAudit.status()).toBe(200);

    await expect(scope).toHaveValue("read_only");
    await expect(days).toHaveValue("90");
    await expect(issue).toBeDisabled();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await name.fill("monitor");
    await issue.click();
    await expect(plaintext).toHaveText(/^mf_/);
    const monitorToken = await plaintext.innerText();
    await panel.getByRole("button", { name: "我已保存" }).click();
    await expect(plaintext).toHaveCount(0);
    await expect(
      panel
        .getByRole("row", { name: /monitor/ })
        .getByRole("cell", { name: "只读", exact: true }),
    ).toBeVisible();
    expect(await readList()).toEqual([
      { name: "monitor", scope: "read_only", days: 90 },
      { name: "manager", scope: "admin", days: 30 },
    ]);
    expect(issueRequests).toEqual([
      { name: "manager", scope: "admin", expiresInDays: 30 },
      { name: "monitor", scope: "read_only", expiresInDays: 90 },
    ]);
    const monitorHeaders = { Authorization: `Bearer ${monitorToken}` };
    const monitorTasks = await request.get(`${harness.base}/api/tasks`, {
      headers: monitorHeaders,
    });
    const monitorAudit = await request.get(
      `${harness.base}/api/security-audit`,
      {
        headers: monitorHeaders,
      },
    );
    expect(monitorTasks.status()).toBe(200);
    expect(monitorAudit.status()).toBe(403);
  } finally {
    harness.server.kill("SIGTERM");
    await rm(harness.directory, { recursive: true, force: true });
  }
});

test("[Task60.1] the native entry checks the session before its card, guides host codes and hands off to the real app", async ({
  page,
  request,
}) => {
  const harness = await startAccountHarness(request, PORT + 3);
  try {
    await page.setViewportSize({ width: 1440, height: 960 });
    // Hold the real status read briefly so the checking card itself is
    // observable; no timer in the product decides when the form appears.
    await page.route("**/api/auth/status", async (route) => {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 700));
      await route.continue();
    });
    const navigation = page.goto(`${harness.base}/`);
    await expect(
      page.getByRole("heading", { name: "正在检查登录状态" }),
    ).toBeVisible();
    await expect(page.getByLabel("账号")).toHaveCount(0);
    await navigation;
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    await page.unroute("**/api/auth/status");

    // The root owns its own themed card rather than the backend shell.
    await expect(page.locator(".mf-shell-entry .mf-entry-card")).toBeVisible();
    await expect(page.locator(".mf-shell-sidebar")).toBeHidden();
    await expect(page.locator(".mf-shell-topbar")).toBeHidden();
    // The default scene is a real same-origin production asset.
    expect(
      await page
        .locator(".mf-scene-wall .mf-scene-image")
        .evaluate((node) => window.getComputedStyle(node).backgroundImage),
    ).toContain("/appearance/snow-mountain-night.svg");
    const wallResponse = await request.get(
      `${harness.base}/appearance/snow-mountain-night.svg`,
    );
    expect(wallResponse.status()).toBe(200);
    expect(wallResponse.headers()["content-type"]).toBe("image/svg+xml");

    // The restored skip link is the first Tab stop on the entry. Enter moves
    // focus to the main content that owns the authentication card, and the
    // operator can continue straight into the host guidance.
    const setupHelp = page.locator(".mf-entry-host-help summary");
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "跳到主要内容" });
    await expect(skipLink).toBeVisible();
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();
    await expect(page).toHaveURL(/#main-content$/);
    await page.keyboard.press("Tab");
    await expect(setupHelp).toBeFocused();

    // Host guidance is collapsed until the operator expands it by keyboard.
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(
        "docker compose exec -T api python -m mediaflow.host_operations issue-setup-code",
      ),
    ).toBeVisible();
    const copyCommand = page.getByRole("button", {
      name: "复制 Docker Compose 命令",
    });
    await expect(copyCommand).toBeVisible();
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await copyCommand.click();
    await expect(copyCommand).toHaveText("已复制");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      "issue-setup-code",
    );
    await page.screenshot({
      path: `${TASK60_1_OUTPUT}/entry-setup-desktop.png`,
      fullPage: true,
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".mf-entry-card")).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `${TASK60_1_OUTPUT}/entry-setup-narrow.png`,
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 960 });

    const codeResponse = await request.post(
      `${harness.base}/__harness__/issue-setup-code`,
    );
    expect(codeResponse.ok()).toBe(true);
    const code = (await codeResponse.json()).code as string;
    await page.getByLabel("一次性设置码").fill(code);
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();

    // The real configured shell takes over at the existing System Settings
    // destination; the entry scene never replaces that page.
    await expect(page).toHaveURL(/\/configuration$/);
    await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();
    await expect(page.locator(".mf-shell-sidebar")).toBeVisible();
    await expect(page.locator(".mf-shell-entry")).toHaveCount(0);

    // The real account menu returns to the same revised entry after sign-out.
    await page.getByRole("button", { name: "账号菜单" }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
    await expect(page.locator(".mf-shell-entry .mf-entry-card")).toBeVisible();

    await page.getByRole("button", { name: "忘记密码？" }).click();
    await expect(page.getByRole("heading", { name: "重置密码" })).toBeVisible();
    const resetHelp = page.locator(".mf-entry-host-help summary");
    await resetHelp.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(
        "docker compose exec -T api python -m mediaflow.host_operations issue-reset-code --username <name>",
      ),
    ).toBeVisible();
    await page.screenshot({
      path: `${TASK60_1_OUTPUT}/entry-reset-desktop.png`,
      fullPage: true,
    });
    await page.getByRole("button", { name: "返回登录" }).click();
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();

    // A missing scene image leaves the same dark fallback and never blocks
    // the login card or a subsequent session check.
    await page.route("**/appearance/snow-mountain-night.svg", (route) =>
      route.abort(),
    );
    await page.reload();
    await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
    await expect(page.locator(".mf-entry-card")).toBeVisible();
    expect(
      await page
        .locator(".mf-scene-wall")
        .evaluate((node) => window.getComputedStyle(node).backgroundColor),
    ).toBe("rgb(13, 17, 36)");
  } finally {
    harness.server.kill("SIGTERM");
    await rm(harness.directory, { recursive: true, force: true });
  }
});

test("[Task60.3] both themes keep the real reset-code guidance readable at rest, focus, hover and expansion", async ({
  page,
  request,
}, testInfo) => {
  const harness = await startAccountHarness(request, PORT + 6);
  const readings: Array<{
    readonly label: string;
    readonly contrast: number;
    readonly color: string;
    readonly backdrop: string;
  }> = [];
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${harness.base}/`);
    await expect(
      page.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    await page
      .getByLabel("一次性设置码")
      .fill(await issueSetupCode(request, harness.base));
    await page.getByLabel("账号").fill("admin");
    await page.getByLabel("密码", { exact: true }).fill(INITIAL_PASSWORD);
    await page.getByLabel("确认密码").fill(INITIAL_PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();
    await expect(page).toHaveURL(/\/configuration$/);
    await expect(page.getByRole("button", { name: "账号菜单" })).toBeVisible();

    const helpDetails = page.locator(".mf-entry-host-help");
    const help = page.locator(".mf-entry-host-help summary");
    const resetHeading = page.getByRole("heading", {
      name: "重置密码",
    });
    const assertHelpReadable = async (label: string) => {
      const measured = await measureTextCarrier(page, help, label);
      readings.push({
        label,
        contrast: measured.contrast,
        color: measured.color,
        backdrop: measured.backdrop,
      });
      expect(
        measured.contrast,
        `${label} rendered ${measured.contrast}:1 (${measured.color} on ${measured.backdrop})`,
      ).toBeGreaterThanOrEqual(4.5);
    };
    const focusHelpByKeyboard = async (label: string) => {
      await resetHeading.focus();
      await page.keyboard.press("Tab");
      await expect(help).toBeFocused();
      const ring = await help.evaluate((element) => {
        const style = window.getComputedStyle(element);
        return {
          style: style.outlineStyle,
          width: Number.parseFloat(style.outlineWidth),
          color: style.outlineColor,
        };
      });
      expect(
        ring,
        `${label} keeps a visible keyboard focus ring`,
      ).toMatchObject({ style: "solid" });
      expect(ring.width, `${label} focus outline width`).toBeGreaterThanOrEqual(
        2,
      );
      await assertHelpReadable(label);
    };
    const expandHelpByKeyboard = async (label: string) => {
      await help.focus();
      await page.keyboard.press("Enter");
      await expect(helpDetails).toHaveAttribute("open", "");
      await assertHelpReadable(label);
    };
    const openResetEntry = async (scheme: "light" | "dark") => {
      if (!page.url().startsWith(`${harness.base}/configuration`)) {
        await page.getByRole("link", { name: "Configuration" }).click();
      }
      await page.getByRole("button", { name: "外观设置" }).click();
      await page
        .getByRole("radio", {
          name: scheme === "light" ? /通透浅色/ : /影院深色/,
        })
        .check();
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.dataset["appearanceScheme"],
          ),
        )
        .toBe(scheme);
      await signOut(page);
      await page.getByRole("button", { name: "忘记密码？" }).click();
      await expect(resetHeading).toBeVisible();
      await page.mouse.move(1, 1);
    };

    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    for (const scheme of ["light", "dark"] as const) {
      await openResetEntry(scheme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await assertHelpReadable(`${scheme} desktop rest`);
      await focusHelpByKeyboard(`${scheme} desktop keyboard focus`);
      await expandHelpByKeyboard(`${scheme} desktop expanded`);
      await help.hover();
      await assertHelpReadable(`${scheme} desktop hover`);
      await page.mouse.move(1, 1);

      const copy = page.getByRole("button", {
        name: "复制 Docker Compose 命令",
      });
      await copy.click();
      await expect(copy).toHaveText("已复制");
      expect(
        await page.evaluate(() => navigator.clipboard.readText()),
      ).toContain("issue-reset-code");
      await page.screenshot({
        path: `${TASK60_3_OUTPUT}/reset-help-${scheme}-desktop.png`,
        fullPage: true,
      });

      if ((await helpDetails.getAttribute("open")) !== null) {
        await help.click();
      }
      await expect(helpDetails).not.toHaveAttribute("open", "");
      await page.setViewportSize({ width: 390, height: 600 });
      await resetHeading.focus();
      await page.mouse.move(1, 1);
      await assertHelpReadable(`${scheme} narrow rest`);
      await focusHelpByKeyboard(`${scheme} narrow keyboard focus`);
      await expandHelpByKeyboard(`${scheme} narrow expanded`);
      await page.screenshot({
        path: `${TASK60_3_OUTPUT}/reset-help-${scheme}-390x600.png`,
        fullPage: true,
      });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: "返回登录" }).click();
      await expect(page.getByRole("heading", { name: "登录" })).toBeVisible();
      if (scheme === "light") {
        await submitSignIn(page, "admin", INITIAL_PASSWORD);
        await expect(
          page.getByRole("button", { name: "账号菜单" }),
        ).toBeVisible();
      }
    }

    const evidence = `${TASK60_3_OUTPUT}/reset-code-help-contrast.json`;
    writeFileSync(
      evidence,
      JSON.stringify({ measurements: readings }, null, 2),
    );
    await testInfo.attach("reset-code-help-contrast", {
      path: evidence,
      contentType: "application/json",
    });
  } finally {
    harness.server.kill("SIGTERM");
    await rm(harness.directory, { recursive: true, force: true });
  }
});

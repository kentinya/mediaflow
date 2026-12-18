import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authStore } from "../../shared/api/auth-store";
import { renderApp } from "../../../tests/utils";
import { exploreBrowsePayload } from "../../../tests/fixtures";

const ACCOUNT = {
  principalId: "account-1",
  accountId: "account-1",
  username: "admin",
  roles: ["admin"],
  permissions: ["read", "manage_configuration"],
};

function anonymous(
  firstAdministratorRequired = false,
  configurationRequired = false,
) {
  authStore.completeSessionRestore({
    firstAdministratorRequired,
    configurationRequired,
    account: null,
  });
}

function stubFetch(
  implementation: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>,
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(implementation);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  authStore.clearToken();
  authStore.clearIntendedPath();
  vi.unstubAllGlobals();
});

describe("EntryPage", () => {
  it("reads the server state before choosing first-administrator setup", async () => {
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/status") {
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: true,
          configurationRequired: true,
          account: null,
        });
      }
      return jsonResponse({}, 503);
    });
    authStore.beginSessionRestore();
    renderApp("/");
    expect(
      await screen.findByRole("heading", {
        name: "创建首位管理员",
      }),
    ).toBeVisible();
    expect(screen.getByLabelText("一次性设置码")).toBeVisible();
    const user = userEvent.setup();
    const help = screen.getByText("如何获取设置码").closest("details");
    expect(help).not.toHaveAttribute("open");
    await user.click(screen.getByText("如何获取设置码"));
    expect(help).toHaveAttribute("open");
    // Both deployment shapes name the command that runs against this instance.
    expect(
      screen.getByText(
        "docker compose exec -T api python -m mediaflow.host_operations issue-setup-code",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        ".venv/bin/python -m mediaflow.host_operations issue-setup-code",
      ),
    ).toBeVisible();
    expect(screen.getByText("MEDIAFLOW_CONFIG")).toBeVisible();
    expect(screen.getByText("MEDIAFLOW_DATA_DIR")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "登录" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/status",
      expect.objectContaining({ method: "GET", credentials: "same-origin" }),
    );
  });

  it("presents the checking card without a submittable form while the session read is pending", async () => {
    const responders: ((value: Response) => void)[] = [];
    stubFetch(
      () =>
        new Promise<Response>((resolve) => {
          responders.push(resolve);
        }),
    );
    authStore.completeSessionRestore({
      firstAdministratorRequired: false,
      configurationRequired: false,
      account: null,
    });
    authStore.beginSessionRestore();
    renderApp("/");
    expect(
      await screen.findByRole("heading", { name: "正在检查登录状态" }),
    ).toBeVisible();
    expect(screen.getByText("正在读取当前账号状态…")).toBeVisible();
    expect(screen.queryByLabelText("账号")).toBeNull();
    expect(screen.queryByRole("button", { name: "登录" })).toBeNull();
    expect(document.querySelector(".mf-entry-card")).not.toBeNull();
    await waitFor(() => expect(responders.length).toBeGreaterThan(0));
    for (const respond of responders) {
      respond(
        jsonResponse({
          authenticated: false,
          firstAdministratorRequired: false,
          configurationRequired: false,
          account: null,
        }),
      );
    }
    await waitFor(() => expect(authStore.getSessionStatus()).toBe("anonymous"));
    expect(await screen.findByRole("heading", { name: "登录" })).toBeVisible();
  });

  it("does not start a second sign-in while the first submission is pending", async () => {
    const user = userEvent.setup();
    let respond: (value: Response) => void = () => undefined;
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/login") {
        return await new Promise<Response>((resolve) => {
          respond = resolve;
        });
      }
      return jsonResponse(exploreBrowsePayload);
    });
    anonymous();
    renderApp("/");
    await user.type(await screen.findByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(screen.getByRole("button", { name: "正在登录…" })).toBeDisabled();
    const form = document.querySelector("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form as HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url) === "/api/auth/login"),
    ).toHaveLength(1);
    respond(jsonResponse({ account: ACCOUNT }));
    await waitFor(() => expect(authStore.getToken()).toBe("account-1"));
  });

  it("shows the ordinary sign-in form for an initialized anonymous instance", async () => {
    anonymous();
    // [Task60.3] A real planned deep link must not turn the login card into
    // an explanation of cookies or of the continuation address. The route
    // itself is still restored by the existing continuation path after login.
    authStore.setIntendedPath("/operations");
    authStore.setIntendedSearch("view=attention");
    renderApp("/");
    expect(await screen.findByRole("heading", { name: "登录" })).toBeVisible();
    expect(screen.getByLabelText("账号")).toBeVisible();
    expect(screen.getByLabelText("密码")).toBeVisible();
    expect(
      screen.getByRole("checkbox", {
        name: "在此设备保持登录",
      }),
    ).toBeVisible();
    expect(
      screen.queryByText(/After signing in you will return to/),
    ).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /HttpOnly|server-issued cookie|no prior write/i,
    );
  });

  it("signs in from root and continues to the Explore homepage", async () => {
    const user = userEvent.setup();
    stubFetch(async (input) => {
      if (String(input) === "/api/auth/login") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse(exploreBrowsePayload);
    });
    anonymous();
    renderApp("/");
    await user.type(await screen.findByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => expect(authStore.getToken()).toBe("account-1"));
    await screen.findByRole("region", { name: "探索" });
    expect(authStore.getAccount()?.username).toBe("admin");
    expect(authStore.getIntendedPath()).toBeNull();
  });

  it("continues to the intended path the AuthBoundary recorded", async () => {
    const user = userEvent.setup();
    stubFetch(async (input) => {
      if (String(input) === "/api/auth/login") {
        return jsonResponse({ account: ACCOUNT });
      }
      if (String(input) === "/api/media-libraries") {
        return jsonResponse({
          surface: "media_libraries",
          items: [],
          total: 0,
          sideEffects: "none",
        });
      }
      return jsonResponse(exploreBrowsePayload);
    });
    anonymous();
    authStore.setIntendedPath("/medialib/files");
    renderApp("/");
    await user.type(await screen.findByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => expect(authStore.getToken()).toBe("account-1"));
    expect(authStore.getIntendedPath()).toBeNull();
    await screen.findByRole("heading", { name: "媒体库" });
  });

  it("keeps the login name and clears only the password after invalid credentials", async () => {
    const user = userEvent.setup();
    stubFetch(async () =>
      jsonResponse(
        {
          error: {
            code: "invalid_credentials",
            message: "账号或密码不正确",
            details: {
              durableState: "no session was created",
              retrySafe: true,
              nextAction: "correct the account or password and try again",
            },
          },
        },
        401,
      ),
    );
    anonymous();
    renderApp("/");
    const username = await screen.findByLabelText("账号");
    const password = screen.getByLabelText("密码");
    await user.type(username, "admin");
    await user.type(password, "wrong-password");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByText("账号或密码不正确")).toBeVisible();
    expect(username).toHaveValue("admin");
    expect(password).toHaveValue("");
    expect(authStore.getToken()).toBeNull();
  });

  it("creates the first administrator from a host code and enters System Settings", async () => {
    const user = userEvent.setup();
    stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true);
    const { router } = renderApp("/");
    expect(
      await screen.findByRole("heading", {
        name: "创建首位管理员",
      }),
    ).toBeVisible();
    await user.type(screen.getByLabelText("一次性设置码"), "setup-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    expect(authStore.getToken()).toBe("account-1");
    expect(document.body.textContent).not.toContain("setup-code");
  });

  it("returns to sign in after the first administrator setup session ends", async () => {
    const user = userEvent.setup();
    stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true);
    const { router } = renderApp("/");
    await user.type(await screen.findByLabelText("一次性设置码"), "setup-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    expect(authStore.getFirstAdministratorRequired()).toBe(false);

    // A successful password change ends the setup session and returns to the
    // root.  The instance is initialized, so the same tab must offer sign-in,
    // not first-administrator setup.
    authStore.clearToken();
    await router.navigate({ to: "/" });
    expect(await screen.findByRole("heading", { name: "登录" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "创建首位管理员" }),
    ).toBeNull();
  });

  it("resets a password with a host reset code and returns to sign in", async () => {
    const user = userEvent.setup();
    stubFetch(async (input) => {
      if (String(input) === "/api/auth/reset") {
        return jsonResponse({ account: ACCOUNT, signedOut: true });
      }
      return jsonResponse({}, 503);
    });
    anonymous();
    renderApp("/");
    await user.click(await screen.findByRole("button", { name: "忘记密码？" }));
    await user.type(screen.getByLabelText("一次性重置码"), "reset-code");
    await user.type(screen.getByLabelText("新密码"), "new-correct-horse");
    await user.type(screen.getByLabelText("确认新密码"), "new-correct-horse");
    await user.click(screen.getByRole("button", { name: "重置密码" }));
    expect(await screen.findByText("密码已重置。")).toBeVisible();
    expect(screen.getByRole("heading", { name: "登录" })).toBeVisible();
    expect(document.body.textContent).not.toContain("reset-code");
  });

  it("reads back a lost sign-in reply and keeps the login identity", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/login") {
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: false,
          configurationRequired: false,
          account: null,
        });
      }
      return jsonResponse({}, 503);
    });
    anonymous();
    renderApp("/");
    const username = await screen.findByLabelText("账号");
    await user.type(username, "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByText("尚未登录")).toBeVisible();
    expect(username).toHaveValue("admin");
    expect(screen.getByLabelText("密码")).toHaveValue("");
    expect(authStore.getToken()).toBeNull();
    expect(
      screen.queryByText("no account or session changed", { exact: false }),
    ).toBeNull();
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url) === "/api/auth/login"),
    ).toHaveLength(1);
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/status",
      ),
    ).toHaveLength(1);
  });

  it("keeps the pending check when the status read is unavailable, then resolves it", async () => {
    const user = userEvent.setup();
    let statusUnavailable = true;
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/login") {
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        if (statusUnavailable) throw new Error("network down");
        return jsonResponse({
          authenticated: true,
          firstAdministratorRequired: false,
          configurationRequired: false,
          account: ACCOUNT,
        });
      }
      return jsonResponse(exploreBrowsePayload);
    });
    anonymous();
    renderApp("/");
    await user.type(await screen.findByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(
      await screen.findByText(
        "未能读取当前账号与登录状态，因此无法确认刚提交的请求。",
      ),
    ).toBeVisible();
    const check = screen.getByRole("button", {
      name: "重新检查",
    });
    expect(authStore.getToken()).toBeNull();

    statusUnavailable = false;
    await user.click(check);
    await waitFor(() => expect(authStore.getToken()).toBe("account-1"));
    await screen.findByRole("region", { name: "探索" });
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url) === "/api/auth/login"),
    ).toHaveLength(1);
  });

  it("exits completed setup after a lost bootstrap reply and signs in to System Settings", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: false,
          configurationRequired: true,
          account: null,
        });
      }
      if (String(input) === "/api/auth/login") {
        return jsonResponse({ account: ACCOUNT });
      }
      if (String(input) === "/api/configuration/status") {
        return jsonResponse({ setupRequired: true });
      }
      if (String(input) === "/api/auth/principal") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    authStore.setIntendedPath("/operations");
    authStore.setIntendedSearch("view=attention");
    const { router } = renderApp("/");
    await user.type(await screen.findByLabelText("一次性设置码"), "setup-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));
    expect(await screen.findByText("首位管理员已创建")).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "创建首位管理员" }),
    ).toBeNull();
    expect(screen.getByLabelText("账号")).toHaveValue("admin");
    expect(
      screen.getByText(
        "设置已完成，但此浏览器尚未登录。只有完成设置的那次提交创建了管理员账号。",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        "请用已创建的管理员账号登录，继续进入系统设置；账号和密码来自完成设置的那次提交。",
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/After signing in you will return to/),
    ).toBeNull();
    // [Task60.3] The ordinary login no longer carries technical session copy.
    expect(document.body.textContent).not.toMatch(
      /HttpOnly|server-issued cookie|no prior write/i,
    );

    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    expect(authStore.getToken()).toBe("account-1");
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/bootstrap",
      ),
    ).toHaveLength(1);
  });

  it("keeps the setup reconciliation open while the original submission may still commit", async () => {
    const user = userEvent.setup();
    let statusReads = 0;
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        statusReads += 1;
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: statusReads === 1,
          configurationRequired: true,
          account: null,
        });
      }
      if (String(input) === "/api/auth/login") {
        return jsonResponse({ account: ACCOUNT });
      }
      if (String(input) === "/api/configuration/status") {
        return jsonResponse({ setupRequired: true });
      }
      if (String(input) === "/api/auth/principal") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    const { router } = renderApp("/");
    await user.type(await screen.findByLabelText("一次性设置码"), "setup-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));

    expect(await screen.findByText("正在等待首次设置结果")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    expect(screen.queryByText("尚未创建管理员。")).toBeNull();
    expect(
      screen.queryByText(/Issue a new setup code on the MediaFlow host/),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "创建管理员" })).toBeDisabled();
    expect(statusReads).toBe(1);

    await user.click(screen.getByRole("button", { name: "检查当前状态" }));
    expect(await screen.findByText("首位管理员已创建")).toBeVisible();
    expect(screen.getByRole("heading", { name: "登录" })).toBeVisible();
    expect(screen.getByLabelText("账号")).toHaveValue("admin");
    expect(statusReads).toBe(2);

    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/bootstrap",
      ),
    ).toHaveLength(1);
  });

  it("offers a fresh setup code only after an explicit read still requires setup", async () => {
    const user = userEvent.setup();
    let statusReads = 0;
    let bootstrapCalls = 0;
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        bootstrapCalls += 1;
        if (bootstrapCalls === 1) throw new Error("network down");
        return jsonResponse({ account: ACCOUNT });
      }
      if (String(input) === "/api/auth/status") {
        statusReads += 1;
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: true,
          configurationRequired: true,
          account: null,
        });
      }
      if (String(input) === "/api/configuration/status") {
        return jsonResponse({ setupRequired: true });
      }
      if (String(input) === "/api/auth/principal") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    const { router } = renderApp("/");
    await user.type(await screen.findByLabelText("一次性设置码"), "old-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));

    expect(await screen.findByText("正在等待首次设置结果")).toBeVisible();
    expect(screen.queryByRole("button", { name: "使用新的设置码" })).toBeNull();
    expect(statusReads).toBe(1);
    expect(bootstrapCalls).toBe(1);

    await user.click(screen.getByRole("button", { name: "检查当前状态" }));
    expect(
      await screen.findByRole("button", { name: "使用新的设置码" }),
    ).toBeVisible();
    expect(statusReads).toBe(2);
    expect(bootstrapCalls).toBe(1);

    await user.click(screen.getByRole("button", { name: "使用新的设置码" }));
    expect(await screen.findByText("请输入新的设置码")).toBeVisible();
    expect(screen.getByLabelText("账号")).toHaveValue("admin");
    expect(screen.getByLabelText("一次性设置码")).toHaveValue("");
    expect(screen.getByLabelText("密码")).toHaveValue("");
    expect(screen.getByLabelText("确认密码")).toHaveValue("");
    expect(screen.getByLabelText("一次性设置码")).toHaveFocus();
    expect(statusReads).toBe(3);
    expect(bootstrapCalls).toBe(1);

    await user.type(screen.getByLabelText("一次性设置码"), "new-code");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    expect(bootstrapCalls).toBe(2);
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/status",
      ),
    ).toHaveLength(3);
  });

  it("hands a late completed setup to sign-in when preparing a new code", async () => {
    const user = userEvent.setup();
    let statusReads = 0;
    let bootstrapCalls = 0;
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        bootstrapCalls += 1;
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        statusReads += 1;
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: statusReads <= 2,
          configurationRequired: true,
          account: null,
        });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    renderApp("/");
    await user.type(await screen.findByLabelText("一次性设置码"), "old-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));
    await screen.findByText("正在等待首次设置结果");
    await user.click(screen.getByRole("button", { name: "检查当前状态" }));
    await screen.findByRole("button", { name: "使用新的设置码" });
    await user.click(screen.getByRole("button", { name: "使用新的设置码" }));

    expect(await screen.findByText("首位管理员已创建")).toBeVisible();
    expect(screen.getByRole("heading", { name: "登录" })).toBeVisible();
    expect(screen.getByLabelText("账号")).toHaveValue("admin");
    expect(statusReads).toBe(3);
    expect(bootstrapCalls).toBe(1);
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/bootstrap",
      ),
    ).toHaveLength(1);
  });

  it("continues an authenticated late setup when preparing a new code", async () => {
    const user = userEvent.setup();
    let statusReads = 0;
    stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        statusReads += 1;
        return jsonResponse(
          statusReads <= 2
            ? {
                authenticated: false,
                firstAdministratorRequired: true,
                configurationRequired: true,
                account: null,
              }
            : {
                authenticated: true,
                firstAdministratorRequired: false,
                configurationRequired: true,
                account: ACCOUNT,
              },
        );
      }
      if (String(input) === "/api/configuration/status") {
        return jsonResponse({ setupRequired: true });
      }
      if (String(input) === "/api/auth/principal") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    const { router } = renderApp("/");
    await user.type(await screen.findByLabelText("一次性设置码"), "old-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));
    await screen.findByText("正在等待首次设置结果");
    await user.click(screen.getByRole("button", { name: "检查当前状态" }));
    await screen.findByRole("button", { name: "使用新的设置码" });
    await user.click(screen.getByRole("button", { name: "使用新的设置码" }));

    await waitFor(() => expect(authStore.getToken()).toBe("account-1"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    expect(statusReads).toBe(3);
  });

  it("resolves a setup conflict through the server session state", async () => {
    const user = userEvent.setup();
    let statusReads = 0;
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        return jsonResponse(
          {
            error: {
              code: "setup_completed",
              message: "A first administrator already exists.",
              details: {
                durableState: "the one-time code was not consumed",
                retrySafe: false,
                nextAction: "sign in with the existing account",
              },
            },
          },
          409,
        );
      }
      if (String(input) === "/api/auth/status") {
        statusReads += 1;
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: false,
          configurationRequired: true,
          account: null,
        });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    renderApp("/");
    await user.type(
      await screen.findByLabelText("一次性设置码"),
      "competing-code",
    );
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));

    expect(await screen.findByText("首位管理员已创建")).toBeVisible();
    expect(screen.getByRole("heading", { name: "登录" })).toBeVisible();
    expect(screen.getByLabelText("账号")).toHaveValue("admin");
    // The rejected competing submission must not present its own credentials
    // as the account to use; only the completed setup created an account.
    expect(
      screen.getByText(/只有完成设置的那次提交创建了管理员账号。/),
    ).toBeVisible();
    expect(screen.getByText(/请用已创建的管理员账号登录/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "使用新的设置码" })).toBeNull();
    expect(statusReads).toBe(1);
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/bootstrap",
      ),
    ).toHaveLength(1);
  });

  it("continues directly to System Settings when the lost bootstrap cookie arrived", async () => {
    const user = userEvent.setup();
    stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        return jsonResponse({
          authenticated: true,
          firstAdministratorRequired: false,
          configurationRequired: true,
          account: ACCOUNT,
        });
      }
      if (String(input) === "/api/configuration/status") {
        return jsonResponse({ setupRequired: true });
      }
      if (String(input) === "/api/auth/principal") {
        return jsonResponse({ account: ACCOUNT });
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    authStore.setIntendedPath("/operations");
    authStore.setIntendedSearch("view=attention");
    const { router } = renderApp("/");
    await user.type(await screen.findByLabelText("一次性设置码"), "setup-code");
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));
    await waitFor(() => expect(authStore.getToken()).toBe("account-1"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/configuration"),
    );
    expect(authStore.getToken()).toBe("account-1");
  });

  it("reads back a lost reset reply and keeps the sign-in and reset-code paths", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/reset") {
        throw new Error("network down");
      }
      if (String(input) === "/api/auth/status") {
        return jsonResponse({
          authenticated: false,
          firstAdministratorRequired: false,
          configurationRequired: false,
          account: null,
        });
      }
      return jsonResponse({}, 503);
    });
    anonymous();
    renderApp("/");
    await user.click(await screen.findByRole("button", { name: "忘记密码？" }));
    await user.type(screen.getByLabelText("一次性重置码"), "reset-code");
    await user.type(screen.getByLabelText("新密码"), "new-correct-horse");
    await user.type(screen.getByLabelText("确认新密码"), "new-correct-horse");
    await user.click(screen.getByRole("button", { name: "重置密码" }));
    expect(await screen.findByText("密码重置结果未确认")).toBeVisible();
    expect(screen.getByRole("heading", { name: "登录" })).toBeVisible();
    expect(
      screen.getByText("请用新密码登录；若不接受，请在主机上重新生成重置码。"),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain("reset-code");
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url) === "/api/auth/reset"),
    ).toHaveLength(1);
  });

  it("shows a retry when the initial session check is unavailable", async () => {
    const fetchMock = stubFetch(async () => {
      throw new Error("network down");
    });
    authStore.beginSessionRestore();
    renderApp("/");
    expect(
      await screen.findByRole("heading", { name: "无法检查登录状态" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "重新检查" })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/status",
      expect.objectContaining({ method: "GET", credentials: "same-origin" }),
    );
    expect(authStore.isRejected()).toBe(false);
  });

  it("keeps an explicit setup rejection on the form without a status check", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/bootstrap") {
        return jsonResponse(
          {
            error: {
              code: "invalid_setup_code",
              message: "设置码无效或已过期",
              details: {
                durableState: "no account was created",
                retrySafe: true,
                nextAction: "请在主机上重新生成设置码，再提交一次。",
              },
            },
          },
          401,
        );
      }
      return jsonResponse({}, 503);
    });
    anonymous(true, true);
    renderApp("/");
    await user.type(
      await screen.findByLabelText("一次性设置码"),
      "expired-code",
    );
    await user.type(screen.getByLabelText("账号"), "admin");
    await user.type(screen.getByLabelText("密码"), "correct-horse");
    await user.type(screen.getByLabelText("确认密码"), "correct-horse");
    await user.click(screen.getByRole("button", { name: "创建管理员" }));

    expect(await screen.findByText("设置码无效或已过期")).toBeVisible();
    expect(
      screen.getByText("请在主机上重新生成设置码，再提交一次。"),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "创建首位管理员" }),
    ).toBeVisible();
    expect(screen.getByLabelText("账号")).toHaveValue("admin");
    expect(screen.getByLabelText("一次性设置码")).toHaveValue("");
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/status",
      ),
    ).toHaveLength(0);
  });

  it("keeps an explicit reset rejection on the reset form without a status check", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch(async (input) => {
      if (String(input) === "/api/auth/reset") {
        return jsonResponse(
          {
            error: {
              code: "invalid_reset_code",
              message: "重置码无效或已过期",
              details: {
                durableState: "no password or session changed",
                retrySafe: true,
                nextAction: "请在主机上重新生成重置码，再提交一次。",
              },
            },
          },
          401,
        );
      }
      return jsonResponse({}, 503);
    });
    anonymous();
    renderApp("/");
    await user.click(await screen.findByRole("button", { name: "忘记密码？" }));
    await user.type(screen.getByLabelText("一次性重置码"), "old-code");
    await user.type(screen.getByLabelText("新密码"), "new-correct-horse");
    await user.type(screen.getByLabelText("确认新密码"), "new-correct-horse");
    await user.click(screen.getByRole("button", { name: "重置密码" }));

    expect(await screen.findByText("重置码无效或已过期")).toBeVisible();
    expect(
      screen.getByText("请在主机上重新生成重置码，再提交一次。"),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "重置密码" })).toBeVisible();
    await user.click(screen.getByText("如何获取重置码"));
    expect(
      screen.getByText(
        "docker compose exec -T api python -m mediaflow.host_operations issue-reset-code --username <name>",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        ".venv/bin/python -m mediaflow.host_operations issue-reset-code --username <name>",
      ),
    ).toBeVisible();
    expect(screen.getByLabelText("一次性重置码")).toHaveValue("");
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => String(url) === "/api/auth/status",
      ),
    ).toHaveLength(0);
  });
});

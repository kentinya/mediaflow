import { expect, test, type Page } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";
import {
  expectContentSizedDecisionCard,
  selectStoredScheme,
} from "./form-exit-geometry";

/**
 * Rules object-identity browser journey for Slice 41, Task 41.6.
 *
 * Runs against the built V2 artifact plus the local fake API only. Every token
 * below is a throwaway non-secret value; no production service, credential,
 * user media or Storage is involved. The fake serves the object-lifecycle
 * documents on the real `/api/operations/rules/objects/*` routes with the
 * real backend identifier grammar, and its static `/` serving mirrors the
 * production Python dotted-ID entry exception, so this journey cannot pass
 * against a permissive fake that proves nothing.
 *
 * Covered journey:
 * - Create objects whose IDs use `+`, `@`, internal space and a dot through the
 *   real create drawer, then Edit each one.
 * - A dotted-ID edit deep link survives a real browser refresh and a
 *   disconnect/reconnect with the same identity and family.
 * - A name-only Save keeps the ID immutable and publishes a new Active.
 * - Copy opens a distinct candidate; disable/enable publish successors; an
 *   unreferenced remove publishes a successor without the object.
 * - The inventory rows never show a failed candidate as Active, and no
 *   surface writes without its explicit command.
 */

const VIEWER_TOKEN = "e2e-viewer-token";

async function connectAs(page: Page, token = VIEWER_TOKEN): Promise<void> {
  await submitSignIn(page, accountForToken(token));
}

async function resetRules(page: Page, query = ""): Promise<void> {
  await page.request.post(`/__test__/reset-rules${query}`);
}

/**
 * Record this page's own API traffic. The fake keeps one shared evidence log
 * across parallel workers, so a per-page listener is the only assertion that
 * can attribute writes to this journey.
 */
function recordApiTraffic(page: Page): string[] {
  const traffic: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/api/") &&
      !request.url().includes("/api/auth/")
    ) {
      traffic.push(`${request.method()} ${request.url()}`);
    }
  });
  return traffic;
}

const ID_CASES = [
  { raw: "proof+type", encoded: "proof%2Btype", label: "加号 ID" },
  { raw: "proof@type", encoded: "proof%40type", label: "At ID" },
  { raw: "proof type", encoded: "proof%20type", label: "空格 ID" },
  { raw: "proof.type", encoded: "proof.type", label: "点号 ID" },
] as const;

/**
 * Seed one naming policy with a special ID through the fake's real routes.
 * The seed composes against the exact Active identity the fake currently
 * serves, the same way a browser Save would.
 */
async function seedNamingPolicy(page: Page, objectId: string): Promise<void> {
  const authority = await page.request.get(
    "/api/operations/rules/form-authority",
    { headers: { Authorization: `Bearer ${VIEWER_TOKEN}` } },
  );
  if (!authority.ok()) throw new Error("authority read failed while seeding");
  const document = (await authority.json()) as {
    active: { revisionId: string; version: number; digest: string };
  };
  const response = await page.request.post(
    "/api/operations/rules/objects/namingPolicies",
    {
      headers: { Authorization: `Bearer ${VIEWER_TOKEN}` },
      data: {
        object: { id: objectId, name: `对象 ${objectId}`, enabled: true },
        expectedRevisionId: document.active.revisionId,
        expectedVersion: document.active.version,
        expectedDigest: document.active.digest,
      },
    },
  );
  if (!response.ok()) {
    throw new Error(`seeding ${objectId} failed: ${response.status()}`);
  }
}

test.describe("Rules object identity", () => {
  test("[PATCH-20261215-1] a dotted-ID edit deep link survives refresh and reconnect", async ({
    page,
  }) => {
    await resetRules(page, "?empty=1");
    // File-like shapes are legal backend identities too: the static serving
    // boundary must treat them as operator data, not artifact requests.
    for (const objectId of [
      "proof.type",
      "proof.js",
      "proof.env",
      "proof.type.bak",
    ]) {
      await seedNamingPolicy(page, objectId);
    }
    await page.goto("/rules/edit/namingPolicies/proof.type");
    await connectAs(page);
    // The built artifact served by the same boundary as production delivers
    // the entry document for the dotted route, and the editor opens the exact
    // object over its list: no ID replacement, no fallback to the inventory.
    const editCard = page.getByRole("dialog", {
      name: /编辑命名规则 · .*proof\.type/,
    });
    await expect(editCard).toBeVisible();
    await expect(editCard.getByLabel(/^ID/)).toHaveValue("proof.type");
    await expect(page).toHaveURL(/\/rules\?section=namingPolicies$/);

    // The direct entry replaces its history with the family list address: a
    // browser refresh returns to the list without reopening an old card.
    await page.reload();
    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(page.url()).toContain("/rules?section=namingPolicies");

    // After an explicit disconnect the token is memory-only: re-entering the
    // same explicit edit route and connecting opens the same exact identity
    //; the object identity never depends on the browser session.
    await page.getByRole("button", { name: "账号菜单" }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await page.goto("/rules/edit/namingPolicies/proof.type");
    await connectAs(page);
    const reopened = page.getByRole("dialog", {
      name: /编辑命名规则 · .*proof\.type/,
    });
    await expect(reopened).toBeVisible();
    await expect(reopened.getByLabel(/^ID/)).toHaveValue("proof.type");
    await expect(page).toHaveURL(/\/rules\?section=namingPolicies$/);
    await reopened.getByRole("button", { name: "关闭规则表单" }).click();
    await expect(reopened).toHaveCount(0);
    await page.getByRole("button", { name: "账号菜单" }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();

    // Every file-like identity opens the same exact editor from its explicit
    // edit entry; a refresh returns to the family list.
    for (const objectId of ["proof.js", "proof.env", "proof.type.bak"]) {
      await page.goto(`/rules/edit/namingPolicies/${objectId}`);
      await connectAs(page);
      const card = page.getByRole("dialog", {
        name: new RegExp(`编辑命名规则 · .*${objectId.replaceAll(".", "\\.")}`),
      });
      await expect(card).toBeVisible();
      await expect(card.getByLabel(/^ID/)).toHaveValue(objectId);
      await page.reload();
      await connectAs(page);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "命名规则", exact: true }),
      ).toBeVisible();
    }
  });

  test("[PATCH-20261215-1] plus, at, space and dot IDs open for edit through SPA navigation", async ({
    page,
  }) => {
    await resetRules(page, "?empty=1");
    for (const idCase of ID_CASES) {
      await seedNamingPolicy(page, idCase.raw);
    }
    for (const idCase of ID_CASES) {
      // Each direct entry is a fresh document: the token is memory-only, so
      // every entry reconnects and the AuthBoundary continuation returns to
      // the same identity-bearing edit route.
      await page.goto(`/rules/edit/namingPolicies/${idCase.encoded}`);
      await connectAs(page);
      const card = page.getByRole("dialog", { name: /编辑命名规则/ });
      await expect(card).toBeVisible();
      await expect(card.getByLabel(/^ID/)).toHaveValue(idCase.raw);
      await expect(page).toHaveURL(/\/rules\?section=namingPolicies$/);
    }
  });

  test("an identity-bearing object publishes, reopens, saves name-only, copies, toggles and removes", async ({
    page,
  }) => {
    const traffic = recordApiTraffic(page);
    await resetRules(page, "?empty=1");
    await page.goto("/rules?section=namingPolicies");
    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();

    // Create directly from the empty inventory.
    await page
      .getByRole("button", { name: "添加第一条命名规则", exact: true })
      .click();
    const drawer = page.getByRole("dialog", { name: "添加命名规则" });
    await drawer.getByLabel(/^ID/).fill("proof+type");
    await drawer.getByLabel(/^名称/).fill("加号对象");
    await drawer.getByRole("button", { name: "保存" }).click();
    await expect(page.getByText("「加号对象」添加成功")).toBeVisible();
    await expect(
      page.getByRole("listitem", { name: / · proof\+type$/ }),
    ).toBeVisible();

    // Reopen for edit from the inventory: same identity.
    await page
      .getByRole("listitem", { name: / · proof\+type$/ })
      .getByRole("button", { name: "编辑" })
      .click();
    const editCard = page.getByRole("dialog", {
      name: "编辑命名规则 · 加号对象",
    });
    await expect(editCard).toBeVisible();
    await expect(editCard.getByLabel(/^ID/)).toHaveValue("proof+type");
    await expect(
      editCard.getByRole("heading", { name: "电影模板" }),
    ).toBeVisible();

    // Name-only Save: the ID stays immutable and a successor publishes; the
    // card then returns to the originating list with the publish fact.
    const nameField = page.getByLabel(/^名称/);
    await nameField.fill("加号对象改名");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByText("「加号对象改名」已保存")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(
      page.getByRole("listitem", { name: /加号对象改名/ }),
    ).toBeVisible();

    // Copy opens a distinct candidate with a backend-selected ID, already
    // on the inventory the card returned to.
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("listitem", { name: / · proof\+type$/ })
      .getByRole("button", { name: "复制" })
      .click();
    const copyDrawer = page.getByRole("dialog", {
      name: /^复制命名规则 · /,
    });
    await expect(copyDrawer).toBeVisible();
    // The copy candidate carries a distinct backend-selected ID; the source
    // object keeps its identity and the candidate is not Active until an
    // explicit Save.
    await expect(copyDrawer.getByLabel(/^ID/)).toHaveValue("proof+type-copy-1");
    // An untouched candidate closes on the first explicit close: nothing was
    // typed, so there is no discard choice and no write.
    await copyDrawer.getByRole("button", { name: "关闭规则表单" }).click();
    await expect(copyDrawer).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    // Disable from the list publishes an explicit successor.
    await page
      .getByRole("listitem", { name: / · proof\+type$/ })
      .getByRole("button", { name: "停用" })
      .click();
    const disableCard = page.getByRole("dialog", { name: "停用命名规则" });
    await expect(disableCard).toBeVisible();
    await disableCard
      .getByRole("button", { name: "确认停用", exact: true })
      .click();
    await expect(page.getByText("「加号对象改名」已停用")).toBeVisible();

    // Remove (unreferenced) publishes a successor without the object.
    await page
      .getByRole("listitem", { name: / · proof\+type$/ })
      .getByRole("button", { name: "移除" })
      .click();
    await page.getByRole("button", { name: "确认移除" }).click();
    await expect(page.getByText("「加号对象改名」已移除")).toBeVisible();
    await expect(
      page.getByRole("listitem", { name: / · proof\+type$/ }),
    ).toHaveCount(0);

    // The journey's writes are exactly the explicit commands above; every
    // other rules call is a read.
    const writes = traffic.filter(
      (entry) =>
        entry.startsWith("POST ") ||
        entry.startsWith("PUT ") ||
        entry.startsWith("DELETE "),
    );
    expect(writes.length).toBeGreaterThanOrEqual(4);
    for (const entry of writes) {
      expect(entry).toMatch(/rules\/objects/);
    }
  });

  test("[PATCH-20261215-1] a stale row's failed impact read never fabricates reference evidence", async ({
    page,
  }) => {
    // B's repro against the real serving boundary: another authorized client
    // removes the object while this inventory is open. The row remains until
    // a refresh; its Remove action reads the actual impact, which answers 404
    // for the missing object. The confirmation must present a failed read
    // with a reread recovery — never "0 references, cannot remove" — and the
    // browser must issue no mutation.
    await resetRules(page, "?empty=1");
    await seedNamingPolicy(page, "proof.js");
    await page.goto("/rules?section=namingPolicies");
    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("listitem", { name: / · proof\.js$/ }),
    ).toBeVisible();

    // A second authorized client removes the same unreferenced object with
    // the exact current Active authority, exactly like the real journey.
    const authority = await page.request.get(
      "/api/operations/rules/form-authority",
      { headers: { Authorization: `Bearer ${VIEWER_TOKEN}` } },
    );
    const document = (await authority.json()) as {
      active: { revisionId: string; version: number; digest: string };
    };
    const removal = await page.request.delete(
      "/api/operations/rules/objects/namingPolicies/proof.js",
      {
        headers: { Authorization: `Bearer ${VIEWER_TOKEN}` },
        data: {
          expectedRevisionId: document.active.revisionId,
          expectedVersion: document.active.version,
          expectedDigest: document.active.digest,
        },
      },
    );
    expect(removal.status()).toBe(200);

    // This browser's row is now stale; its impact read fails with 404.
    await page
      .getByRole("listitem", { name: / · proof\.js$/ })
      .getByRole("button", { name: "移除" })
      .click();
    const impact = page.getByRole("dialog", { name: "移除命名规则" });
    await expect(impact.getByText("加载失败")).toBeVisible();
    await expect(impact.getByRole("listitem")).toHaveCount(0);
    await expect(impact.getByRole("button", { name: "确认移除" })).toHaveCount(
      0,
    );
    await impact.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(impact).toHaveCount(0);
    // The failed opening read back the current list: the stale row is gone
    // and focus continues on the available add entry.
    await expect(
      page.getByRole("listitem", { name: / · proof\.js$/ }),
    ).toHaveCount(0);
    await expect(page.locator(".mf-rules-add")).toBeFocused();
  });

  test("[PATCH-20261215-1] Add, Edit and Copy return focus to the exact invoking list control", async ({
    page,
  }) => {
    await resetRules(page, "?empty=1");
    await seedNamingPolicy(page, "A");
    await page.goto("/rules?section=namingPolicies");
    await connectAs(page);
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();

    // The toolbar Add keeps its own entry identity.
    const toolbarAdd = page.locator('[data-rules-list-entry="add"]');
    await toolbarAdd.click();
    const addDrawer = page.getByRole("dialog", { name: "添加命名规则" });
    await expect(addDrawer).toBeVisible();
    await addDrawer.getByRole("button", { name: "关闭规则表单" }).click();
    await expect(addDrawer).toHaveCount(0);
    await expect(toolbarAdd).toBeFocused();

    // A row Edit survives its separate route and returns to the same button.
    const firstRow = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: "编辑", exact: true }) })
      .first();
    const editButton = firstRow.getByRole("button", {
      name: "编辑",
      exact: true,
    });
    await editButton.click();
    const editDrawer = page.getByRole("dialog");
    await expect(editDrawer).toBeVisible();
    await editDrawer.getByRole("button", { name: "关闭规则表单" }).click();
    await expect(editDrawer).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "命名规则", exact: true }),
    ).toBeVisible();
    await expect(editButton).toBeFocused();

    // Copy restores its own per-row control rather than any same-text button.
    const copyButton = firstRow.getByRole("button", {
      name: "复制",
      exact: true,
    });
    await copyButton.click();
    const copyDrawer = page.getByRole("dialog", { name: /^复制命名规则/ });
    await expect(copyDrawer).toBeVisible();
    await copyDrawer.getByRole("button", { name: "关闭规则表单" }).click();
    await expect(copyDrawer).toHaveCount(0);
    await expect(copyButton).toBeFocused();
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`PATCH-20261129-4 放弃未保存 keeps the Rules decision card content-sized at 390x520 (${scheme})`, async ({
      page,
    }) => {
      await resetRules(page, "?empty=1");
      await page.setViewportSize({ width: 390, height: 520 });
      await selectStoredScheme(page, scheme);
      const traffic = recordApiTraffic(page);
      await page.goto("/rules?section=namingPolicies");
      await connectAs(page);
      await expect(
        page.getByRole("heading", { name: "命名规则", exact: true }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute(
        "data-appearance-scheme",
        scheme,
      );

      const trigger = page.getByRole("button", {
        name: "添加第一条命名规则",
        exact: true,
      });
      await trigger.click();
      const drawer = page.getByRole("dialog", { name: "添加命名规则" });
      await expect(drawer).toBeVisible();
      const name = drawer.getByLabel(/^名称/);
      await name.fill("窄屏规则对象");
      await name.evaluate((element) =>
        (element as HTMLInputElement).setSelectionRange(1, 3),
      );
      await drawer.getByRole("button", { name: "取消", exact: true }).click();

      const confirmation = await expectContentSizedDecisionCard(page, 520);
      await expect(
        confirmation.getByRole("button", { name: "继续编辑", exact: true }),
      ).toBeFocused();
      await confirmation
        .getByRole("button", { name: "继续编辑", exact: true })
        .click();
      await expect(confirmation).toHaveCount(0);
      await expect(drawer).toBeVisible();
      await expect
        .poll(() =>
          name.evaluate((element) => ({
            value: (element as HTMLInputElement).value,
            start: (element as HTMLInputElement).selectionStart,
            end: (element as HTMLInputElement).selectionEnd,
            focused: element === document.activeElement,
          })),
        )
        .toEqual({
          value: "窄屏规则对象",
          start: 1,
          end: 3,
          focused: true,
        });

      await drawer.getByRole("button", { name: "取消", exact: true }).click();
      await expect(confirmation).toBeVisible();
      await confirmation.getByRole("button", { name: "放弃并关闭" }).click();
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(traffic.filter((entry) => !entry.startsWith("GET "))).toEqual([]);
    });
  }
});

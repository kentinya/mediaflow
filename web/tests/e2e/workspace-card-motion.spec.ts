import { expect, test } from "@playwright/test";
import { signInThenOpen } from "./auth";

const entries = [
  {
    name: "整理规则",
    path: "/rules?section=namingPolicies",
    reset: "rules?empty=1",
    open: "添加第一条命名规则",
  },
  {
    name: "自动化",
    path: "/operations/automation",
    reset: "automation",
    open: "新建自动化任务",
  },
  { name: "任务中心", path: "/operations?run=job-001" },
  {
    name: "通知",
    path: "/operations/notifications",
    reset: "notifications",
    open: "查看定义",
  },
  {
    name: "存储管理",
    path: "/storage",
    reset: "storage",
    open: "查看 本地媒体",
  },
] as const;

for (const entry of entries) {
  test(`${entry.name} uses the same card and backdrop motion`, async ({
    page,
  }) => {
    if ("reset" in entry) {
      expect(
        (await page.request.post(`/__test__/reset-${entry.reset}`)).ok(),
      ).toBe(true);
    }
    await signInThenOpen(page, entry.path);
    if ("open" in entry) {
      await page.getByRole("button", { name: entry.open, exact: true }).click();
    }

    const layer = page.locator('[data-workspace-card-exit="true"]:visible');
    await expect(layer.getByRole("dialog")).toBeVisible();
    const motion = await layer.evaluate((element) => {
      const card = element.querySelector(
        ":scope > .mf-modal-card, :scope > .mf-automation-create-dialog",
      )!;
      const backdrop = element.querySelector(
        ":scope > .mf-modal-backdrop, :scope > .mf-automation-create-backdrop",
      )!;
      const read = (node: Element) => {
        const style = getComputedStyle(node);
        return [style.animationDuration, style.animationDelay];
      };
      const entrance = { card: read(card), backdrop: read(backdrop) };
      return new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          if (
            !element.matches(
              ".mf-modal-layer-exiting, .mf-automation-create-layer-exiting",
            )
          )
            return;
          observer.disconnect();
          resolve({
            entrance,
            exit: { card: read(card), backdrop: read(backdrop) },
          });
        });
        observer.observe(element, { attributeFilter: ["class"] });
        card
          .querySelector<HTMLButtonElement>(
            ".mf-modal-close, .mf-automation-create-close",
          )!
          .click();
      });
    });
    expect(motion).toEqual({
      entrance: { card: ["0.22s", "0s"], backdrop: ["0.2s", "0s"] },
      exit: { card: ["0.2s", "0s"], backdrop: ["0.1s", "0.1s"] },
    });
    await expect(layer).toHaveCount(0);
  });
}

test("reduced motion skips the workspace card entrance and exit", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInThenOpen(page, "/operations?run=job-001");
  const card = page.getByRole("dialog", { name: "运行详情" });
  await expect(card).toHaveCSS("animation-name", "none");
  await card.getByRole("button", { name: "关闭详情" }).click();
  await expect(card).toHaveCount(0);
});

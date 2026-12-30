import { expect, test } from "@playwright/test";
import { accountForToken, submitSignIn } from "./auth";

for (const { effect, fixture, copy } of [
  { effect: "verified", fixture: "result-write", copy: "主文件已移动" },
  {
    effect: "unverified",
    fixture: "result-write-unverified",
    copy: "文件效果待核对",
  },
]) {
  test(`Task Center shows the ${effect} file effect after a Result write failure`, async ({
    page,
  }, testInfo) => {
    await page.request.post("/__harness__/reset-automation-definitions");
    await page.request.post("/__harness__/restore-source-media");
    await page.request.post(
      "/__harness__/seed-run-once-mixed-scope?conflict=0",
    );

    await page.goto("/operations/automation/lifecycle");
    await submitSignIn(page, accountForToken("harness-admin-token"));
    const name = "Result publication fault";
    await page.getByLabel(/任务名称/).fill(name);
    await page.getByLabel(/资源库/).selectOption({ index: 1 });
    await page.getByLabel(/来源范围/).selectOption("subdirectory");
    await page.getByLabel("来源子目录").fill("电影");
    await page.getByRole("button", { name: "创建任务" }).click();
    await expect(page.locator(".mf-automation-success-toast")).toContainText(
      "已创建",
    );
    await page.goto("/operations/automation");
    const admission = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/run-once") &&
        response.status() === 202,
    );
    await page
      .getByRole("row")
      .filter({ hasText: name })
      .getByRole("button", { name: "运行一次" })
      .click();
    await page
      .getByRole("dialog", { name: "确认运行一次" })
      .getByRole("button", { name: "确认运行" })
      .click();
    const { taskId } = (await (await admission).json()) as { taskId: string };
    const worker = `/__harness__/run-automation-run-once-worker?discoveryId=${taskId}`;
    expect(
      await (
        await page.request.post(worker + `&failureFixture=${fixture}`)
      ).json(),
    ).toMatchObject({ advanced: true, status: "completed" });

    const detail = page.getByRole("dialog", { name: "运行详情" });
    const evidence = detail.getByRole("region", { name: "条目证据" });
    async function openEvidence() {
      await page.goto(`/operations?run=${taskId}`);
      await detail
        .getByRole("button", { name: /Two\.2002\.mkv.*查看证据/ })
        .click();
      await expect(
        evidence.getByText("整理结果写入失败", { exact: true }),
      ).toBeVisible();
      await expect(evidence.getByText(new RegExp(copy))).toBeVisible();
      if (effect === "unverified") {
        await expect(evidence.getByText(/主文件已移动/)).toHaveCount(0);
      }
      await expect(evidence.getByText(/Two \(2002\)\.mkv$/)).toBeVisible();
      await expect(
        evidence.getByText(/本次未执行文件操作|fixture-private/),
      ).toHaveCount(0);
      await expect(
        detail.getByRole("region", { name: "条目审核与恢复" }),
      ).toHaveCount(0);
      await evidence.getByText("技术诊断", { exact: true }).click();
      await expect(
        evidence.getByText("SQLITE_1811", { exact: true }),
      ).toBeVisible();
    }
    await openEvidence();
    await page.screenshot({
      path: testInfo.outputPath("result-publication-desktop.png"),
    });

    expect(
      await (await page.request.post("/__harness__/restart")).json(),
    ).toMatchObject({
      restarted: true,
    });
    expect(await (await page.request.post(worker)).json()).toMatchObject({
      advanced: false,
      status: "completed",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await openEvidence();
    await page.screenshot({
      path: testInfo.outputPath("result-publication-narrow.png"),
    });
  });
}

import { expect, type Page } from "@playwright/test";

export async function openOrganizingSource(
  page: Page,
  libraryName = "Unified media source",
): Promise<void> {
  await page.getByRole("link", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(/\/resourcelib\/files/);

  const strip = page.locator(".mf-library-strip");
  const sourceLabel = { name: libraryName, exact: true };
  const source = strip.getByRole("button", sourceLabel);
  const more = strip.getByRole("button", { name: "更多资源库", exact: true });
  await expect(source.or(more).first()).toBeVisible();
  if (await source.isVisible()) {
    await source.click();
  } else {
    await more.click();
    await page
      .getByRole("dialog", { name: "更多资源库", exact: true })
      .getByRole("button", sourceLabel)
      .click();
  }
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("region", { name: "资源库文件列表" }).getByRole("table"),
  ).toBeVisible();
}

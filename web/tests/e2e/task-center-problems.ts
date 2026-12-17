import { expect, type Locator, type Page } from "@playwright/test";

export const TASK_CENTER_TAIL = "[data-task-center-list-end]";

/** Find a seeded entry using the same viewport continuation as the operator. */
export async function findAttentionEntry(
  page: Page,
  inbox: Locator,
  entry: Locator,
): Promise<void> {
  const rows = inbox.locator("[data-problem-file-row]");
  const tail = inbox.locator(TASK_CENTER_TAIL);
  await expect(rows.first()).toBeVisible();
  while (!(await entry.isVisible()) && (await tail.count()) > 0) {
    const count = await rows.count();
    await tail.scrollIntoViewIfNeeded();
    await expect
      .poll(
        async () => (await rows.count()) > count || (await tail.count()) === 0,
      )
      .toBe(true);
    expect(new URL(page.url()).searchParams.has("problemCursor")).toBe(false);
  }
  await expect(entry).toBeVisible();
}

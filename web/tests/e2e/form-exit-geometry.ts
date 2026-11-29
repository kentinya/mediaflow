import { expect, type Page } from "@playwright/test";

/**
 * Shared proof for the independent discard confirmation (PATCH-20261129-4).
 *
 * The card must stay a compact, centered decision surface at the narrow and
 * short mobile sizes; the suspended form keeps its draft but is removed from
 * sight and the accessibility tree. Real entry flows open the card; these
 * helpers only measure and set up the browser-local appearance record.
 */

export type StoredScheme = "light" | "dark";

/**
 * Seed the same persisted appearance record the System Settings entry writes,
 * before the app boots. This is browser-local setup for the measured theme,
 * not an alternate form or form-exit entry.
 */
export async function selectStoredScheme(
  page: Page,
  scheme: StoredScheme,
): Promise<void> {
  await page.addInitScript(
    (value) => {
      window.localStorage.setItem(
        "mediaflow.appearance:v1",
        JSON.stringify(value),
      );
    },
    { v: 1, scheme, scene: "plain" },
  );
}

export interface DecisionCardGeometry {
  readonly card: {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
    readonly height: number;
  };
  readonly buttons: readonly {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
  }[];
  readonly viewport: { readonly width: number; readonly height: number };
  readonly pageWidth: number;
  readonly body: {
    readonly scrollHeight: number;
    readonly clientHeight: number;
    readonly overflowY: string;
  } | null;
}

/**
 * Assert the visible discard card is content-sized, vertically centered,
 * narrower and shorter than the viewport, and keeps both decisions inside its
 * own bounds. Returns the card locator for the caller's continue/discard path.
 */
export async function expectContentSizedDecisionCard(
  page: Page,
  viewportHeight: number,
): Promise<ReturnType<Page["getByRole"]>> {
  const confirmation = page.getByRole("alertdialog", {
    name: "放弃未保存的修改？",
  });
  await expect(confirmation).toBeVisible();
  // The original form stays mounted to own its draft, but is hidden and inert.
  await expect(
    page.locator(
      ".mf-modal-layer[hidden][inert], .mf-automation-create-layer[hidden][inert]",
    ),
  ).toHaveCount(1);
  // Measure the settled card: the entrance keyframe translates the card, so
  // its mid-animation box is not the final centered position.
  await confirmation.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });

  const measured = await confirmation.evaluate(
    (element): DecisionCardGeometry => {
      const card = element.getBoundingClientRect();
      const buttons = Array.from(
        element.querySelectorAll<HTMLElement>(".mf-modal-footer button"),
      ).map((button) => {
        const box = button.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
        };
      });
      const body = element.querySelector(".mf-form-exit-confirmation-body");
      return {
        card: {
          top: card.top,
          bottom: card.bottom,
          left: card.left,
          right: card.right,
          height: card.height,
        },
        buttons,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        pageWidth: document.documentElement.scrollWidth,
        body:
          body === null
            ? null
            : {
                scrollHeight: body.scrollHeight,
                clientHeight: body.clientHeight,
                overflowY: getComputedStyle(body).overflowY,
              },
      };
    },
  );

  expect(measured.viewport.height).toBe(viewportHeight);
  // Content-height, not the full-height generic mobile card (844 -> 836 or
  // 520 -> 512 before this correction). When the viewport truly cannot fit
  // the compact body, the card is capped and the body scrolls instead.
  if (viewportHeight < 260) {
    expect(measured.card.height).toBeLessThanOrEqual(viewportHeight - 7);
    expect(measured.body).not.toBeNull();
    expect(measured.body?.scrollHeight ?? 0).toBeGreaterThan(
      measured.body?.clientHeight ?? 0,
    );
  } else {
    expect(measured.card.height).toBeLessThan(viewportHeight * 0.65);
  }
  expect(measured.card.top).toBeGreaterThan(0);
  expect(measured.card.bottom).toBeLessThan(measured.viewport.height);
  expect(
    Math.abs(measured.card.top - (viewportHeight - measured.card.bottom)),
  ).toBeLessThanOrEqual(2);
  expect(measured.card.left).toBeGreaterThanOrEqual(0);
  expect(measured.card.right).toBeLessThanOrEqual(measured.viewport.width);
  expect(measured.pageWidth).toBeLessThanOrEqual(measured.viewport.width);
  // When a truly shorter viewport constrains the card, the body is the one
  // bounded scroll region, so the footer decisions stay reachable.
  expect(measured.body?.overflowY).toBe("auto");
  expect(measured.buttons).toHaveLength(2);
  for (const button of measured.buttons) {
    expect(button.top).toBeGreaterThanOrEqual(measured.card.top);
    expect(button.bottom).toBeLessThanOrEqual(measured.card.bottom);
    expect(button.top).toBeGreaterThanOrEqual(0);
    expect(button.bottom).toBeLessThanOrEqual(measured.viewport.height);
    expect(button.left).toBeGreaterThanOrEqual(measured.card.left);
    expect(button.right).toBeLessThanOrEqual(measured.card.right);
  }

  return confirmation;
}

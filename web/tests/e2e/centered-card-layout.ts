import { expect, type Locator } from "@playwright/test";

/**
 * Real browser geometry for the three centered Add/Edit cards shared by
 * ResourceLibrary, MediaLibrary and Storage.
 *
 * On a wide card the step rail and the one measured form body occupy the same
 * grid row, so the first field group starts directly under the card header
 * instead of after an empty block. When the card narrows, the rail stacks
 * directly above that same body in reading order. Both helpers read every
 * rendered box in one page evaluation; measuring each element in its own
 * round-trip would compare different frames of the card's entrance animation.
 * They never assert a class name in place of the arrangement an operator
 * actually sees.
 */

interface LayoutBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface CardLayout {
  readonly header: LayoutBox;
  readonly footer: LayoutBox;
  readonly rail: LayoutBox;
  readonly frame: LayoutBox;
  readonly body: LayoutBox;
  readonly group: LayoutBox;
}

/** One settled-frame read of the card's real boxes. */
async function measure(card: Locator): Promise<CardLayout> {
  return card.evaluate((element) => {
    const box = (selector: string): LayoutBox | null => {
      const node = element.querySelector(selector);
      if (node === null) return null;
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    const required = (selector: string): LayoutBox => {
      const value = box(selector);
      if (value === null) throw new Error(`${selector} is not rendered`);
      return value;
    };
    return {
      header: required(".mf-modal-header"),
      footer: required(".mf-modal-footer"),
      rail: required(".mf-files-drawer-steps"),
      frame: required(".mf-drawer-scroll"),
      body: required(".mf-files-drawer-body"),
      group: required(".mf-files-drawer-panel h3"),
    };
  });
}

/** Wide card: rail left, form body right, both on the same row. */
export async function expectRailBesideForm(card: Locator): Promise<void> {
  const layout = await measure(card);

  // Same row: the body's own top is level with the rail's top, on its right.
  expect(Math.abs(layout.frame.y - layout.rail.y)).toBeLessThanOrEqual(1);
  expect(layout.frame.x).toBeGreaterThanOrEqual(
    layout.rail.x + layout.rail.width - 1,
  );
  // The measured viewport starts below the card header and fills the frame.
  expect(
    Math.abs(layout.frame.y - (layout.header.y + layout.header.height)),
  ).toBeLessThanOrEqual(1);
  expect(Math.abs(layout.body.y - layout.frame.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(layout.body.x - layout.frame.x)).toBeLessThanOrEqual(1);
  // No empty block above the first field group.
  expect(layout.group.y - layout.body.y).toBeLessThanOrEqual(32);
}

/** Narrow card: the rail is directly above the same measured form body. */
export async function expectRailAboveForm(card: Locator): Promise<void> {
  const result = await card.evaluate((element) => {
    const box = (selector: string) => {
      const node = element.querySelector(selector);
      if (node === null) throw new Error(`${selector} is not rendered`);
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    const rail = box(".mf-files-drawer-steps");
    const frame = box(".mf-drawer-scroll");
    const header = box(".mf-modal-header");
    const footer = box(".mf-modal-footer");
    const body = element.querySelector<HTMLElement>(".mf-files-drawer-body");
    const frameElement =
      element.querySelector<HTMLElement>(".mf-drawer-scroll");
    if (body === null || frameElement === null) {
      throw new Error("the measured form body is not rendered");
    }
    const overflow = {
      clientHeight: body.clientHeight,
      scrollHeight: body.scrollHeight,
    };
    // The real form viewport owns the vertical overflow.
    body.scrollTop = body.scrollHeight;
    const reached = body.scrollTop;
    const scrolled = {
      header: box(".mf-modal-header"),
      footer: box(".mf-modal-footer"),
      frameScrollTop: frameElement.scrollTop,
    };
    body.scrollTop = 0;
    return { rail, frame, header, footer, overflow, reached, scrolled };
  });

  expect(Math.abs(result.frame.x - result.rail.x)).toBeLessThanOrEqual(1);
  expect(result.frame.y).toBeGreaterThan(result.rail.y);
  expect(
    result.frame.y - (result.rail.y + result.rail.height),
  ).toBeGreaterThanOrEqual(-1);
  expect(
    result.frame.y - (result.rail.y + result.rail.height),
  ).toBeLessThanOrEqual(1);

  // Where the content fits it cannot move; where it overflows it scrolls to
  // the last field while the card header and footer stay put. The frame never
  // becomes a second vertical scroller.
  if (result.overflow.scrollHeight > result.overflow.clientHeight + 1) {
    expect(result.reached).toBeGreaterThan(0);
    expect(result.reached).toBeLessThanOrEqual(
      result.overflow.scrollHeight - result.overflow.clientHeight,
    );
  } else {
    expect(result.reached).toBe(0);
  }
  expect(
    Math.abs(result.scrolled.header.y - result.header.y),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(result.scrolled.footer.y - result.footer.y),
  ).toBeLessThanOrEqual(1);
  expect(result.scrolled.frameScrollTop).toBe(0);
}

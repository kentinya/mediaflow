import { expect, type Page } from "@playwright/test";

/**
 * Shared proof that one Automation write command keeps the submitted card.
 *
 * The samples describe the card the operator is looking at: the same field
 * node, the same offset inside the scrolling body, the same body/footer
 * geometry, the unchanged primary words and the absence of progress or
 * reconciliation copy. They are taken from real entry flows (list card or
 * durable route) with only the response delivery held, so the in-flight frame
 * is the product's own state.
 */

export interface SubmissionSelectors {
  /** A real field of the form, e.g. `input#automation-create-name`. */
  readonly field: string;
  /** The body region that must keep its size and scroll position. */
  readonly body: string;
  /** The card's own attention container, when it has one. */
  readonly attention?: string;
}

export interface SubmissionSample {
  readonly fieldProbe: boolean;
  readonly fieldOffsetInBody: number | null;
  readonly bodyHeight: number;
  readonly bodyScrollTop: number;
  readonly footerTop: number | null;
  readonly footerHeight: number | null;
  /**
   * The footer's own published note. It is part of the submitted presentation:
   * waiting for the command is not a note of its own and must not replace it.
   */
  readonly footerNote: string | null;
  readonly primaryText: string | null;
  readonly primaryDisabled: boolean | null;
  readonly progressCopy: readonly string[];
  readonly attentionChildren: number;
}

const PROGRESS_COPY = [
  "正在创建…",
  "创建中…",
  "正在保存…",
  "保存中…",
  "正在创建，请稍候",
  "正在保存，请稍候",
  "发布结果待核对",
  "复制结果待核对",
  "上次创建结果待核对",
  "保存暂不可用",
];

/** Mark the field node so a re-rendered replacement is visible afterwards. */
export async function markSubmissionField(
  page: Page,
  selectors: SubmissionSelectors,
): Promise<void> {
  await page.evaluate(({ field }) => {
    document
      .querySelector<HTMLElement>(`[role="dialog"] ${field}`)
      ?.setAttribute("data-submission-probe", "same-node");
  }, selectors);
}

/**
 * Wait for the card's own finite animations so the "before" frame is the
 * settled submitted card, not a mid-entrance frame.
 */
async function settleCardAnimations(page: Page): Promise<void> {
  await page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    if (dialog === null) return;
    return Promise.all(
      dialog
        .getAnimations({ subtree: true })
        .filter((animation) =>
          Number.isFinite(animation.effect?.getComputedTiming().endTime),
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    ).then(() => undefined);
  });
}

export async function sampleSubmissionCard(
  page: Page,
  selectors: SubmissionSelectors,
): Promise<SubmissionSample> {
  await settleCardAnimations(page);
  return page.evaluate(
    ({ field, body, attention, progress }) => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      const fieldNode =
        dialog?.querySelector<HTMLInputElement>(
          `${field}[data-submission-probe="same-node"]`,
        ) ?? null;
      const bodyNode = dialog?.querySelector<HTMLElement>(body) ?? null;
      const footer = dialog?.querySelector<HTMLElement>("footer") ?? null;
      const primary =
        footer?.querySelector<HTMLButtonElement>("button:last-of-type") ?? null;
      const footerNote =
        footer
          ?.querySelector<HTMLElement>(".mf-automation-create-footer-note")
          ?.innerText.trim() ?? null;
      const attentionNode =
        attention === undefined
          ? null
          : (dialog?.querySelector<HTMLElement>(attention) ?? null);
      const text = dialog?.innerText ?? "";
      return {
        fieldProbe: fieldNode !== null,
        fieldOffsetInBody:
          fieldNode !== null && bodyNode !== null
            ? Math.round(
                fieldNode.getBoundingClientRect().top -
                  bodyNode.getBoundingClientRect().top +
                  bodyNode.scrollTop,
              )
            : null,
        bodyHeight: Math.round(bodyNode?.getBoundingClientRect().height ?? 0),
        bodyScrollTop: Math.round(bodyNode?.scrollTop ?? 0),
        footerTop:
          footer === null
            ? null
            : Math.round(footer.getBoundingClientRect().top),
        // Layout height, not the painted box: the exit animation scales the
        // whole card, which must not read as a footer resize.
        footerHeight: footer === null ? null : footer.offsetHeight,
        footerNote,
        primaryText:
          primary?.getAttribute("aria-label")?.trim() ||
          primary?.textContent?.trim() ||
          null,
        primaryDisabled:
          primary === null
            ? null
            : primary.disabled ||
              primary.getAttribute("aria-disabled") === "true",
        progressCopy: progress.filter((copy) => text.includes(copy)),
        attentionChildren: attentionNode?.childElementCount ?? 0,
      };
    },
    { ...selectors, progress: PROGRESS_COPY },
  );
}

/** Assert the in-flight frame equals the submitted one apart from the button. */
export function expectSubmittedPresentation(
  before: SubmissionSample,
  during: SubmissionSample,
): void {
  expect(during.fieldProbe).toBe(true);
  expect(during.fieldOffsetInBody).toBe(before.fieldOffsetInBody);
  expect(during.bodyHeight).toBe(before.bodyHeight);
  expect(during.bodyScrollTop).toBe(before.bodyScrollTop);
  expect(during.footerTop).toBe(before.footerTop);
  expect(during.footerHeight).toBe(before.footerHeight);
  expect(during.footerNote).toBe(before.footerNote);
  expect(during.primaryText).toBe(before.primaryText);
  expect(during.primaryDisabled).toBe(true);
  expect(during.progressCopy).toEqual([]);
  expect(during.attentionChildren).toBe(0);
}

export interface ExitFrame {
  readonly dialog: boolean;
  readonly primaryText: string | null;
  readonly primaryDisabled: boolean | null;
  readonly footerNote: string | null;
  readonly footerHeight: number | null;
  readonly successBlock: boolean;
}

/**
 * Record every rendered frame from the response release until the card is
 * gone. The exit must not re-enable the primary action, change its words or
 * insert an in-card success block.
 */
export async function startExitSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    interface Sample {
      dialog: boolean;
      primaryText: string | null;
      primaryDisabled: boolean | null;
      footerNote: string | null;
      footerHeight: number | null;
      successBlock: boolean;
    }
    const samples: Sample[] = [];
    let running = true;
    const tick = () => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      const primary =
        dialog?.querySelector<HTMLButtonElement>(
          "footer button:last-of-type",
        ) ?? null;
      const footer = dialog?.querySelector<HTMLElement>("footer") ?? null;
      const text = dialog?.innerText ?? "";
      samples.push({
        dialog: dialog !== null,
        primaryText:
          primary?.getAttribute("aria-label")?.trim() ||
          primary?.textContent?.trim() ||
          null,
        primaryDisabled:
          primary === null
            ? null
            : primary.disabled ||
              primary.getAttribute("aria-disabled") === "true",
        footerNote:
          footer
            ?.querySelector<HTMLElement>(".mf-automation-create-footer-note")
            ?.innerText.trim() ?? null,
        footerHeight: footer === null ? null : footer.offsetHeight,
        // Only an in-card success statement counts: field hints may legitimately
        // mention a completed edit without being the command's success block.
        successBlock: /已创建并启用。|创建成功，尚未启用。/.test(text),
      });
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (
      window as unknown as {
        __exitSampler: { samples: Sample[]; stop: () => void };
      }
    ).__exitSampler = {
      samples,
      stop: () => {
        running = false;
      },
    };
  });
}

export async function stopExitSampler(page: Page): Promise<ExitFrame[]> {
  return page.evaluate(() => {
    const sampler = (
      window as unknown as {
        __exitSampler?: { samples: ExitFrame[]; stop: () => void };
      }
    ).__exitSampler;
    sampler?.stop();
    return sampler?.samples ?? [];
  });
}

export function expectQuietSuccessExit(
  frames: readonly ExitFrame[],
  submittedLabel: string,
  submittedFooterNote: string,
): void {
  expect(frames.some((frame) => frame.dialog)).toBe(true);
  expect(frames.some((frame) => !frame.dialog)).toBe(true);
  const footerHeights = new Set(
    frames.filter((frame) => frame.dialog).map((frame) => frame.footerHeight),
  );
  // The footer's layout height is one value across the whole exit: waiting for
  // or settling the command never resizes it.
  expect([...footerHeights]).toHaveLength(1);
  for (const frame of frames) {
    if (!frame.dialog) continue;
    expect(frame.successBlock).toBe(false);
    // The exit keeps the submitted words and footer note, and never re-enables
    // the action.
    expect(frame.primaryText).toBe(submittedLabel);
    expect(frame.primaryDisabled).toBe(true);
    expect(frame.footerNote).toBe(submittedFooterNote);
  }
}

/** Verify the mounted workspace and the order of the two real CSS animations. */
export async function observeAutomationHandoff(page: Page) {
  await page.locator(".mf-automation-workspace").evaluate((workspace) => {
    workspace.setAttribute("data-observed-automation-handoff", "");
    const table = workspace.querySelector('table[aria-label="自动化任务"]');
    table?.setAttribute("data-observed-automation-handoff", "");
    workspace.addEventListener("animationstart", (event) => {
      const name = (event as AnimationEvent).animationName;
      if (
        name === "automation-success-enter" ||
        name === "mf-automation-create-exit"
      ) {
        workspace.setAttribute(
          "data-observed-automation-handoff",
          `${workspace.getAttribute("data-observed-automation-handoff") ?? ""}${name} `,
        );
      }
    });
  });
}

export async function expectAutomationHandoff(
  page: Page,
  options: { tableAlreadyPresent: boolean; reducedMotion?: boolean },
) {
  await expect(page.locator(".mf-automation-workspace")).toHaveAttribute(
    "data-observed-automation-handoff",
    options.reducedMotion
      ? ""
      : "mf-automation-create-exit automation-success-enter ",
  );
  if (options.tableAlreadyPresent) {
    await expect(
      page.locator('table[aria-label="自动化任务"]'),
    ).toHaveAttribute("data-observed-automation-handoff", "");
  }
}

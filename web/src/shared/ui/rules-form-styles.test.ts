/**
 * Structural regression for the Rules form CSS (Task 44.4 correction round 1).
 *
 * The rendered switch and the required-label markers were broken by two
 * selector conflicts rather than by missing declarations:
 *
 * 1. `.mf-rules-field input[type="checkbox"]` (0,2,1) out-specified
 *    `.mf-rules-switch input` (0,1,1), so the real 44x24 track was resized to
 *    1.15rem while its 18px thumb stayed translated 20px — visually a dot with
 *    the state text underneath.
 * 2. `.mf-rules-section-body label:not(.mf-rules-flag)` (0,3,2) out-specified
 *    `.mf-rules-field > label` (0,1,2) and forced `display: grid` onto the
 *    switch label and the inline required label, splitting the `*` onto its own
 *    row.
 *
 * jsdom does not apply the stylesheet, so this checks the exact selector
 * relationships that caused the defect. It is a structural guard, not a
 * substitute for the real-browser dimension assertions in
 * `web/tests/e2e/rules-readiness.spec.ts`.
 */

/// <reference types="node" />
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readStylesheet } from "./read-stylesheet";

// Vitest disables CSS processing, so the guard reads the exact stylesheet
// source from disk rather than a processed module.
const css = readStylesheet(
  resolve(dirname(fileURLToPath(import.meta.url)), "styles.css"),
);

/** Specificity of one simple selector: [ids, classes/attrs/pseudo-classes, types]. */
function specificity(selector: string): [number, number, number] {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length;
  const classes =
    (selector.match(/\.[\w-]+/g) ?? []).length +
    (selector.match(/\[[^\]]+\]/g) ?? []).length +
    (selector.match(/:(?!:)[\w-]+/g) ?? []).length;
  const types =
    (selector.match(/(^|[\s>+~,])([a-z][\w-]*)/g) ?? []).length +
    (selector.match(/::[\w-]+/g) ?? []).length;
  return [ids, classes, types];
}

function compare(
  a: [number, number, number],
  b: [number, number, number],
): number {
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

/** Every rule block whose selector list contains `needle`. */
function declarationsFor(needle: string): string[] {
  const blocks: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) {
    const selectors = match[1];
    if (selectors.includes(needle)) blocks.push(match[2]);
  }
  return blocks;
}

describe("Rules form switch CSS", () => {
  it("keeps the real switch track larger than the base checkbox rule", () => {
    const base = '.mf-rules-field input[type="checkbox"]';
    const scoped = ".mf-rules-field .mf-rules-switch input";
    const baseIndex = css.indexOf(base);
    const scopedIndex = css.indexOf(scoped);
    expect(baseIndex).toBeGreaterThan(-1);
    expect(scopedIndex).toBeGreaterThan(-1);
    // The scoped rule must exist and must not lose on specificity, or the
    // track silently shrinks back to the checkbox default.
    expect(
      compare(specificity(scoped), specificity(base)),
    ).toBeGreaterThanOrEqual(0);
    const scopedDeclarations = declarationsFor(scoped).join("\n");
    expect(scopedDeclarations).toContain("width: 42px");
    expect(scopedDeclarations).toContain("height: 24px");
    expect(scopedDeclarations).toContain("padding: 0");
  });

  it("keeps the switch row inline and aligned like the Files library switch", () => {
    const row = declarationsFor(".mf-rules-field > label.mf-rules-switch").join(
      "\n",
    );
    expect(row).toContain("display: flex");
    expect(row).toContain("align-items: center");
    expect(row).toContain("gap: 9px");
    expect(row).toContain("min-height: 35px");
  });

  it("keeps the switch track and thumb geometrically consistent", () => {
    const track = declarationsFor(".mf-rules-switch input").join("\n");
    const thumb = declarationsFor(".mf-rules-switch input::after").join("\n");
    const checked = declarationsFor(
      ".mf-rules-switch input:checked::after",
    ).join("\n");
    expect(track).toContain("width: 42px");
    expect(track).toContain("height: 24px");
    expect(thumb).toContain("width: 18px");
    // 3px inset + 18px thumb + 18px travel + 3px inset = 42px track, so the
    // checked thumb stays inside the track in both states.
    expect(checked).toContain("translateX(18px)");
  });
});

describe("Rules section label CSS", () => {
  it("does not force the grid layout onto the inline switch or field labels", () => {
    // The section-wide label selector must exclude the switch and the
    // Field-owned label, otherwise its grid display out-specifies their own
    // layout and the state text / required marker drops onto a second row.
    const sectionSelectors = css
      .match(/([^{}]*\.mf-rules-section-body[^{}]*)\{/g)
      ?.join("\n");
    expect(sectionSelectors).toBeDefined();
    const normalized = sectionSelectors?.replace(/\s+/g, "");
    expect(normalized).toContain(":not(.mf-rules-switch)");
    expect(normalized).toContain(":not(.mf-rules-field-label)");
    expect(normalized).toContain(":not(.mf-rules-chip)");
  });

  it("keeps the required marker inline with its own field label", () => {
    const label = declarationsFor(".mf-rules-field > label").join("\n");
    expect(label).toContain("display: block");
    const marker = css.includes(
      '.mf-rules-field > label[data-required="true"]::after',
    );
    expect(marker).toBe(true);
  });
});

describe("Rules workspace scene CSS", () => {
  it("leaves the page surface transparent so the shared scene can show through", () => {
    const pageDeclarations = declarationsFor(".mf-rules-page").join("\n");
    expect(pageDeclarations).toContain("display: grid");
    // The page geometry stays; an opaque page-wide carrier would hide the
    // shell's selected image in every margin and card gap.
    expect(pageDeclarations).not.toMatch(
      /(^|\n)\s*background(?:-color|-image)?\s*:/,
    );
  });

  it("keeps the header, category navigation and content on their own carriers", () => {
    for (const selector of [
      ".mf-rules-header",
      ".mf-rules-nav",
      ".mf-rules-family",
    ]) {
      const declarations = declarationsFor(selector).join("\n");
      expect(declarations).toContain("background: var(--theme-panel)");
      expect(declarations).toContain("border: 1px solid var(--theme-edge)");
    }
  });
});

describe("Rules workspace readability CSS", () => {
  it("keeps both card tabs at one fixed hit area in every state", () => {
    const tabs = declarationsFor(".mf-rules-card-tabs button").join("\n");
    expect(tabs).toContain("width: 128px");
    expect(tabs).toContain("min-width: 128px");
    expect(tabs).toContain("height: 36px");
    expect(tabs).toContain("flex: 0 0 auto");
    expect(tabs).toContain("border-color: var(--theme-edge)");
    const bar = declarationsFor(".mf-rules-card-tabs").join("\n");
    expect(bar).toContain("margin: -16px -20px 0");
  });

  it("aligns the template mirror and the real textarea box", () => {
    for (const selector of [".mf-template-mirror", ".mf-template-input"]) {
      const declarations = declarationsFor(selector).join("\n");
      expect(declarations).toContain("padding: 8px 10px");
      expect(declarations).toContain("line-height: 16px");
      expect(declarations).toContain("white-space: pre-wrap");
      expect(declarations).toContain("ui-monospace");
    }
    const input = declarationsFor(".mf-template-input").join("\n");
    expect(input).toContain("color: transparent");
    expect(input).toContain("background: transparent");
    expect(input).toContain("caret-color: var(--theme-ink)");
    for (const [tone, colour] of [
      ["identity", "#1d6fd8"],
      ["number", "#7a45c9"],
      ["tech", "#0d7a62"],
    ]) {
      expect(
        declarationsFor(`.mf-template-token[data-tone="${tone}"]`).join("\n"),
      ).toContain(`color: ${colour}`);
    }
  });

  it("keeps preview samples paired in two columns and the directory body in normal flow", () => {
    const samples = declarationsFor(".mf-rules-object-test-fields").join("\n");
    expect(samples).toContain(
      "grid-template-columns: repeat(2, minmax(0, 1fr))",
    );
    const frame = declarationsFor(".mf-rules-object-test-inputs").join("\n");
    expect(frame).toContain("grid-template-columns: minmax(0, 1fr)");
    // The paired tracks must also shrink their labels and native controls;
    // otherwise the input's intrinsic 184px width escapes a 149px column at
    // the two 390px viewports.
    const label = declarationsFor(".mf-rules-object-test-inputs label").join(
      "\n",
    );
    expect(label).toContain("min-width: 0");
    const controls = declarationsFor(".mf-rules-object-test-inputs input").join(
      "\n",
    );
    expect(controls).toContain("width: 100%");
    expect(controls).toContain("min-width: 0");
    expect(controls).toContain("max-width: 100%");
    const body = declarationsFor(
      ".mf-rules-path-card .mf-rules-path-body",
    ).join("\n");
    expect(body).toContain("display: flex");
    expect(body).toContain("flex-direction: column");
    const children = declarationsFor(
      ".mf-rules-path-card .mf-rules-path-body > *",
    ).join("\n");
    // A zero-height grid row used to let the list paint over the confirm and
    // manual-path controls; every direct child now keeps its own height.
    expect(children).toContain("flex: 0 0 auto");
  });

  it("keeps classification choices compact without exposing internal values", () => {
    const groups = declarationsFor(".mf-rules-chip-grid").join("\n");
    expect(groups).toContain(
      "grid-template-columns: repeat(2, minmax(0, 1fr))",
    );
    const chips = declarationsFor(
      ".mf-rules-chip-list\n  > .mf-rules-chip",
    ).join("\n");
    expect(chips).toContain("display: inline-flex");
    expect(chips).toContain("border-radius: 6px");
    const input = declarationsFor(
      '.mf-rules-chip-field .mf-rules-chip > input[type="checkbox"]',
    ).join("\n");
    expect(input).toContain("opacity: 0");
    const selected = declarationsFor(
      '.mf-rules-chip-list\n  > .mf-rules-chip[data-selected="true"]::before',
    ).join("\n");
    expect(selected).toContain('content: "✓"');
    const custom = declarationsFor(
      '.mf-rules-chip-list\n  > .mf-rules-chip[data-custom="true"]',
    ).join("\n");
    expect(custom).toContain("display: grid");
    expect(custom).toContain("grid-template-areas");
    expect(custom).toContain("max-width: 100%");
    expect(custom).toContain("min-width: 0");
    expect(custom).toContain("white-space: normal");
    expect(custom).toContain("overflow-wrap: anywhere");
    const customLabel = declarationsFor(
      '.mf-rules-chip[data-custom="true"] > .mf-rules-chip-label',
    ).join("\n");
    expect(customLabel).toContain("grid-area: label");
    expect(customLabel).toContain("min-width: 0");
    expect(customLabel).toContain("overflow-wrap: anywhere");
    const customMeta = declarationsFor(
      '.mf-rules-chip[data-custom="true"] > .mf-rules-chip-meta',
    ).join("\n");
    expect(customMeta).toContain("grid-area: meta");
    expect(customMeta).toContain("display: flex");
  });

  it("keeps the complete-flow sample controls inside their paired columns", () => {
    const label = declarationsFor(".mf-rules-complete-flow-inputs label").join(
      "\n",
    );
    expect(label).toContain("min-width: 0");
    const controls = declarationsFor(
      ".mf-rules-complete-flow-inputs input",
    ).join("\n");
    // The source select keeps its longest option's intrinsic 257px width
    // unless the control itself is allowed to shrink to the 160px track.
    expect(controls).toContain("width: 100%");
    expect(controls).toContain("min-width: 0");
    expect(controls).toContain("max-width: 100%");
    const panel = declarationsFor(".mf-rules-complete-flow").join("\n");
    expect(panel).toContain("padding: 14px");
    expect(panel).toContain("gap: 9px");
    const heading = declarationsFor(".mf-rules-complete-flow > h3").join("\n");
    expect(heading).toContain("margin: 0");
    const status = declarationsFor(".mf-rules-complete-flow-status").join("\n");
    expect(status).toContain("display: grid");
    const statusText = declarationsFor(
      ".mf-rules-complete-flow-status > p",
    ).join("\n");
    expect(statusText).toContain("margin: 0");
  });

  it("keeps the classification add-rule card smaller than the outer card", () => {
    const subdialog = declarationsFor(".mf-rules-subdialog").join("\n");
    expect(subdialog).toContain("width: min(650px");
    const outer = declarationsFor(".mf-rules-form-card").join("\n");
    expect(outer).toContain("width: min(760px, 100%)");
    // At every narrow/short breakpoint the sub-dialog keeps an inset and a
    // reduced max-height, leaving the outer card boundary visible around it.
    const layer = declarationsFor(".mf-rules-subdialog-layer").join("\n");
    expect(layer).toContain("padding: 16px");
    expect(subdialog).toContain("max-height: min(648px");
    const footer = declarationsFor(".mf-rules-subdialog-footer").join("\n");
    expect(footer).toContain("flex: 0 0 auto");
    const head = declarationsFor(".mf-rules-subdialog-head").join("\n");
    expect(head).toContain("flex: 0 0 auto");
  });

  it("keeps the desktop form card at the reference 720px height and two columns", () => {
    const card = declarationsFor(".mf-modal-card.mf-rules-form-card").join(
      "\n",
    );
    expect(card).toContain("height: min(720px");
    expect(card).toContain("max-height: min(720px");
    const sections = declarationsFor(".mf-rules-section-body").join("\n");
    expect(sections).toContain(
      "grid-template-columns: repeat(2, minmax(0, 1fr))",
    );
    const close = declarationsFor(".mf-rules-form-card .mf-modal-close").join(
      "\n",
    );
    expect(close).toContain("width: 35px");
    expect(close).toContain("height: 35px");
    const metadata = declarationsFor(".mf-rules-metadata-checks").join("\n");
    expect(metadata).toContain(
      "grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr)",
    );
  });

  it("uses fixed reference columns with a complete copyable identity", () => {
    const table = declarationsFor(".mf-rules-table").join("\n");
    expect(table).toContain("table-layout: fixed");
    expect(table).toContain("min-width: 825px");
    expect(
      declarationsFor(".mf-rules-table col.name-col").join("\n"),
    ).toContain("width: 26%");
    expect(
      declarationsFor(".mf-rules-table col.actions-col").join("\n"),
    ).toContain("width: 225px");
    const identity = declarationsFor(".mf-rules-identity").join("\n");
    expect(identity).toContain("flex-wrap: wrap");
    expect(identity).toContain("min-width: 0");
    expect(identity).toContain("overflow-wrap: anywhere");
    const code = declarationsFor(".mf-rules-identity code").join("\n");
    expect(code).toContain("border: 0");
    expect(code).toContain("background: transparent");
  });
});

describe("Rules narrow card CSS", () => {
  /** Every top-level media block matching one query. */
  function mediaBlocks(query: string): string[] {
    const blocks: string[] = [];
    let search = 0;
    while (true) {
      const start = css.indexOf(`@media ${query}`, search);
      if (start === -1) break;
      let depth = 0;
      let index = css.indexOf("{", start);
      const bodyStart = index;
      for (; index < css.length; index += 1) {
        if (css[index] === "{") depth += 1;
        else if (css[index] === "}") {
          depth -= 1;
          if (depth === 0) {
            blocks.push(css.slice(bodyStart, index + 1));
            search = index;
            break;
          }
        }
      }
      if (index >= css.length) throw new Error(`unclosed media block ${query}`);
    }
    return blocks;
  }

  /** The one media block that owns a distinctive selector. */
  function mediaBlock(query: string, needle: string): string {
    const block = mediaBlocks(query).find((entry) => entry.includes(needle));
    expect(block).toBeDefined();
    return block as string;
  }

  it("keeps the reference 16px page inset around the narrow form card", () => {
    const mobile = mediaBlock("(max-width: 720px)", ".mf-rules-form-card");
    expect(mobile).toContain(".mf-modal-card.mf-rules-form-card,");
    expect(mobile).toContain(".mf-modal-card.mf-rules-form-card-complex {");
    expect(mobile).toContain("width: min(760px, calc(100vw - 32px));");
  });

  it("keeps the reference narrow header, footer, tabs and paired fields", () => {
    const narrow = mediaBlock("(max-width: 680px)", ".mf-rules-card-scroll");
    expect(narrow).toContain(".mf-rules-form-card .mf-modal-header {");
    expect(narrow).toContain("padding: 10px 11px;");
    expect(narrow).toContain(".mf-rules-form-card .mf-modal-footer {");
    expect(narrow).toContain("min-height: 54px;");
    expect(narrow).toContain(".mf-rules-card-scroll {");
    expect(narrow).toContain("padding: 12px 12px 15px;");
    expect(narrow).toContain(".mf-rules-section-body {");
    expect(narrow).toContain("gap: 8px;");
    // The narrower child card still sits inside the 358px outer card.
    expect(narrow).toContain("width: calc(100vw - 54px);");
  });

  it("never collapses the paired section fields to one column", () => {
    const small = mediaBlock("(max-width: 560px)", ".mf-rules-table");
    expect(small).not.toContain(".mf-rules-section-body");
    expect(small).toContain("grid-template-columns: minmax(0, 1fr);");
  });
});

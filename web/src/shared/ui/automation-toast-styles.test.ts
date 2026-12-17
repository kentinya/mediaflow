/**
 * Structural guard for the Automation result notice entry timing.
 *
 * A save result and the two Run once refusals follow the card they close and
 * wait out its 200 ms exit; every other notice keeps its own entry timing.
 * jsdom does not apply the stylesheet, so this checks the selector
 * relationship while the native journeys measure the real entry in Chromium.
 */

/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "styles.css"),
  "utf8",
);

const motion = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "modal-card-motion.css"),
  "utf8",
);

const exitDelayRule =
  /html:has\(\.mf-modal-layer-exiting, \.mf-automation-create-layer-exiting\)[\s\S]*?\{\s*animation-delay:\s*var\(--mf-workspace-card-exit-duration\);\s*\}/;

describe("Automation result notice CSS", () => {
  it("delays entry during a card exit only for the results that follow it", () => {
    const rule = exitDelayRule.exec(motion)?.[0] ?? "";
    expect(rule).not.toBe("");
    expect(rule).toContain(".mf-automation-success-toast.is-save");
    expect(rule).toContain(".mf-automation-success-toast.is-card-exit-entry");
    // A bare toast selector would delay every notice, including the ones
    // another card's refusal or timeout shows.
    expect(rule).not.toMatch(/\.mf-automation-success-toast(?!\.)/);
  });

  it("keeps the compact lifecycle row and reduced motion unchanged", () => {
    expect(css).toMatch(
      /\.mf-automation-success-toast\.is-lifecycle\s*\{[^}]*animation-delay:\s*0\.16s/,
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.mf-automation-success-toast\s*\{\s*animation:\s*none;/,
    );
  });
});

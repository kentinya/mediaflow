/**
 * Structural regression for the independent discard confirmation geometry
 * (PATCH-20261129-4, third review P1).
 *
 * The compact decision card already declared `height: auto`, but the generic
 * mobile `.mf-modal-card` rule appears later and has the same single-class
 * specificity, so at 390px it stretched the confirmation to the full viewport
 * (836px at 390x844, 512px at 390x520). jsdom does not apply the stylesheet;
 * this guard checks the selector relationship, while
 * `web/tests/e2e/*.spec.ts` measure the real browser geometry through the
 * actual form entries.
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

function ruleBody(selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `missing rule ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

describe("Form exit confirmation CSS", () => {
  it("keeps the compact height above the generic mobile card rule", () => {
    // Two classes (0,2,0) out-rank the later single-class mobile
    // `.mf-modal-card` height (0,1,0); a single-class confirmation selector
    // would silently lose again.
    expect(css).not.toMatch(/(^|\n)\.mf-form-exit-confirmation\s*\{/);
    expect(ruleBody(".mf-modal-card.mf-form-exit-confirmation {")).toMatch(
      /height:\s*auto/,
    );
    expect(ruleBody(".mf-modal-card.mf-form-exit-confirmation {")).toMatch(
      /max-height:/,
    );
  });

  it("makes the body the bounded scroll region for a shorter viewport", () => {
    expect(
      ruleBody(".mf-form-exit-confirmation .mf-form-exit-confirmation-body {"),
    ).toMatch(/overflow-y:\s*auto/);
  });
});

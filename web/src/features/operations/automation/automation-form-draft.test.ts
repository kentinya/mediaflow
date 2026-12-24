import { afterEach, describe, expect, it } from "vitest";
import {
  readAutomationFormDraft,
  restoreAutomationFormDraft,
  writeAutomationFormDraft,
} from "./automation-form-draft";
import type { AutomationCreateForm } from "./automation-create-form";

const PRINCIPAL = "draft-owner";

function form(
  overrides: Partial<AutomationCreateForm> = {},
): AutomationCreateForm {
  return {
    id: "automation-draft",
    name: "Nightly",
    resourceLibraryId: "source",
    scopeMode: "root",
    sourceScope: "",
    itemLimit: "5",
    schedule: "interval",
    intervalValue: "1",
    intervalUnit: "hours",
    dailyTime: "08:00",
    weeklyDay: "1",
    weeklyTime: "08:00",
    cron: "",
    timezone: "UTC",
    enabled: false,
    ...overrides,
  };
}

afterEach(() => window.sessionStorage.clear());

describe("[Task66.3] Automation form drafts", () => {
  it("keeps only the fields this draft edited and takes peer changes elsewhere", () => {
    const baseline = form();
    const typed = form({ name: "Nightly retained" });
    expect(
      writeAutomationFormDraft(PRINCIPAL, "edit", "nightly", {
        form: typed,
        baseline,
      }),
    ).toBe(true);
    const draft = readAutomationFormDraft(PRINCIPAL, "edit", "nightly");
    expect(draft).not.toBeNull();
    const restored = restoreAutomationFormDraft(
      draft!,
      form({ name: "Nightly", itemLimit: "9" }),
    );
    expect(restored.definitionChanged).toBe(true);
    expect(restored.form.name).toBe("Nightly retained");
    expect(restored.form.itemLimit).toBe("9");
  });

  it("keeps drafts in this page session only and ignores refresh storage", () => {
    const subject = "refresh-only";
    window.sessionStorage.setItem(
      `mediaflow.operations.automation-form-draft:draft-owner:edit:${subject}`,
      JSON.stringify(form()),
    );
    expect(readAutomationFormDraft(PRINCIPAL, "edit", subject)).toBeNull();
    expect(
      writeAutomationFormDraft(PRINCIPAL, "edit", subject, {
        form: form({ name: "Session" }),
        baseline: form(),
      }),
    ).toBe(true);
    expect(readAutomationFormDraft(PRINCIPAL, "edit", subject)?.form.name).toBe(
      "Session",
    );
    expect(writeAutomationFormDraft(PRINCIPAL, "edit", subject, null)).toBe(
      true,
    );
    expect(readAutomationFormDraft(PRINCIPAL, "edit", subject)).toBeNull();
  });
});

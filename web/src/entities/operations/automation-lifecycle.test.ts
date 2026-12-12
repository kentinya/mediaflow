import { describe, expect, it } from "vitest";
import {
  AutomationLifecycleNormalizationError,
  normalizeAutomationCopyCandidate,
  normalizeAutomationCopyIntent,
  normalizeAutomationEditProjection,
  normalizeAutomationFormAuthority,
  normalizeAutomationPublication,
  normalizeAutomationRemovalImpact,
  normalizeAutomationRemovalIntent,
  normalizeAutomationSchedulePreview,
} from "./automation-lifecycle";

/**
 * Focused fail-closed normalization regressions for the native Automation
 * definition lifecycle documents. Every contradictory state block makes the
 * whole response malformed so the UI renders no control instead of guessing
 * authority, and a copy candidate can never arrive enabled.
 */

function formAuthorityPayload(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    active: {
      revisionId: "rev-1",
      version: 3,
      revisionSequence: 2,
      status: "active",
      digest: "a".repeat(64),
    },
    sideEffects: "none",
    fields: ["id", "name", "resourceLibraryId", "mode", "itemLimit"],
    defaults: { name: "", enabled: false },
    resourceLibraries: [
      {
        id: "source",
        name: "Source",
        enabled: true,
        storageId: "s",
        storagePath: "Media",
      },
    ],
    enums: {
      modes: ["automatic-organization"],
      scheduleTypes: ["interval", "cron"],
    },
    limits: {
      id: 64,
      name: 120,
      sourceScope: 1024,
      timezone: 64,
      itemLimit: { minimum: 1, maximum: 10000 },
      intervalSeconds: { minimum: 1, maximum: 31536000 },
    },
    actions: {
      create: true,
      edit: true,
      copy: true,
      toggle: true,
      remove: true,
    },
    ...overrides,
  };
}

describe("normalizeAutomationFormAuthority", () => {
  it("keeps the exact Active identity and typed references", () => {
    const model = normalizeAutomationFormAuthority(formAuthorityPayload());
    expect(model.active.revisionId).toBe("rev-1");
    expect(model.active.digest).toHaveLength(64);
    expect(model.resourceLibraries[0]?.id).toBe("source");
    expect(model.modes).toEqual(["automatic-organization"]);
    expect(model.limits.itemLimitMaximum).toBe(10000);
  });

  it("fails closed when the advertised mode list is not the runnable set", () => {
    // The current authority advertises exactly the runnable mode. An unknown
    // value is malformed evidence: filtering it would hide that the form is
    // rendering a narrowed view of the backend's real authority.
    expect(() =>
      normalizeAutomationFormAuthority(
        formAuthorityPayload({
          enums: {
            modes: ["scan-only", "automatic-organization", "scan-and-plan"],
            scheduleTypes: ["interval", "cron"],
          },
        }),
      ),
    ).toThrow(AutomationLifecycleNormalizationError);
    expect(() =>
      normalizeAutomationFormAuthority(
        formAuthorityPayload({
          enums: {
            modes: ["scan-only", "scan-and-plan"],
            scheduleTypes: ["interval"],
          },
        }),
      ),
    ).toThrow(AutomationLifecycleNormalizationError);
  });

  it("fails closed on unknown enums and malformed collections", () => {
    for (const payload of [
      formAuthorityPayload({
        enums: { modes: ["hacked"], scheduleTypes: ["interval"] },
      }),
      formAuthorityPayload({
        enums: { modes: [], scheduleTypes: ["interval"] },
      }),
      formAuthorityPayload({ fields: "many" }),
      formAuthorityPayload({ resourceLibraries: "many" }),
      formAuthorityPayload({ active: { revisionId: "rev-1" } }),
    ]) {
      expect(() => normalizeAutomationFormAuthority(payload)).toThrow(
        AutomationLifecycleNormalizationError,
      );
    }
  });
});

describe("normalizeAutomationEditProjection", () => {
  it("accepts the published and draft-only states only", () => {
    const base = {
      definition: {
        id: "nightly",
        name: "Nightly",
        enabled: false,
        resourceLibraryId: "source",
        mode: "automatic-organization",
        itemLimit: 10,
        sourceScope: null,
        intervalSeconds: 3600,
        cron: null,
        timezone: null,
      },
      active: {
        revisionId: "rev-1",
        version: 1,
        revisionSequence: 1,
        status: "active",
        digest: "b".repeat(64),
      },
    };
    expect(
      normalizeAutomationEditProjection({ ...base, definitionState: "active" })
        .definitionState,
    ).toBe("active");
    expect(
      normalizeAutomationEditProjection({
        ...base,
        definitionState: "draft-only",
      }).definitionState,
    ).toBe("draft-only");
    expect(
      normalizeAutomationEditProjection({
        ...base,
        definitionState: "historical",
      }).definitionState,
    ).toBe("historical");
    for (const state of ["published", null, 1]) {
      expect(() =>
        normalizeAutomationEditProjection({ ...base, definitionState: state }),
      ).toThrow(AutomationLifecycleNormalizationError);
    }
  });

  it("accepts a fractional interval value as a finite number", () => {
    const base = {
      definition: {
        id: "sub-second",
        name: "Sub-second",
        enabled: false,
        resourceLibraryId: "source",
        mode: "automatic-organization",
        itemLimit: 10,
        sourceScope: null,
        intervalSeconds: 1.5,
        cron: null,
        timezone: null,
      },
      active: {
        revisionId: "rev-1",
        version: 1,
        revisionSequence: 1,
        status: "active",
        digest: "b".repeat(64),
      },
      definitionState: "active",
    };
    const model = normalizeAutomationEditProjection(base);
    expect(model.definition.intervalSeconds).toBe(1.5);
    // A non-finite interval is malformed data, not a valid schedule.
    expect(() =>
      normalizeAutomationEditProjection({
        ...base,
        definition: { ...base.definition, intervalSeconds: Number.NaN },
      }),
    ).toThrow();
  });
});

describe("normalizeAutomationCopyIntent", () => {
  const active = {
    revisionId: "rev-2",
    version: 2,
    revisionSequence: 2,
    status: "active",
    digest: "c".repeat(64),
  };

  it("projects a committed copy reconciliation", () => {
    const model = normalizeAutomationCopyIntent({
      definitionId: "nightly",
      sourcePresent: true,
      committed: true,
      committedDefinitionId: "nightly-copy",
      committedName: "Nightly copy",
      currentDefinitionState: "current",
      currentDefinition: {
        id: "nightly-copy",
        name: "Nightly copy",
        enabled: false,
      },
      lastObserved: {
        auditId: "audit-1",
        action: "copy",
        occurredAt: "2026-01-01T00:00:00+00:00",
        candidateId: "nightly-copy",
        published: true,
      },
      observedCommands: 1,
      evidenceComplete: true,
      active,
      sideEffects: "none",
      nextAction: "the copy committed durably",
    });
    expect(model.committed).toBe(true);
    expect(model.committedDefinitionId).toBe("nightly-copy");
    expect(model.committedName).toBe("Nightly copy");
    expect(model.currentDefinitionState).toBe("current");
    expect(model.currentDefinition).toEqual({
      id: "nightly-copy",
      name: "Nightly copy",
      enabled: false,
    });
    expect(model.lastObserved?.candidateId).toBe("nightly-copy");
    expect(model.evidenceComplete).toBe(true);
  });

  it("projects a genuinely unpublished unknown outcome", () => {
    const model = normalizeAutomationCopyIntent({
      definitionId: "nightly",
      sourcePresent: true,
      committed: false,
      committedDefinitionId: null,
      lastObserved: null,
      observedCommands: 0,
      evidenceComplete: true,
      active,
      sideEffects: "none",
      nextAction: "no pending copy command was observed",
    });
    expect(model.committed).toBe(false);
    expect(model.committedDefinitionId).toBeNull();
    expect(model.evidenceComplete).toBe(true);
  });

  it("fails closed when the evidence-completeness signal is absent", () => {
    // An older or truncated response without the explicit completeness proof
    // must normalize to incomplete: the page may then never release the
    // duplicate-copy block on it.
    const model = normalizeAutomationCopyIntent({
      definitionId: "nightly",
      sourcePresent: true,
      committed: false,
      committedDefinitionId: null,
      lastObserved: null,
      observedCommands: 0,
      active,
      sideEffects: "none",
      nextAction: "no pending copy command was observed",
    });
    expect(model.evidenceComplete).toBe(false);
  });

  it("fails closed on a committed outcome without its identity", () => {
    expect(() =>
      normalizeAutomationCopyIntent({
        definitionId: "nightly",
        sourcePresent: true,
        committed: true,
        committedDefinitionId: null,
        lastObserved: null,
        observedCommands: 1,
        active,
        sideEffects: "none",
        nextAction: "committed",
      }),
    ).toThrow(AutomationLifecycleNormalizationError);
  });
});

describe("normalizeAutomationCopyCandidate", () => {
  const candidate = (enabled: boolean) => ({
    definition: {
      id: "nightly-copy",
      name: "Nightly copy",
      enabled,
      resourceLibraryId: "source",
      mode: "automatic-organization",
      itemLimit: 10,
      sourceScope: null,
      intervalSeconds: 3600,
      cron: null,
      timezone: null,
    },
    source: { id: "nightly", name: "Nightly" },
    sourceState: "active",
    active: {
      revisionId: "revision-active",
      version: 3,
      revisionSequence: 2,
      status: "active",
      digest: "a".repeat(64),
    },
  });

  it("accepts a disabled new-identity copy candidate", () => {
    const model = normalizeAutomationCopyCandidate(candidate(false));
    expect(model.definition.id).toBe("nightly-copy");
    expect(model.definition.enabled).toBe(false);
    expect(model.sourceId).toBe("nightly");
    expect(model.active.revisionSequence).toBe(2);
  });

  it("refuses a copy candidate that would inherit schedule authority", () => {
    expect(() => normalizeAutomationCopyCandidate(candidate(true))).toThrow(
      AutomationLifecycleNormalizationError,
    );
  });
});

describe("normalizeAutomationRemovalImpact", () => {
  it("projects the reference and authority evidence", () => {
    const model = normalizeAutomationRemovalImpact({
      definition: {
        id: "nightly",
        name: "Nightly",
        enabled: true,
        mode: "automatic-organization",
      },
      definitionState: "active",
      references: { total: 0, items: [], truncated: false },
      authority: {
        status: "active",
      },
      active: {
        revisionId: "rev-1",
        version: 1,
        revisionSequence: 1,
        status: "active",
        digest: "c".repeat(64),
      },
    });
    expect(model.referenceTotal).toBe(0);
    expect(model.authorityStatus).toBe("active");
  });

  it("fails closed on a contradictory definition state", () => {
    expect(() =>
      normalizeAutomationRemovalImpact({
        definition: { id: "nightly", name: "N", enabled: false },
        definitionState: "removed",
        references: { total: 0 },
        authority: { status: "none" },
        active: {
          revisionId: "r",
          version: 1,
          revisionSequence: 1,
          status: "active",
          digest: "d",
        },
      }),
    ).toThrow(AutomationLifecycleNormalizationError);
  });
});

describe("normalizeAutomationRemovalIntent", () => {
  const payload = (overrides: Record<string, unknown> = {}) => ({
    definitionId: "nightly",
    sourcePresent: false,
    committed: true,
    observedCommands: 1,
    evidenceComplete: true,
    lastObserved: {
      auditId: "audit-1",
      action: "remove",
      occurredAt: "2026-12-02T05:00:00+00:00",
      baseRevisionId: "rev-1",
      published: true,
      publishedRevisionId: "rev-2",
    },
    currentDefinitionState: "absent",
    active: null,
    sideEffects: "none",
    nextAction: "reload the current inventory",
    ...overrides,
  });

  it("accepts proved removal evidence and a separately unreadable current state", () => {
    const model = normalizeAutomationRemovalIntent(
      payload({ sourcePresent: null, currentDefinitionState: "unreadable" }),
    );
    expect(model.committed).toBe(true);
    expect(model.sourcePresent).toBeNull();
    expect(model.currentDefinitionState).toBe("unreadable");
    expect(model.lastObserved?.publishedRevisionId).toBe("rev-2");
  });

  it("[Task66.4] accepts this request's durable refusal evidence", () => {
    const model = normalizeAutomationRemovalIntent(
      payload({
        committed: false,
        rejection: {
          status: 409,
          code: "configuration_version_conflict",
          details: { reason: "configuration_updated" },
        },
        lastObserved: null,
      }),
    );
    expect(model.committed).toBe(false);
    expect(model.rejection).toEqual({
      status: 409,
      code: "configuration_version_conflict",
      details: { reason: "configuration_updated" },
    });
  });

  it("rejects an unknown current-state marker", () => {
    expect(() =>
      normalizeAutomationRemovalIntent(
        payload({ currentDefinitionState: "guessed" }),
      ),
    ).toThrow(AutomationLifecycleNormalizationError);
  });
});

describe("normalizeAutomationSchedulePreview", () => {
  it("accepts a zero-mutation upcoming-run projection", () => {
    const model = normalizeAutomationSchedulePreview({
      scheduleType: "cron",
      timezone: "UTC",
      intervalSeconds: null,
      cron: "0 8 * * *",
      upcoming: [
        { at: "2026-01-01T08:00:00+00:00" },
        { at: "2026-01-02T08:00:00+00:00" },
      ],
      notes: ["note"],
      enabled: false,
      zeroMutation: true,
      sideEffects: "none",
    });
    expect(model.upcoming).toHaveLength(2);
    expect(model.zeroMutation).toBe(true);
  });

  it("refuses a preview that claims a side effect", () => {
    expect(() =>
      normalizeAutomationSchedulePreview({
        scheduleType: "interval",
        intervalSeconds: 60,
        upcoming: [],
        notes: [],
        zeroMutation: false,
      }),
    ).toThrow(AutomationLifecycleNormalizationError);
    expect(() =>
      normalizeAutomationSchedulePreview({
        scheduleType: "hourly",
        upcoming: [],
        notes: [],
        zeroMutation: true,
      }),
    ).toThrow(AutomationLifecycleNormalizationError);
  });
});

describe("normalizeAutomationPublication", () => {
  it("accepts a definition publication and a removal publication", () => {
    const active = {
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "e".repeat(64),
    };
    const definition = {
      id: "nightly",
      name: "Nightly",
      enabled: false,
      resourceLibraryId: "source",
      mode: "automatic-organization",
      itemLimit: 10,
      sourceScope: null,
      intervalSeconds: 3600,
      cron: null,
      timezone: null,
    };
    const created = normalizeAutomationPublication({
      action: "create",
      definition,
      removed: null,
      active,
    });
    expect(created.definition?.id).toBe("nightly");
    expect(created.removedId).toBeNull();
    const removed = normalizeAutomationPublication({
      action: "remove",
      definition: null,
      removed: { id: "nightly" },
      active,
    });
    expect(removed.definition).toBeNull();
    expect(removed.removedId).toBe("nightly");
  });

  it("fails closed on contradictory publication evidence", () => {
    const active = {
      revisionId: "rev-2",
      version: 4,
      revisionSequence: 3,
      status: "active",
      digest: "f".repeat(64),
    };
    expect(() =>
      normalizeAutomationPublication({
        action: "remove",
        definition: null,
        removed: null,
        active,
      }),
    ).toThrow(AutomationLifecycleNormalizationError);
    expect(() =>
      normalizeAutomationPublication({
        action: "create",
        definition: null,
        removed: null,
        active,
      }),
    ).toThrow(AutomationLifecycleNormalizationError);
    expect(() =>
      normalizeAutomationPublication({
        action: "remove",
        definition: {
          id: "nightly",
          name: "N",
          enabled: false,
          resourceLibraryId: "s",
          mode: "automatic-organization",
          itemLimit: 1,
          sourceScope: null,
          intervalSeconds: 60,
          cron: null,
          timezone: null,
        },
        removed: { id: "nightly" },
        active,
      }),
    ).toThrow(AutomationLifecycleNormalizationError);
  });
});

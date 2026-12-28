import { describe, expect, it } from "vitest";
import {
  ruleRelationshipLabel,
  normalizeRulesWorkspace,
} from "./rules-workspace";

const ACTION = {
  create: true,
  edit: true,
  copy: true,
  toggle: true,
  remove: true,
  blocker: null,
};
const TOGGLELESS = { ...ACTION, toggle: false };

export const rulesPayload = {
  available: true,
  reason: null,
  canManage: true,
  actions: {
    recognitionConfigurations: ACTION,
    metadataPolicies: ACTION,
    namingPolicies: ACTION,
    classificationPolicies: ACTION,
    organizePolicies: TOGGLELESS,
  },
  // Keep the workspace observation on the same Active identity as the paired
  // form-authority fixture used by complete-flow tests.
  active: { status: "ACTIVE", version: 1, sequence: 1 },
  readiness: { state: "READY", gaps: [] },
  overview: {
    relationship: ["RecognitionConfiguration"],
    counts: {
      recognitionConfigurations: 1,
      metadataPolicies: 1,
      namingPolicies: 1,
      classificationPolicies: 1,
      organizePolicies: 1,
    },
    enabledCounts: {
      recognitionConfigurations: 1,
      metadataPolicies: 1,
      namingPolicies: 1,
      classificationPolicies: 1,
      organizePolicies: 1,
    },
  },
  sections: {
    recognitionConfigurations: [
      {
        id: "C",
        name: "Special",
        description: "Special type",
        enabled: true,
        summary: "Special type",
        references: { incoming: 2, impact: "referenced" },
      },
    ],
    metadataPolicies: [
      {
        id: "C",
        name: "C",
        description: "",
        enabled: true,
        summary: "tmdb · movie",
        references: { incoming: 1, impact: "referenced" },
      },
    ],
    namingPolicies: [
      {
        id: "A",
        name: "Movie naming",
        description: "",
        enabled: true,
        summary: "movie templates",
        references: { incoming: 1, impact: "referenced" },
      },
    ],
    classificationPolicies: [
      {
        id: "A",
        name: "Movie classification",
        description: "",
        enabled: true,
        summary: "5 classification rules",
        references: { incoming: 1, impact: "referenced" },
      },
    ],
    organizePolicies: [
      {
        id: "A",
        name: "A",
        description: "",
        enabled: true,
        summary: "MOVE · conflict manual",
        references: { incoming: 1, impact: "referenced" },
      },
    ],
  },
  filters: { family: null, query: "", enabled: null },
};

describe("normalizeRulesWorkspace", () => {
  it("uses code points for published object IDs and their inventory cursors", () => {
    const id = "🎬".repeat(64);
    const payload = {
      ...rulesPayload,
      hasMore: true,
      nextAfter: id,
      sections: {
        ...rulesPayload.sections,
        namingPolicies: [{ ...rulesPayload.sections.namingPolicies[0], id }],
      },
    };
    const received = normalizeRulesWorkspace(payload);
    expect(received.sections.namingPolicies[0]?.id).toBe(id);
    expect(received.nextAfter).toBe(id);
    expect(() =>
      normalizeRulesWorkspace({ ...payload, nextAfter: id + "🎬" }),
    ).toThrow("invalid field: rules.nextAfter");
  });

  it("accepts the bounded exact-Active graph and preserves type identity", () => {
    const model = normalizeRulesWorkspace(rulesPayload);
    expect(model.sections.recognitionConfigurations[0]?.id).toBe("C");
  });

  it("rejects unknown states and incomplete sections", () => {
    expect(() =>
      normalizeRulesWorkspace({
        ...rulesPayload,
        readiness: { state: "MAGIC", gaps: [] },
      }),
    ).toThrow();
    const sections = { ...rulesPayload.sections } as Record<string, unknown>;
    delete sections.organizePolicies;
    expect(() =>
      normalizeRulesWorkspace({ ...rulesPayload, sections }),
    ).toThrow();
  });

  it("accepts legal configurations with up to the per-family limit items", () => {
    const extraTypes = Array.from({ length: 513 }, (_, i) => ({
      id: `type-${i}`,
      name: `Type ${i}`,
      description: null,
      enabled: true,
      summary: `Type ${i}`,
      references: { incoming: 0, impact: "unreferenced" as const },
    }));
    const model = normalizeRulesWorkspace({
      ...rulesPayload,
      sections: {
        ...rulesPayload.sections,
        recognitionConfigurations: extraTypes,
      },
    });
    expect(model.sections.recognitionConfigurations.length).toBe(513);
  });

  it("accepts a bounded PARTIAL readiness gap for disabled downstream references", () => {
    const model = normalizeRulesWorkspace({
      ...rulesPayload,
      readiness: {
        state: "PARTIAL",
        gaps: [
          {
            family: "recognitionConfigurations",
            message: "Recognition configuration C has no enabled matches",
            nextAction:
              "Enable or create the referenced Metadata, Naming, Classification and Organize policies.",
          },
        ],
      },
    });
    expect(model.readiness.state).toBe("PARTIAL");
    expect(model.readiness.gaps[0]?.family).toBe("recognitionConfigurations");
    expect(model.readiness.gaps[0]?.message).toContain("no enabled matches");
  });

  it("rejects more readiness gaps than there are rule families", () => {
    const gap = {
      family: "recognitionConfigurations" as const,
      message: "gap",
      nextAction: "fix it",
    };
    expect(() =>
      normalizeRulesWorkspace({
        ...rulesPayload,
        readiness: { state: "PARTIAL", gaps: Array(8).fill(gap) },
      }),
    ).toThrow();
  });
});

describe("relationship presentation", () => {
  it("translates known nodes without reordering or interpreting unknown server nodes", () => {
    expect(
      [
        "RecognitionConfiguration",
        "MetadataPolicy",
        "NamingPolicy",
        "ClassificationPolicy",
        "OrganizePolicy",
        "FutureNode",
        "constructor",
      ].map(ruleRelationshipLabel),
    ).toEqual([
      "识别配置",
      "元数据策略",
      "命名规则",
      "分类规则",
      "整理策略",
      "FutureNode",
      "constructor",
    ]);
  });
});

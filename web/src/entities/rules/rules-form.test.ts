import { describe, expect, it } from "vitest";

import {
  normalizeRuleFormAuthority,
  ruleCandidateFields,
  validateRuleCandidate,
} from "./rules-form";
import { formAuthorityPayload } from "../../features/rules/rules-form-fixtures";

const authority = normalizeRuleFormAuthority(formAuthorityPayload);

describe("RecognitionRule initial condition", () => {
  const candidate = {
    id: "rule",
    name: "Rule",
    outputRecognitionType: "C",
  };

  it("starts a create draft with an empty AND group", () => {
    expect(authority.families.recognitionRules.values.condition).toEqual({
      operator: "and",
      children: [],
    });
  });

  it("requires a child in AND/OR/NOT groups but keeps ALWAYS and atomic conditions", () => {
    for (const operator of ["and", "or", "not"]) {
      expect(
        validateRuleCandidate(
          "recognitionRules",
          { ...candidate, condition: { operator, children: [] } },
          authority,
        ),
      ).toEqual([
        {
          field: "condition",
          message: "请至少添加一个条件，或将组合方式改为「始终匹配」。",
        },
      ]);
    }
    for (const condition of [
      { operator: "always", children: [] },
      {
        operator: "and",
        children: [{ field: "filename", operator: "equals", value: "Movie" }],
      },
      { field: "filename", operator: "equals", value: "Movie" },
    ]) {
      expect(
        validateRuleCandidate(
          "recognitionRules",
          { ...candidate, condition },
          authority,
        ),
      ).toEqual([]);
    }
  });
});

describe("MetadataPolicy typed form fields", () => {
  it("never offers or submits the legacy media type control", () => {
    expect(authority.families.metadataPolicies.fields).not.toContain(
      "mediaType",
    );
    expect(
      ruleCandidateFields("metadataPolicies", {
        id: "metadata",
        name: "Metadata",
        providerId: "tmdb",
        mediaType: "movie",
        mediaQueryType: "movie",
        enabled: true,
      }),
    ).not.toHaveProperty("mediaType");
  });

  it("validates only mediaQueryType and leaves legacy mediaType values alone", () => {
    const issues = validateRuleCandidate(
      "metadataPolicies",
      {
        id: "metadata",
        name: "Metadata",
        providerId: "tmdb",
        mediaType: "album",
        mediaQueryType: "movie",
        enabled: true,
      },
      authority,
    );
    expect(issues).toEqual([]);

    const invalid = validateRuleCandidate(
      "metadataPolicies",
      {
        id: "metadata",
        name: "Metadata",
        providerId: "tmdb",
        mediaQueryType: "film",
        enabled: true,
      },
      authority,
    );
    expect(invalid).toEqual([
      {
        field: "mediaQueryType",
        message: "mediaQueryType 不是受支持的取值。",
      },
    ]);
  });
});

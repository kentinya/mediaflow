import { describe, expect, it } from "vitest";

import {
  normalizeRuleFormAuthority,
  ruleCandidateFields,
  validateRuleCandidate,
} from "./rules-form";
import { formAuthorityPayload } from "../../features/rules/rules-form-fixtures";

const authority = normalizeRuleFormAuthority(formAuthorityPayload);

it("keeps the exact published ID in the form authority catalog", () => {
  const id = `${"🎬".repeat(63)} `;
  const result = normalizeRuleFormAuthority({
    ...formAuthorityPayload,
    catalogs: {
      ...formAuthorityPayload.catalogs,
      namingPolicies: [{ id, name: "Naming", enabled: true }],
    },
  });
  expect(result.catalogs.namingPolicies[0]?.id).toBe(id);
});

describe("classification relative paths", () => {
  it("requires a safe path and accepts it without any MediaLibrary selection", () => {
    const candidate = {
      id: "classification",
      name: "Classification",
      rules: [
        { id: "movie", conditions: {}, result: { path: "Movies/Chinese" } },
      ],
    };
    expect(
      validateRuleCandidate("classificationPolicies", candidate, authority),
    ).toEqual([]);
    for (const path of [
      "/Movies",
      "../Movies",
      ["Movies/Chinese"],
      ["Movies", ".."],
    ]) {
      expect(
        validateRuleCandidate(
          "classificationPolicies",
          {
            ...candidate,
            rules: [{ id: "movie", conditions: {}, result: { path } }],
          },
          authority,
        ),
      ).toEqual([expect.objectContaining({ field: "rules[0].path" })]);
    }
  });
});

describe("naming templates with loader defaults", () => {
  it("allows unconfigured templates but reports invalid configured ones", () => {
    const movie = {
      id: "movie",
      name: "Movie",
      mediaTypeMode: "movie",
      directoryTemplate: "{{Movies}} {title}",
    };
    expect(validateRuleCandidate("namingPolicies", movie, authority)).toEqual(
      [],
    );
    for (const template of [
      "",
      "{title",
      "{title}}",
      "{title:02}",
      "{unknown}",
      "Movies/{title}",
    ])
      expect(
        validateRuleCandidate(
          "namingPolicies",
          { ...movie, episodeFilenameTemplate: template },
          authority,
        ),
      ).toEqual([
        expect.objectContaining({ field: "episodeFilenameTemplate" }),
      ]);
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

describe("published rules object identity", () => {
  it("keeps canonical unicode and boundary-space IDs and rejects unsafe shapes", () => {
    const base = {
      id: "queue-096 +.中文 ",
      name: "Queue",
      mediaTypeMode: "movie",
      directoryTemplate: "{title}",
    };
    expect(validateRuleCandidate("namingPolicies", base, authority)).toEqual(
      [],
    );
    expect(
      validateRuleCandidate(
        "namingPolicies",
        { ...base, id: "reader-id " },
        authority,
      ),
    ).toEqual([]);
    for (const id of [
      "",
      "   ",
      "proof/type",
      "proof\\type",
      "中".repeat(65),
    ]) {
      expect(
        validateRuleCandidate("namingPolicies", { ...base, id }, authority),
      ).toEqual([expect.objectContaining({ field: "id" })]);
    }
  });
});

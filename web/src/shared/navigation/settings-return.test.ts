import { describe, expect, it } from "vitest";
import {
  isSettingsReturnTarget,
  readSettingsReturnContext,
  settingsReturnDestination,
  settingsReturnSearch,
} from "./settings-return";

describe("Settings return context", () => {
  it("round-trips one allowlisted business destination", () => {
    const search = settingsReturnSearch({
      target: "resource-files",
      libraryId: "source-1",
      path: "Season 01",
    });
    const context = readSettingsReturnContext(search);
    expect(context).toEqual({
      target: "resource-files",
      libraryId: "source-1",
      path: "Season 01",
    });
    expect(settingsReturnDestination(context!)).toEqual({
      to: "/resourcelib/files",
      search: { resourceLibraryId: "source-1", path: "Season 01" },
    });
  });

  it("keeps Storage and both Files destinations as the only origins", () => {
    expect(isSettingsReturnTarget("storage")).toBe(true);
    expect(isSettingsReturnTarget("resource-files")).toBe(true);
    expect(isSettingsReturnTarget("media-files")).toBe(true);
    // Rules manages its own navigation, so it is not a Settings origin.
    expect(isSettingsReturnTarget("rules")).toBe(false);
    expect(settingsReturnDestination({ target: "media-files" })).toEqual({
      to: "/medialib/files",
      search: {},
    });
    expect(settingsReturnDestination({ target: "storage" })).toEqual({
      to: "/storage",
      search: {},
    });
  });

  it.each([
    { returnTo: "https://evil.example" },
    { returnTo: "storage", returnPath: "secret" },
    { returnTo: "resource-files", returnPath: "../escape" },
    { returnTo: "media-files", returnLibraryId: "bad/id" },
  ])("rejects unsafe or unsupported return state", (search) => {
    expect(readSettingsReturnContext(search)).toBeNull();
  });

  it("refuses the retired Rules handoff and its family parameter", () => {
    for (const search of [
      { returnTo: "rules" },
      { returnTo: "rules", returnSection: "metadataPolicies" },
      { returnTo: "rules", returnLibraryId: "source-1" },
      { returnTo: "rules", returnPath: "Season 01" },
      { returnTo: "storage", returnSection: "recognitionTypes" },
      { returnTo: "not-a-family", returnSection: "recognitionTypes" },
    ]) {
      expect(readSettingsReturnContext(search)).toBeNull();
    }
  });

  it("does not carry authority or tokens", () => {
    const encoded = JSON.stringify(settingsReturnSearch({ target: "storage" }));
    expect(encoded).toBe('{"returnTo":"storage"}');
    expect(
      JSON.stringify(
        settingsReturnSearch({
          target: "media-files",
          libraryId: "movies",
          path: "Shows",
        }),
      ),
    ).toBe(
      '{"returnTo":"media-files","returnLibraryId":"movies","returnPath":"Shows"}',
    );
  });
});

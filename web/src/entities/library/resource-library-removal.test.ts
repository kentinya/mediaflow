import { describe, expect, it } from "vitest";
import {
  normalizeRemovalPreview,
  ResourceLibraryRemovalNormalizationError,
} from "./resource-library-removal";

describe("real removal preview contract", () => {
  const REAL_REMOVAL_PREVIEW = {
    resourceLibrary: {
      id: "second",
      name: "Library second",
      storageId: "source-storage",
      storagePath: "incoming/second",
      enabled: true,
    },
    storage: {
      id: "source-storage",
      name: "Source",
      type: "local",
      enabled: true,
    },
    references: {
      total: 0,
      items: [],
      truncated: false,
    },
    active: {
      revisionId: "1a5e43de-4653-4854-9741-6b0fd6a59abe",
      version: 2,
      revisionSequence: 2,
      status: "active",
      schemaVersion: 1,
      digest:
        "39f518010a878d11e7c351c9856783f8f3b0b0b7b131eb113ff6de6ebbb059f7",
      createdAt: "2026-09-16T01:25:55.037644+00:00",
      updatedAt: "2026-09-16T01:25:55.037644+00:00",
      validatedAt: "2026-09-16T01:25:55.004403+00:00",
      activatedAt: "2026-09-16T01:25:55.037644+00:00",
      validationErrors: [],
    },
    sideEffects: "none",
  };

  it("binds the confirmation to the exact previewed Active revision", () => {
    const model = normalizeRemovalPreview(REAL_REMOVAL_PREVIEW);
    expect(model.active).toEqual({
      revisionId: "1a5e43de-4653-4854-9741-6b0fd6a59abe",
      version: 2,
      digest:
        "39f518010a878d11e7c351c9856783f8f3b0b0b7b131eb113ff6de6ebbb059f7",
    });
    expect(model.resourceLibrary.enabled).toBe(true);
    expect(model.references.total).toBe(0);
  });

  it("fails closed when the preview omits the Active identity", () => {
    const legacy: Record<string, unknown> = { ...REAL_REMOVAL_PREVIEW };
    delete legacy.active;
    expect(() => normalizeRemovalPreview(legacy)).toThrow(
      ResourceLibraryRemovalNormalizationError,
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  APPEARANCE_RECORD_VERSION,
  DEFAULT_APPEARANCE_SCENE,
  DEFAULT_APPEARANCE_SCHEME,
  MAX_LOCAL_IMAGE_DATA_LENGTH,
  parseStoredAppearance,
  serializeStoredAppearance,
} from "./appearance-model";

const image = {
  data: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
  name: "wall.jpg",
};

describe("appearance model", () => {
  it("keeps the documented defaults", () => {
    expect(DEFAULT_APPEARANCE_SCHEME).toBe("dark");
    expect(DEFAULT_APPEARANCE_SCENE).toBe("snow");
  });

  it("round-trips one valid stored record", () => {
    for (const record of [
      { scheme: "dark", scene: "snow", image: null },
      { scheme: "light", scene: "aurora", image: null },
      { scheme: "dark", scene: "local", image },
    ] as const) {
      expect(parseStoredAppearance(serializeStoredAppearance(record))).toEqual(
        record,
      );
    }
  });

  it("rejects a missing, foreign or tampered record as a whole", () => {
    expect(parseStoredAppearance(null)).toBeNull();
    expect(parseStoredAppearance("not json")).toBeNull();
    expect(parseStoredAppearance("[]")).toBeNull();
    for (const value of [
      { v: APPEARANCE_RECORD_VERSION + 1, scheme: "dark", scene: "snow" },
      { v: APPEARANCE_RECORD_VERSION, scheme: "sepia", scene: "snow" },
      { v: APPEARANCE_RECORD_VERSION, scheme: "dark", scene: "forest" },
      { v: APPEARANCE_RECORD_VERSION, scheme: "dark", scene: "local" },
      {
        v: APPEARANCE_RECORD_VERSION,
        scheme: "dark",
        scene: "snow",
        image,
      },
      {
        v: APPEARANCE_RECORD_VERSION,
        scheme: "dark",
        scene: "local",
        image: { data: "data:image/svg+xml;base64,PHN2Zz4=", name: "x" },
      },
      {
        v: APPEARANCE_RECORD_VERSION,
        scheme: "dark",
        scene: "local",
        image: { data: image.data, name: "x".repeat(101) },
      },
      {
        v: APPEARANCE_RECORD_VERSION,
        scheme: "dark",
        scene: "local",
        image: {
          data: `data:image/jpeg;base64,${"A".repeat(
            MAX_LOCAL_IMAGE_DATA_LENGTH,
          )}`,
          name: "big.jpg",
        },
      },
    ]) {
      expect(parseStoredAppearance(JSON.stringify(value))).toBeNull();
    }
  });
});

import { describe, expect, it } from "vitest";
import { readPreparedEntry } from "./prepared-entry";

describe("prepared navigation reads", () => {
  const read = { path: "/rules", generation: 4, id: "sidebar:1" };
  const state = { sidebarRead: read };

  it("accepts the matching destination and authority", () => {
    expect(readPreparedEntry(state, "sidebarRead", "/rules", 4)).toEqual(read);
  });

  it("rejects another destination, generation, marker or malformed state", () => {
    expect(readPreparedEntry(state, "sidebarRead", "/storage", 4)).toBeNull();
    expect(readPreparedEntry(state, "sidebarRead", "/rules", 5)).toBeNull();
    expect(
      readPreparedEntry(state, "notificationTabRead", "/rules", 4),
    ).toBeNull();
    expect(
      readPreparedEntry(
        { sidebarRead: "sidebar:1" },
        "sidebarRead",
        "/rules",
        4,
      ),
    ).toBeNull();
    expect(readPreparedEntry(null, "sidebarRead", "/rules", 4)).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  OPERATIONS_RETURN_KEY,
  operationsLandingSearch,
  operationsReturnContextFromSearch,
  operationsReturnSearch,
  parseOperationsReturnContext,
  readOperationsReturnContext,
} from "./operations-return";

describe("operations return context", () => {
  it("recognizes the default journey origin without accepting malformed markers", () => {
    expect(readOperationsReturnContext(null)).toBeNull();
    expect(readOperationsReturnContext({ returnOps: 7 })).toBeNull();
    expect(
      readOperationsReturnContext({ returnOps: "token=foo/bar" }),
    ).toBeNull();
    expect(readOperationsReturnContext({ returnOps: "" })).toBe("");
    expect(operationsReturnSearch("")).toEqual({ returnOps: "" });
    expect(operationsReturnSearch(null)).toEqual({});
  });

  it("round trips the four-view list, cursor and exact selection without nesting", () => {
    const state = {
      view: "attention",
      problemCursor: "page-2",
      problemDir: "backward",
      run: "selected-1",
      item: "file-1",
      istat: "waiting",
      tab: "records",
      rkind: "log",
      rcur: "records-2",
    };
    const serialized = operationsReturnContextFromSearch({
      ...state,
      [OPERATIONS_RETURN_KEY]: "q=never-nested",
    });
    expect(readOperationsReturnContext({ returnOps: serialized })).toBe(
      serialized,
    );
    expect(operationsLandingSearch(serialized, null)).toEqual(state);
    expect(operationsLandingSearch(serialized, "admitted-1")).toEqual({
      view: "attention",
      problemCursor: "page-2",
      problemDir: "backward",
      run: "admitted-1",
    });
  });

  it.each(["recognition", "metadata", "classification", "conflict", "failure"])(
    "retires the %s list and its scoped cursors",
    (view) => {
      expect(
        operationsLandingSearch(
          `view=${view}&cursor=run-2&dir=forward&problemCursor=file-2&problemDir=backward`,
          null,
        ),
      ).toEqual({});
    },
  );

  it("drops retired dates, preserves the aggregate Attention view without old type filtering", () => {
    expect(
      operationsLandingSearch(
        "view=ended&from=2026-08-01&to=2026-08-02&cursor=abc&dir=backward&run=original",
        null,
      ),
    ).toEqual({ run: "original" });
    expect(
      operationsLandingSearch(
        "view=attention&problemType=metadata&problemCursor=old&problemDir=forward",
        null,
      ),
    ).toEqual({ view: "attention" });
    expect(
      operationsLandingSearch("view=ended&status=failed&cursor=old", null),
    ).toEqual({ view: "ended" });
  });

  it("preserves exact legacy file evidence but not the type-scoped collection", () => {
    const legacy =
      "view=metadata&problemRun=task-9&problemCursor=old&run=task-9&item=item-1&icur=item-page&idir=backward";
    expect(operationsLandingSearch(legacy, null)).toEqual({
      problemType: "metadata",
      run: "task-9",
      item: "item-1",
      icur: "item-page",
      idir: "backward",
    });
    expect(operationsLandingSearch(legacy, "admitted-1")).toEqual({
      run: "admitted-1",
    });
    expect(
      operationsLandingSearch(legacy.replace("run=task-9", "run=task-8"), null),
    ).not.toHaveProperty("problemType");
  });

  it("discards unrecognized, tampered or oversized values", () => {
    expect(
      parseOperationsReturnContext(
        "token=secret&run=..%2Fother&cursor=" +
          "A".repeat(513) +
          "&dir=aside&tab=admin&istat=bogus&rkind=bogus&item=..%2Fother&returnOps=q%3Dx",
      ),
    ).toEqual({});
    expect(operationsLandingSearch(null, "../tasks/other")).toEqual({});
  });
});

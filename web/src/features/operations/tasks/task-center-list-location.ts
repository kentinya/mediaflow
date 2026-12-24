import {
  PRIMARY_RUN_VIEWS,
  type PrimaryRunView,
} from "../../../entities/operations/run";

/** The server cursor page, reflected in the URL so paging survives reload. */
interface RunPageState {
  readonly cursor: string | null;
  readonly direction: "forward" | "backward";
}

interface TaskCenterListLocation {
  readonly view: PrimaryRunView;
  readonly runPage: RunPageState;
  readonly problemPage: RunPageState;
  readonly selectedId: string;
}

const CURSOR_TOKEN = /^[A-Za-z0-9._=-]{1,512}$/;

function readSearchString(
  search: Record<string, unknown>,
  key: string,
): string {
  const value = search[key];
  return typeof value === "string" ? value : "";
}

/** An invalid cursor or direction falls back to the first page. */
function readPageState(
  search: Record<string, unknown>,
  cursorKey: "cursor" | "problemCursor",
  directionKey: "dir" | "problemDir",
): RunPageState {
  const cursor = readSearchString(search, cursorKey);
  const direction = readSearchString(search, directionKey);
  if (direction !== "" && direction !== "forward" && direction !== "backward") {
    return { cursor: null, direction: "forward" };
  }
  if (cursor !== "" && !CURSOR_TOKEN.test(cursor)) {
    return { cursor: null, direction: "forward" };
  }
  return {
    cursor: cursor === "" ? null : cursor,
    direction: direction === "backward" ? "backward" : "forward",
  };
}

export function readTaskCenterListLocation(
  search: Record<string, unknown>,
): TaskCenterListLocation {
  return {
    view: PRIMARY_RUN_VIEWS.find((view) => view === search["view"]) ?? "all",
    runPage: readPageState(search, "cursor", "dir"),
    problemPage: readPageState(search, "problemCursor", "problemDir"),
    selectedId: readSearchString(search, "run"),
  };
}

export function taskCenterViewSearch(
  view: PrimaryRunView,
): Record<string, string | boolean> {
  return view === "all" ? {} : { view };
}

/** Keep the active list's view and cursor when opening or closing a run. */
export function taskCenterListSearch(
  { view, runPage, problemPage }: TaskCenterListLocation,
  runId?: string,
): Record<string, string | boolean> {
  const search = taskCenterViewSearch(view);
  if (view === "attention") {
    if (problemPage.cursor !== null) {
      search["problemCursor"] = problemPage.cursor;
      search["problemDir"] = problemPage.direction;
    }
  } else if (runPage.cursor !== null) {
    search["cursor"] = runPage.cursor;
    search["dir"] = runPage.direction;
  }
  if (runId !== undefined && runId !== "") {
    search["run"] = runId;
  }
  return search;
}

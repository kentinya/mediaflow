import { createContext } from "react";

export type WorkspaceReloadPresentation = "page" | "tab";

/** Only the initial entry of a browser reload uses the reload presentation. */
export const WorkspaceReloadContext =
  createContext<WorkspaceReloadPresentation | null>(null);

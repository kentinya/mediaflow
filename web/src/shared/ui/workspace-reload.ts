import { createContext } from "react";

/** Only the initial entry of a browser reload uses the reload presentation. */
export const WorkspaceReloadContext = createContext(false);

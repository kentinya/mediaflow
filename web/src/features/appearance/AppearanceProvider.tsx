import { createContext, useContext, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { appearanceStore } from "./appearance-store";
import { SceneWall } from "./SceneWall";
import type { AppearanceState, AppearanceStore } from "./appearance-store";

const AppearanceContext = createContext<AppearanceStore | null>(null);

export interface AppearanceProviderProps {
  readonly children: ReactNode;
  /** Tests may supply an isolated store with injected browser dependencies. */
  readonly store?: AppearanceStore;
}

/**
 * The one stable appearance layer of the Web application.
 *
 * It sits above the router, so the root entry, every shared-shell page and the
 * System Settings appearance section read exactly the same scheme, scene and
 * retained local image. The stored preference is resolved on the first render
 * and applied to the document before paint; switching appearance only updates
 * this layer and never remounts a route, the AuthBoundary or the session scope.
 */
export function AppearanceProvider({
  children,
  store = appearanceStore,
}: AppearanceProviderProps) {
  // Resolve the stored record before the first committed frame so a refresh or
  // a sign-in continuation shows the same appearance instead of the default.
  store.ensureInitialized();
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  return (
    <AppearanceContext.Provider value={store}>
      {children}
      <SceneWall state={state} />
    </AppearanceContext.Provider>
  );
}

export interface AppearanceValue {
  readonly store: AppearanceStore;
  readonly state: AppearanceState;
}

/** Read the shared appearance store and its current visible state. */
export function useAppearance(): AppearanceValue {
  const store = useContext(AppearanceContext);
  if (store === null) {
    throw new Error("useAppearance must render inside AppearanceProvider");
  }
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  return { store, state };
}

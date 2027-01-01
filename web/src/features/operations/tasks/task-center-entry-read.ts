import { useEffect, useState } from "react";
import { useLocation } from "@tanstack/react-router";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAuthGeneration } from "../../../shared/api/auth-context";
import {
  nextSidebarReadId,
  sidebarReadId,
} from "../../../shared/navigation/sidebar-entry-read";
import { RUN_PAGE_LIMIT, runInventoryRangeOptions } from "./run-query";

const PATH = "/operations";
const preparedEntries = new WeakMap<QueryClient, string>();

export function prepareTaskCenterEntry(
  client: QueryClient,
  token: string,
  generation: number,
) {
  const options = runInventoryRangeOptions(token, {
    view: null,
    limit: RUN_PAGE_LIMIT,
    cursor: null,
  });
  if (client.getQueryData(options.queryKey) !== undefined) return undefined;
  const id = nextSidebarReadId();
  return {
    entryState: { sidebarRead: { path: PATH, generation, id } },
    read: () => {
      preparedEntries.set(client, id);
      return client.fetchInfiniteQuery(options);
    },
  };
}

/** Reuse the cold sidebar read once, not when history reopens that entry. */
export function usePreparedTaskCenterEntry(): boolean {
  const client = useQueryClient();
  const generation = useAuthGeneration();
  const id = useLocation({
    select: ({ state }) => sidebarReadId(state, PATH, generation),
  });
  const [prepared] = useState(
    () => id !== null && preparedEntries.get(client) === id,
  );
  useEffect(() => {
    if (prepared && preparedEntries.get(client) === id)
      preparedEntries.delete(client);
  }, [client, id, prepared]);
  return prepared;
}

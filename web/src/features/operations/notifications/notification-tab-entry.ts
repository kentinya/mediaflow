import { readPreparedEntry } from "../../../shared/navigation/prepared-entry";

/** Only query identity crosses the route boundary, not the delivered data. */
export interface NotificationTabRead {
  readonly path: string;
  readonly generation: number;
  /** null denotes Webhook; a delivery entry owns a fresh epoch. */
  readonly epoch: number | null;
}

let deliveryEpoch = 0;
export function nextDeliveryEpoch(): number {
  return ++deliveryEpoch;
}

export function notificationTabRead(
  state: unknown,
  path: string,
  generation: number,
): NotificationTabRead | null {
  const read = readPreparedEntry(
    state,
    "notificationTabRead",
    path,
    generation,
  );
  return read !== null &&
    (read.epoch === null ||
      (typeof read.epoch === "number" && Number.isSafeInteger(read.epoch)))
    ? { path, generation, epoch: read.epoch }
    : null;
}

export function notificationTabEntryState(
  path: string,
  generation: number,
  epoch: number | null,
) {
  const notificationTabRead: NotificationTabRead = { path, generation, epoch };
  return { notificationTabRead };
}

/**
 * One-time handoff for a direct card-entry URL whose retained address is
 * replaced with its list address. The handoff lives only in this runtime and
 * is consumed once, so a refresh always returns to the ordinary list.
 */

type Listener = (payload: unknown) => void;

const listeners = new Map<string, Set<Listener>>();
const pending = new Map<string, unknown>();

export function rememberDirectCard(feature: string, payload: unknown): void {
  pending.set(feature, payload);
}

export function takeDirectCard<T>(feature: string): T | null {
  if (!pending.has(feature)) return null;
  const payload = pending.get(feature) as T;
  pending.delete(feature);
  return payload;
}

export function subscribeDirectCard(
  feature: string,
  listener: Listener,
): () => void {
  let set = listeners.get(feature);
  if (set === undefined) {
    set = new Set();
    listeners.set(feature, set);
  }
  set.add(listener);
  const queued = takeDirectCard(feature);
  if (queued !== null) listener(queued);
  return () => {
    set?.delete(listener);
  };
}

export function clearDirectCard(feature: string): void {
  pending.delete(feature);
}

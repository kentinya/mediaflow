/**
 * The one search-value codec shared by the router's canonical links and the
 * bounded re-entry allowlists.
 *
 * TanStack serializes a string that looks like a JSON literal as JSON text, so
 * an identity such as `123`, `true` or `"2026"` travels quoted while `C`, `..`
 * or `特别篇` travel verbatim. Reading and writing through these two functions
 * keeps one exact string round-tripping: the token the app's own navigation
 * writes is the token the reader recovers, unchanged.
 */

const JSON_START = /^(?:\s|["[{\d-]|fa|nu|tr)/;

/**
 * The exact string one canonical search token carries, or `null` for a token
 * that names no identity at all.
 */
export function readExactSearchString(raw: string): string | null {
  if (raw === "") return null;
  if (!JSON_START.test(raw)) return raw;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "string") return value === "" ? null : value;
    // A numeric or boolean token is not a quoted string value; its literal
    // text stays the identity, exactly as the router's own parse keeps it.
    return raw;
  } catch {
    // A token the JSON parser rejects stays the literal text, such as an ID
    // starting with `-` or `[`.
    return raw;
  }
}

/** The canonical search token for one exact string value. */
export function exactSearchStringToken(value: string): string {
  if (!JSON_START.test(value)) return value;
  try {
    JSON.parse(value);
    return JSON.stringify(value);
  } catch {
    return value;
  }
}

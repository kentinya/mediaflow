const UNICODE_WHITESPACE = /\p{White_Space}/u;

export function isBlankRulesObjectId(value: string): boolean {
  // Match Python str.strip(): Unicode whitespace and the four C0 separators.
  return [...value].every(
    (char) =>
      UNICODE_WHITESPACE.test(char) || (char >= "\u001c" && char <= "\u001f"),
  );
}

/** Match is_canonical_object_id; never trim or rewrite the published value. */
export function isRulesObjectId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    [...value].length <= 64 &&
    !isBlankRulesObjectId(value) &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("\0")
  );
}

export function normalizeRulesObjectId(value: unknown, field: string): string {
  if (!isRulesObjectId(value)) throw new Error(`invalid field: ${field}`);
  return value;
}

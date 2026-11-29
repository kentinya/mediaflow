/**
 * Stable comparison for form-owned draft values.
 *
 * A dirty decision compares what the operator can edit against the exact
 * baseline that seeded the form. Key insertion order is never user input, so
 * plain objects compare by sorted keys; arrays remain ordered.
 */
export function sameFormValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false;
    if (left.length !== right.length) return false;
    return left.every((value, index) => sameFormValue(value, right[index]));
  }
  if (
    typeof left === "object" &&
    left !== null &&
    typeof right === "object" &&
    right !== null
  ) {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key, index) =>
        key === rightKeys[index] &&
        sameFormValue(leftRecord[key], rightRecord[key]),
    );
  }
  return false;
}

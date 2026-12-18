/**
 * Bounded return context for an Automation record → Task Center journey.
 *
 * The remaining list context is a serialized search string, re-validated key by key on the way
 * back: anything malformed, oversized, credential-like or path-shaped degrades
 * to the default `执行记录` tab rather than addressing another page.
 */

export const AUTOMATION_RETURN_KEY = "returnAutomation" as const;

const DEFINITION_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SERIALIZED_TOKEN = /^[A-Za-z0-9%&=._:+-]{1,4096}$/;

/**
 * Read the raw bounded return context from a route search projection.
 * An absent or out-of-contract value means "not Automation-originated".
 */
export function readAutomationReturnContext(
  search: Record<string, unknown> | null | undefined,
): string | null {
  if (!search) return null;
  const raw = search[AUTOMATION_RETURN_KEY];
  if (typeof raw !== "string") return null;
  if (raw === "") return "";
  if (!SERIALIZED_TOKEN.test(raw)) return null;
  return raw;
}

/**
 * Rebuild the Automation workspace search record from the preserved context.
 * Only keys the workspace itself publishes survive; everything else is dropped.
 */
export function automationReturnSearch(
  context: string | null,
): Record<string, string> {
  const fallback: Record<string, string> = { tab: "records" };
  if (context === null || context === "") {
    return fallback;
  }
  let parsed: URLSearchParams;
  try {
    parsed = new URLSearchParams(context);
  } catch {
    return fallback;
  }
  const search: Record<string, string> = { tab: "records" };
  const put = (key: string, value: string) => {
    if (value !== "") search[key] = value;
  };
  for (const [key, value] of parsed) {
    switch (key) {
      case "tab":
        if (value === "records" || value === "definitions") {
          search[key] = value;
        }
        break;
      case "q":
        if (value.length <= 128 && value === value.trim()) put(key, value);
        break;
      case "enabled":
      case "state":
        if (/^[a-z-]{0,32}$/.test(value)) put(key, value);
        break;
      case "sort":
        if (/^[a-z-]{0,32}$/.test(value)) put(key, value);
        break;
      case "library":
        if (DEFINITION_TOKEN.test(value)) put(key, value);
        break;
      default:
        break;
    }
  }
  return search;
}

import {
  normalizeRecognitionEditor,
  normalizeRecognitionReceipt,
  type RecognitionEditorModel,
  type RecognitionEntry,
  type RecognitionReceipt,
} from "../../entities/rules/recognition-editor";
import {
  isRecognitionObjectId,
  normalizeRecognitionConfigurationIndex,
  normalizeRecognitionConfigurationView,
  type RecognitionConfigurationIndex,
  type RecognitionConfigurationView,
} from "../../entities/rules/recognition-configuration";
import {
  operationsHeaders,
  operationsMutationHeaders,
  type FetchLike,
} from "./api-request";
import {
  readRulesDocument,
  RULES_BASE,
  type RulesRead,
} from "./rules-api-request";

export interface RecognitionConfigurationsQuery {
  readonly limit?: number;
  readonly after?: string | null;
}

export function fetchRecognitionConfigurations(
  token: string | null,
  optionsOrFetch: RecognitionConfigurationsQuery | FetchLike = {},
  maybeFetch: FetchLike = fetch,
): Promise<RulesRead<RecognitionConfigurationIndex>> {
  const options = typeof optionsOrFetch === "function" ? {} : optionsOrFetch;
  const fetchImpl =
    typeof optionsOrFetch === "function" ? optionsOrFetch : maybeFetch;
  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.after !== undefined && options.after !== null)
    params.set("after", options.after);
  const query = params.toString();
  return readRulesDocument(
    `${RULES_BASE}/recognition-configurations${query ? `?${query}` : ""}`,
    token,
    normalizeRecognitionConfigurationIndex,
    fetchImpl,
  );
}

/**
 * One exact published recognition configuration.
 *
 * The identity travels as a query value rather than a path segment: a browser
 * normalizes `..` in a path before the request leaves the page, so the exact
 * published ID would address its parent directory instead of its own object.
 * The query carries the same identity the list row and `view` address use,
 * percent-encoded once.
 */
export async function fetchRecognitionConfiguration(
  token: string | null,
  id: string,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<RecognitionConfigurationView>> {
  if (!isRecognitionObjectId(id))
    return { ok: false, status: 400, code: "invalid_request" };
  return readRulesDocument(
    `${RULES_BASE}/recognition-configurations?id=${encodeURIComponent(id)}`,
    token,
    (payload) => normalizeRecognitionConfigurationView(payload, id),
    fetchImpl,
  );
}

export function fetchRecognitionEditor(
  token: string | null,
  entry: RecognitionEntry,
  fetchImpl: FetchLike = fetch,
): Promise<RulesRead<RecognitionEditorModel>> {
  const query = new URLSearchParams({ action: entry.action });
  if (entry.id !== undefined) query.set("id", entry.id);
  return readRulesDocument(
    `${RULES_BASE}/recognition-configurations/editor?${query}`,
    token,
    (payload) => normalizeRecognitionEditor(payload, entry),
    fetchImpl,
  );
}

export async function submitRecognitionCommand(
  _sessionIdentity: string | null,
  submissionId: string,
  command: Readonly<Record<string, unknown>>,
  fetchImpl: FetchLike = fetch,
): Promise<RecognitionReceipt> {
  try {
    const response = await fetchImpl(
      `${RULES_BASE}/recognition-configurations`,
      {
        method: "POST",
        headers: operationsMutationHeaders(),
        body: JSON.stringify({ ...command, submissionId }),
      },
    );
    if (response.status === 401 || response.status === 403) {
      return {
        state: "NOT_COMMITTED",
        code: response.status === 401 ? "unauthorized" : "forbidden",
      };
    }
    return normalizeRecognitionReceipt(await response.json(), submissionId);
  } catch {
    return { state: "UNRESOLVED" };
  }
}

export async function reconcileRecognitionCommand(
  _sessionIdentity: string | null,
  submissionId: string,
  signal?: AbortSignal,
  fetchImpl: FetchLike = fetch,
): Promise<RecognitionReceipt> {
  try {
    const response = await fetchImpl(
      `${RULES_BASE}/recognition-configurations/submission?submissionId=${encodeURIComponent(submissionId)}`,
      {
        method: "GET",
        headers: operationsHeaders(),
        cache: "no-store",
        signal,
      },
    );
    if (response.ok)
      return normalizeRecognitionReceipt(await response.json(), submissionId);
  } catch {
    // This read has not established the command's outcome.
  }
  return { state: "UNRESOLVED" };
}

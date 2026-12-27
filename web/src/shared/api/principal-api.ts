import { normalizePrincipalId } from "../auth/principal-identity";
import { OperationsApiError } from "./api-errors";
import { operationsHeaders, type FetchLike } from "./api-request";
import { parseOperationsReadResponse } from "./operations-read";

export interface AuthenticatedPrincipalModel {
  readonly principalId: string;
}

/** Read the principal identity confirmed by the current browser session. */
export async function fetchAuthenticatedPrincipal(
  fetchImpl: FetchLike = fetch,
): Promise<AuthenticatedPrincipalModel> {
  let response: Response;
  try {
    response = await fetchImpl("/api/auth/principal", {
      method: "GET",
      headers: operationsHeaders(),
    });
  } catch {
    throw new OperationsApiError("unavailable");
  }
  const result = await parseOperationsReadResponse(response, (payload) => {
    if (
      typeof payload !== "object" ||
      payload === null ||
      Array.isArray(payload)
    ) {
      throw new Error("authenticated principal response is malformed");
    }
    const principalId = (payload as Record<string, unknown>)["principal_id"];
    const validatedPrincipalId = normalizePrincipalId(principalId);
    return { principalId: validatedPrincipalId };
  });
  if (!result.ok) {
    throw new OperationsApiError(
      result.failure.kind === "unavailable" ? "unavailable" : "rejected",
    );
  }
  return result.model;
}

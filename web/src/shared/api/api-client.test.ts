import recordFixture from "../../../tests/fixtures/automation-records-prestart.json";
import { afterEach, describe, expect, it, vi } from "vitest";
import { automationRecordsUrl, fetchAutomationRecords } from "./automation-api";
import {
  admitAutomationRunOnce,
  reconcileAutomationRunOnce,
} from "./automation-run-once-api";
import {
  deleteWebhookDefinition,
  setWebhookDefinitionEnabled,
} from "./notification-api";
import { searchTaskItemMetadata } from "./task-item-recovery-api";

const TOKEN = "memory-only-token-value";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubFetch(
  implementation: () => Promise<Response>,
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(implementation);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function runOnceDocument(overrides: Record<string, unknown> = {}) {
  return {
    journey: "automation-run-once",
    executionKind: "organizing",
    discoveryId: "task-1",
    taskId: "task-1",
    definitionId: "nightly",
    definitionName: "Nightly",
    resourceLibraryId: "library",
    sourceScope: null,
    runMode: "automatic-organization",
    definitionItemLimit: 10,
    effectivePrimaryLimit: 10,
    phase: "discovering",
    status: "queued",
    version: 1,
    primarySourceCount: 0,
    progress: {
      counters: {
        visitedEntries: 1,
        excludedEntries: 0,
        unstableEntries: 0,
        errorEntries: 0,
      },
      incompleteReason: "none",
      message: "queued",
    },
    refusalReason: null,
    frozen: false,
    frozenAt: null,
    intentId: null,
    previewId: null,
    nextAction: "inspect the linked Task Center run",
    error: null,
    actions: {},
    ...overrides,
  };
}

describe("definition Run once admission", () => {
  it("sends only the observed revision fields and omits an unobserved digest", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(runOnceDocument(), 202),
    );
    const result = await admitAutomationRunOnce(TOKEN, {
      definitionId: "nightly",
      admissionRequestId: "11111111-1111-4111-8111-111111111111",
      expectedRevisionId: "revision-1",
      expectedRevisionVersion: 4,
    });
    expect(result.ok).toBe(true);
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(input).toBe(
      "/api/operations/automation/definitions/nightly/run-once",
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      admissionRequestId: "11111111-1111-4111-8111-111111111111",
      expectedRevisionId: "revision-1",
      expectedRevisionVersion: 4,
    });
    expect(String(init.body)).not.toContain("expectedRevisionDigest");
    expect(String(init.body)).not.toContain("expectedDefinitionFingerprint");
  });

  it("keeps explicitly supplied fence evidence exact", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(runOnceDocument(), 202),
    );
    await admitAutomationRunOnce(TOKEN, {
      definitionId: "nightly",
      admissionRequestId: "request-1",
      expectedDefinitionFingerprint: "fingerprint-1",
      expectedRevisionId: "revision-1",
      expectedRevisionVersion: 4,
      expectedRevisionDigest: "a".repeat(64),
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      expectedDefinitionFingerprint: "fingerprint-1",
      expectedRevisionId: "revision-1",
      expectedRevisionVersion: 4,
      expectedRevisionDigest: "a".repeat(64),
    });
  });

  it("reconciles only by the caller's definition and request identity", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(runOnceDocument()));
    const result = await reconcileAutomationRunOnce(TOKEN, {
      definitionId: "nightly",
      admissionRequestId: "request-1",
    });
    expect(result.ok).toBe(true);
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(input).toBe(
      "/api/operations/automation/definitions/nightly/run-once" +
        "?admissionRequestId=request-1",
    );
    expect(init.method ?? "GET").toBe("GET");
  });
});

describe("records-only outcome API", () => {
  it("adds a scoped outcome without changing legacy status filters", async () => {
    const fetchMock = stubFetch(async () => jsonResponse(recordFixture));
    const read = await fetchAutomationRecords(TOKEN, {
      outcome: "failed",
      status: "partial_success",
      definition: "auto-task",
      trigger: "scheduled",
      direction: "previous",
      cursor: "bounded",
      limit: 7,
    });
    expect(read.ok).toBe(true);
    const [input, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const params = new URL(input, "http://test").searchParams;
    expect(params.get("outcome")).toBe("failed");
    expect(params.get("status")).toBe("partial_success");
    expect(params.get("direction")).toBe("previous");
    expect(init.method).toBe("GET");
    expect(automationRecordsUrl({ status: "failed" })).toBe(
      "/api/operations/automation/records?status=failed",
    );
  });
});

describe("task item Metadata search", () => {
  it("forwards the operator's exact year, including an explicit null", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse({
        task_id: "task-1",
        item_id: "item-1",
        checkpoint_version: "c".repeat(64),
        provider: "tmdb",
        media_type: "movie",
        query: "Probe",
        candidates: [],
        truncated: false,
        next_action: "correct the search text before saving",
      }),
    );
    const read = await searchTaskItemMetadata(TOKEN, "task-1", "item-1", {
      expectedCheckpointVersion: "c".repeat(64),
      query: "Probe",
      mediaType: "movie",
      year: 2024,
    });
    expect(read.ok).toBe(true);
    const [, first] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(first.body))).toMatchObject({ year: 2024 });

    await searchTaskItemMetadata(TOKEN, "task-1", "item-1", {
      expectedCheckpointVersion: "c".repeat(64),
      query: "Probe",
      mediaType: "movie",
      year: null,
    });
    const [, second] = fetchMock.mock.calls[1] as [string, RequestInit];
    // The cleared year stays an explicit null on the wire, never an omitted
    // field that would silently restore the original-year semantics.
    const secondBody = JSON.parse(String(second.body)) as Record<
      string,
      unknown
    >;
    expect(secondBody).toHaveProperty("year", null);
    expect(Object.hasOwn(secondBody, "year")).toBe(true);
  });
});

function mutationPayload(overrides: Record<string, unknown> = {}) {
  return {
    revisionId: "revision-next",
    version: 4,
    revisionSequence: 3,
    status: "active",
    publishedFromRevisionId: "revision-active",
    publishedFromVersion: 3,
    object: { id: "ops-webhook", enabled: false },
    ...overrides,
  };
}

describe("[Task65.3] in-list Webhook commands", () => {
  it("sends one bounded enable/disable request and binds the reply to it", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse(
        mutationPayload({ object: { id: "ops-webhook", enabled: false } }),
      ),
    );
    const result = await setWebhookDefinitionEnabled(TOKEN, {
      revisionId: "revision-active",
      webhookId: "ops-webhook",
      expectedVersion: 3,
      enabled: false,
      submissionId: "5a1d0e4c-5a44-4b6e-9c0f-2b2b5f6f7a01",
    });
    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "/api/configuration/revisions/revision-active/objects/webhooks/ops-webhook/disable",
    );
    expect(init.method).toBe("POST");
    // The historical body plus the one optional request identity.
    expect(JSON.parse(String(init.body))).toEqual({
      expectedVersion: 3,
      submissionId: "5a1d0e4c-5a44-4b6e-9c0f-2b2b5f6f7a01",
    });

    // A reply that names another revision is not this request's outcome.
    stubFetch(async () =>
      jsonResponse(mutationPayload({ publishedFromVersion: 2 })),
    );
    const mismatched = await setWebhookDefinitionEnabled(TOKEN, {
      revisionId: "revision-active",
      webhookId: "ops-webhook",
      expectedVersion: 3,
      enabled: false,
    });
    expect(mismatched).toEqual({
      ok: false,
      status: 200,
      code: "malformed_response",
    });
  });

  it("sends one DELETE without a published object and accepts only its absence", async () => {
    const fetchMock = stubFetch(async () =>
      jsonResponse({
        revisionId: "revision-next",
        version: 4,
        publishedFromRevisionId: "revision-active",
        publishedFromVersion: 3,
        submissionId: "5a1d0e4c-5a44-4b6e-9c0f-2b2b5f6f7a02",
      }),
    );
    const result = await deleteWebhookDefinition(TOKEN, {
      revisionId: "revision-active",
      webhookId: "ops-webhook",
      expectedVersion: 3,
      submissionId: "5a1d0e4c-5a44-4b6e-9c0f-2b2b5f6f7a02",
    });
    expect(result.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "/api/configuration/revisions/revision-active/objects/webhooks/ops-webhook",
    );
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(String(init.body))).toEqual({
      expectedVersion: 3,
      submissionId: "5a1d0e4c-5a44-4b6e-9c0f-2b2b5f6f7a02",
    });

    // A reply still carrying the definition is not this removal's outcome.
    stubFetch(async () =>
      jsonResponse({
        revisionId: "revision-next",
        version: 4,
        publishedFromRevisionId: "revision-active",
        publishedFromVersion: 3,
        object: { id: "ops-webhook", enabled: true },
      }),
    );
    const carried = await deleteWebhookDefinition(TOKEN, {
      revisionId: "revision-active",
      webhookId: "ops-webhook",
      expectedVersion: 3,
    });
    expect(carried).toEqual({
      ok: false,
      status: 200,
      code: "malformed_response",
    });
  });
});

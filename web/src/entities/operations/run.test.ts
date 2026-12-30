import { describe, expect, it } from "vitest";
import {
  RUN_STATUS_LABELS,
  normalizeRunInventoryPage,
  normalizeRunOverview,
  normalizeRunSummary,
  RunNormalizationError,
} from "./run";

function runDocument(overrides: Record<string, unknown> = {}) {
  return {
    run_kind: "task",
    run_id: "task-1",
    command: "preview",
    command_label: "扫描",
    recognized_command: true,
    status: "completed",
    trigger: "manual",
    created_at: "2026-08-22T12:00:00+00:00",
    updated_at: "2026-08-22T12:06:00+00:00",
    job_id: null,
    task_id: "task-1",
    schedule_id: null,
    definition_id: null,
    source_scope: "Movies",
    target_scope: null,
    library_kind: "resource",
    total_items: 2,
    completed_items: 2,
    failed_items: 0,
    attention: false,
    problem_types: [],
    attention_reason: null,
    configuration_snapshot_id: "snap-1",
    worker_id: null,
    sideEffects: "none",
    ...overrides,
  };
}

/** Derive the consistent reason a real attention row always carries. */
function attentionRun(overrides: Record<string, unknown> = {}) {
  return runDocument({
    attention: true,
    attention_reason: "task_problem",
    ...overrides,
  });
}

function pageDocument(overrides: Record<string, unknown> = {}) {
  return {
    items: [runDocument()],
    limit: 20,
    status: null,
    command: null,
    q: null,
    from: null,
    to: null,
    attention: false,
    total: 1,
    truncated: false,
    status_counts: { completed: 1 },
    attention_count: 0,
    view: null,
    problem: null,
    summary: {
      available: true,
      total: 1,
      running: 0,
      attention: 0,
      ended: 1,
      problem_tasks: {
        recognition: 0,
        metadata: 0,
        classification: 0,
        conflict: 0,
      },
      problem_files: {
        recognition: 0,
        metadata: 0,
        classification: 0,
        conflict: 0,
      },
      sources: [],
      sources_truncated: false,
    },
    population: "unified job/task run inventory",
    sideEffects: "none",
    previous_cursor: null,
    next_cursor: null,
    ...overrides,
  };
}

function lifecycleAction(
  name: string,
  available: boolean,
  unavailableReason: string | null,
) {
  return {
    action: name,
    label: `${name} label`,
    method: "POST",
    path: `/api/tasks/{id}/${name}`,
    available,
    unavailableReason,
    confirmationRequired: false,
    cooperative: true,
    durableOutcome: "a durable request is stored",
    sideEffects: "no Storage mutation",
    retrySafe: false,
    nextAction: "refresh the Task",
  };
}

function lifecycleProjection(overrides: Record<string, unknown> = {}) {
  return {
    objectType: "task",
    objectId: "task-1",
    state: "running",
    version: "2026-08-22T12:06:00+00:00",
    executionPath: "operator_workflow",
    terminal: false,
    permitted: true,
    permission: "cancel_job",
    pauseRequested: false,
    effectCertainty: "none",
    resultsObserved: 0,
    resultsComplete: true,
    uncertainResults: 0,
    knownEffects: "no Storage effect is recorded for this Task",
    nextAction: "refresh the Task to read the durable state",
    actions: [lifecycleAction("cancel", true, null)],
    ...overrides,
  };
}

describe("run summary normalization", () => {
  it("keeps settled file progress available without a denominator", () => {
    expect(
      normalizeRunSummary(
        runDocument({
          status: "running",
          total_items: 0,
          completed_items: 0,
          failed_items: 0,
          processed_items: null,
          file_progress: { settled: 7, total: null },
        }),
      ).fileProgress,
    ).toEqual({ settled: 7, total: null });
    for (const file_progress of [
      { settled: 7, total: 6 },
      { settled: -1, total: null },
      { settled: 7 },
    ]) {
      expect(() => normalizeRunSummary(runDocument({ file_progress }))).toThrow(
        RunNormalizationError,
      );
    }
  });

  it("decodes formal file outcomes separately from older status counters", () => {
    const counts = {
      success: 1,
      partial: 0,
      failed: 0,
      uncertain: 0,
      missing: 1,
    };
    expect(normalizeRunSummary(runDocument()).fileResultCounts).toBeNull();
    expect(
      normalizeRunSummary(runDocument({ file_result_counts: counts }))
        .fileResultCounts,
    ).toEqual(counts);
    for (const missing of [-1, 0.5, "1", undefined]) {
      expect(() =>
        normalizeRunSummary(
          runDocument({ file_result_counts: { ...counts, missing } }),
        ),
      ).toThrow(RunNormalizationError);
    }
  });

  it("normalizes a bounded run document", () => {
    const run = normalizeRunSummary(runDocument());
    expect(run.runId).toBe("task-1");
    expect(run.commandLabel).toBe("扫描");
    expect(run.status).toBe("completed");
    expect(run.libraryKind).toBe("resource");
    expect(run.attention).toBe(false);
  });

  it("keeps the recovered-completion facet only on a durably completed flow", () => {
    // A48-01: the durable Task flow status is the authority.  A completed
    // run whose exact same-Task recovery really finished every necessary
    // item publishes the facet; a failed run never becomes a completed or
    // recovered claim in the browser, whatever recovery field it carries.
    const completed = normalizeRunSummary(
      runDocument({ status: "completed", recovered_completion: true }),
    );
    expect(completed.status).toBe("completed");
    expect(completed.recoveredCompletion).toBe(true);
    const failed = normalizeRunSummary(
      runDocument({
        status: "failed",
        recovered_completion: true,
        success_items: 1,
      }),
    );
    expect(failed.status).toBe("failed");
    expect(failed.recoveredCompletion).toBe(false);
    const running = normalizeRunSummary(
      runDocument({ status: "running", recovered_completion: true }),
    );
    expect(running.recoveredCompletion).toBe(false);
    const withoutFacet = normalizeRunSummary(
      runDocument({ status: "completed" }),
    );
    expect(withoutFacet.recoveredCompletion).toBe(false);
  });

  it("rejects an unknown status instead of coercing it", () => {
    expect(() =>
      normalizeRunSummary(runDocument({ status: "almost_done" })),
    ).toThrow(RunNormalizationError);
  });

  it("rejects an unknown trigger and library kind", () => {
    expect(() =>
      normalizeRunSummary(runDocument({ trigger: "magic" })),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(runDocument({ library_kind: "bucket" })),
    ).toThrow(RunNormalizationError);
  });

  it("rejects contradictory progress pairs", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({ total_items: 1, completed_items: 2, failed_items: 0 }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("still rejects completing more items than the run has, for any command", () => {
    // `completed <= total` is independent of the task-kind sum rule below.
    expect(() =>
      normalizeRunSummary(
        runDocument({
          command: "preview",
          total_items: 1,
          completed_items: 2,
          failed_items: 0,
        }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(
        runDocument({
          command: "preview",
          total_items: 0,
          completed_items: 1,
          failed_items: 0,
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("requires the item total whenever a completed/failed count is reported", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({ total_items: null, completed_items: 1 }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(runDocument({ total_items: null, failed_items: 1 })),
    ).toThrow(RunNormalizationError);
  });

  it("accepts an honest scan-error run but keeps exact partitions bounded", () => {
    // A production Scan may carry independent scan errors beyond its known
    // item list (total 0, no completion, one failure): one such run must
    // render as a row instead of rejecting the whole page.
    const scanError = normalizeRunSummary(
      runDocument({
        command: "preview",
        total_items: 0,
        completed_items: 0,
        failed_items: 1,
      }),
    );
    expect(scanError.totalItems).toBe(0);
    expect(scanError.completedItems).toBe(0);
    expect(scanError.failedItems).toBe(1);

    // Every exact-partition command still partitions one item list, including
    // a MediaLibrary-owned direct command whose family is derived the same
    // way the backend derives its label.
    // Slice 48 RO-3: for an exact-partition command every failure is one of
    // its own items, so a failed count above the ended count is contradictory
    // (there are no independent scan errors in that family).
    for (const command of [
      "manual_organize",
      "files_direct_command",
      "files_delete",
      "files_transfer",
      "media_files_transfer",
      "manual_organize:intent-1",
    ]) {
      expect(() =>
        normalizeRunSummary(
          runDocument({
            command,
            total_items: 2,
            completed_items: 2,
            failed_items: 3,
          }),
        ),
      ).toThrow(RunNormalizationError);
    }
    // A failed subset of the ended population stays valid inside its total —
    // a completed flow with one failed file is the Slice 48 shape.
    expect(
      normalizeRunSummary(
        runDocument({
          command: "manual_organize",
          total_items: 3,
          completed_items: 3,
          failed_items: 1,
        }),
      ).failedItems,
    ).toBe(1);
  });

  it("derives the failure-only file count from the failed/partial compatibility count", () => {
    const mixed = normalizeRunSummary(
      runDocument({
        total_items: 10,
        completed_items: 10,
        success_items: 7,
        partial_items: 2,
        failed_items: 3,
      }),
    );
    expect(mixed.successItems).toBe(7);
    expect(mixed.partialItems).toBe(2);
    expect(mixed.failedItems).toBe(3);
    expect(mixed.failedOnlyItems).toBe(1);
  });

  it("rejects a partial count above the compatibility failure count", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({
          total_items: 2,
          completed_items: 2,
          partial_items: 2,
          failed_items: 1,
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("requires a label for a recognized command and rejects a mismatch", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({ command_label: null, recognized_command: true }),
      ),
    ).toThrow(RunNormalizationError);
    const unknown = normalizeRunSummary(
      runDocument({
        command: "legacy_historic_work",
        command_label: null,
        recognized_command: false,
      }),
    );
    expect(unknown.recognizedCommand).toBe(false);
    expect(unknown.commandLabel).toBeNull();
  });

  it("derives the attention facet from the real current-problem list", () => {
    // A plain failed status without durable problem evidence is not attention:
    // a technical failure is read-only history, never a fifth problem type.
    const plain = normalizeRunSummary(
      runDocument({ status: "failed", attention: false, problem_types: [] }),
    );
    expect(plain.attention).toBe(false);
    expect(plain.problemTypes).toEqual([]);
    const attention = normalizeRunSummary(
      attentionRun({
        status: "failed",
        problem_types: ["recognition"],
      }),
    );
    expect(attention.attention).toBe(true);
    expect(attention.problemTypes).toEqual(["recognition"]);
  });

  it("rejects a retired fifth problem type and any attention/type disagreement", () => {
    // The former technical "failure" type is no longer a problem type at all.
    expect(() =>
      normalizeRunSummary(
        runDocument({
          status: "failed",
          attention: true,
          attention_reason: "task_problem",
          problem_types: ["failure"],
        }),
      ),
    ).toThrow(RunNormalizationError);
    // Attention is exactly the union of the four business types: a row cannot
    // claim attention without naming one, and cannot name one without attention.
    expect(() =>
      normalizeRunSummary(
        runDocument({ status: "pending", attention: true, problem_types: [] }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(
        runDocument({
          status: "pending",
          attention: false,
          problem_types: ["metadata"],
        }),
      ),
    ).toThrow(RunNormalizationError);
    // The retired `run_repair` reason is rejected: it is not a current type.
    expect(() =>
      normalizeRunSummary(
        runDocument({
          status: "failed",
          attention: true,
          attention_reason: "run_repair",
          problem_types: [],
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a duplicated or unknown problem type", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({
          attention: true,
          problem_types: ["recognition", "recognition"],
        }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(
        runDocument({ attention: true, problem_types: ["teleported"] }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("exposes Chinese labels for every modelled state", () => {
    for (const label of Object.values(RUN_STATUS_LABELS)) {
      expect(label.length).toBeGreaterThan(0);
    }
  });
});

describe("run inventory page normalization", () => {
  it("normalizes a page with counts and cursors", () => {
    const page = normalizeRunInventoryPage(
      pageDocument({
        status_counts: { failed: 2, running: 1 },
        attention_count: 2,
        total: 3,
        next_cursor: "cursor-1",
      }),
    );
    expect(page.total).toBe(3);
    expect(page.statusCounts["failed"]).toBe(2);
    expect(page.attentionCount).toBe(2);
    expect(page.nextCursor).toBe("cursor-1");
  });

  it("rejects an attention count the population summary contradicts", () => {
    expect(() =>
      normalizeRunInventoryPage(
        pageDocument({
          status_counts: { failed: 2 },
          attention_count: 5,
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("reads the submitted attention facet as a required boolean", () => {
    expect(normalizeRunInventoryPage(pageDocument()).attention).toBe(false);
    const applied = normalizeRunInventoryPage(
      pageDocument({
        items: [
          attentionRun({
            status: "failed",
            problem_types: ["metadata"],
          }),
        ],
        status_counts: { failed: 1 },
        attention_count: 1,
        total: 1,
        attention: true,
        summary: {
          available: true,
          total: 1,
          running: 0,
          attention: 1,
          ended: 1,
          problem_tasks: {
            recognition: 0,
            metadata: 0,
            classification: 0,
            conflict: 0,
          },
          problem_files: {
            recognition: 0,
            metadata: 1,
            classification: 0,
            conflict: 0,
          },
          sources: [],
          sources_truncated: false,
        },
      }),
    );
    expect(applied.attention).toBe(true);
    // A wrong-typed or missing echo is malformed data, never a coerced false.
    expect(() =>
      normalizeRunInventoryPage(pageDocument({ attention: "yes" })),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunInventoryPage(pageDocument({ attention: "true" })),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunInventoryPage(pageDocument({ attention: undefined })),
    ).toThrow(RunNormalizationError);
  });

  it("rejects an attention echo the population does not honour", () => {
    // The server echoed the facet over a page whose item does not carry it:
    // it advertised a filter it did not apply.
    expect(() =>
      normalizeRunInventoryPage(
        pageDocument({
          items: [runDocument({ status: "running" })],
          status_counts: { running: 1 },
          attention_count: 0,
          total: 1,
          attention: true,
          summary: {
            available: true,
            total: 1,
            running: 1,
            attention: 0,
            ended: 0,
            problem_tasks: {
              recognition: 0,
              metadata: 2,
              classification: 0,
              conflict: 0,
            },
            problem_files: {
              recognition: 0,
              metadata: 0,
              classification: 0,
              conflict: 0,
            },
            sources: [],
            sources_truncated: false,
          },
        }),
      ),
    ).toThrow(RunNormalizationError);
    // The facet page does not cover the whole reported population either.
    expect(() =>
      normalizeRunInventoryPage(
        pageDocument({
          items: [
            attentionRun({
              status: "failed",
              problem_types: ["metadata"],
            }),
          ],
          status_counts: { failed: 1 },
          attention_count: 1,
          total: 2,
          attention: true,
          summary: {
            available: true,
            total: 2,
            running: 0,
            attention: 2,
            ended: 2,
            problem_tasks: {
              recognition: 0,
              metadata: 2,
              classification: 0,
              conflict: 0,
            },
            problem_files: {
              recognition: 0,
              metadata: 0,
              classification: 0,
              conflict: 0,
            },
            sources: [],
            sources_truncated: false,
          },
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a filtered total smaller than the page", () => {
    expect(() => normalizeRunInventoryPage(pageDocument({ total: 0 }))).toThrow(
      RunNormalizationError,
    );
  });

  it("rejects a malformed status partition", () => {
    expect(() =>
      normalizeRunInventoryPage(pageDocument({ status_counts: "all" })),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunInventoryPage(
        pageDocument({ status_counts: { failed: -1 } }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a non-list items field", () => {
    expect(() =>
      normalizeRunInventoryPage(pageDocument({ items: "everything" })),
    ).toThrow(RunNormalizationError);
  });

  it("echoes the submitted status filter only when modelled", () => {
    const page = normalizeRunInventoryPage(pageDocument({ status: "failed" }));
    expect(page.status).toBe("failed");
    expect(() =>
      normalizeRunInventoryPage(pageDocument({ status: "bogus" })),
    ).toThrow(RunNormalizationError);
  });
});

describe("run overview normalization", () => {
  it("normalizes one overview document", () => {
    const run = normalizeRunOverview(runDocument());
    expect(run.runId).toBe("task-1");
  });

  it("rejects a bare non-object payload", () => {
    // readRecord rejects the payload before the typed normalization runs;
    // either way the caller sees one failed read, never a partial model.
    expect(() => normalizeRunOverview("task-1")).toThrow(/invalid field/);
  });
});

describe("run lifecycle projection normalization", () => {
  it("accepts a valid linked-Task lifecycle and exposes its advertised actions", () => {
    const run = normalizeRunSummary(
      runDocument({
        task_id: "task-1",
        job_id: null,
        lifecycle: lifecycleProjection(),
      }),
    );
    expect(run.lifecycle).not.toBeNull();
    expect(run.lifecycle?.objectType).toBe("task");
    expect(run.lifecycle?.objectId).toBe("task-1");
    expect(
      run.lifecycle?.actions
        .filter((item) => item.available)
        .map((i) => i.action),
    ).toEqual(["cancel"]);
  });

  it("accepts every modelled raw Task state and rejects an unknown one", () => {
    for (const state of [
      "pending",
      "running",
      "completed",
      "failed",
      "cancelled",
    ]) {
      const run = normalizeRunSummary(
        runDocument({ lifecycle: lifecycleProjection({ state }) }),
      );
      expect(run.lifecycle?.state).toBe(state);
    }
    expect(() =>
      normalizeRunSummary(
        runDocument({ lifecycle: lifecycleProjection({ state: "unknown" }) }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a lifecycle for another object identity", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({
          lifecycle: lifecycleProjection({ objectId: "task-other" }),
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects an unknown lifecycle object type", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({
          lifecycle: lifecycleProjection({ objectType: "workflow" }),
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a lifecycle on a run with no matching identity", () => {
    // A run with no Task cannot own a Task projection...
    expect(() =>
      normalizeRunSummary(
        runDocument({ task_id: null, lifecycle: lifecycleProjection() }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a malformed inner projection, including a contradictory action", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({ lifecycle: lifecycleProjection({ actions: "cancel" }) }),
      ),
    ).toThrow(RunNormalizationError);
    // A withheld action must carry its own refusal reason (delegated to the
    // lifecycle normalizer), so the run fails closed rather than rendering a
    // reasonless control.
    expect(() =>
      normalizeRunSummary(
        runDocument({
          lifecycle: lifecycleProjection({
            actions: [lifecycleAction("cancel", false, null)],
          }),
        }),
      ),
    ).toThrow(RunNormalizationError);
    // An available action that also carries a refusal reason is contradictory.
    expect(() =>
      normalizeRunSummary(
        runDocument({
          lifecycle: lifecycleProjection({
            actions: [lifecycleAction("cancel", true, "because")],
          }),
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("normalizes an absent or explicit null lifecycle to null", () => {
    expect(normalizeRunSummary(runDocument()).lifecycle).toBeNull();
    expect(
      normalizeRunSummary(runDocument({ lifecycle: null })).lifecycle,
    ).toBeNull();
    // The inventory page rows legitimately carry no lifecycle projection at
    // all, so a whole page still normalizes.
    const page = normalizeRunInventoryPage(pageDocument());
    expect(page.items[0]?.lifecycle).toBeNull();
  });
});

describe("run Files preparation link normalization", () => {
  it("normalizes the exact preparation identity and its continuation eligibility", () => {
    const run = normalizeRunSummary(
      runDocument({
        task_id: "task-1",
        filesPreparation: {
          discoveryId: "discovery-1",
          resourceLibraryId: "source",
          continuable: true,
        },
      }),
    );
    expect(run.filesPreparation).toEqual({
      discoveryId: "discovery-1",
      resourceLibraryId: "source",
      continuable: true,
    });
    // An ended flow is published as not continuable: the run detail keeps the
    // read-only summary link instead of an execution-nature entry.
    const ended = normalizeRunSummary(
      runDocument({
        task_id: "task-1",
        filesPreparation: {
          discoveryId: "discovery-1",
          resourceLibraryId: "source",
          continuable: false,
        },
      }),
    );
    expect(ended.filesPreparation?.continuable).toBe(false);
  });

  it("normalizes an absent or explicit null preparation to null", () => {
    expect(normalizeRunSummary(runDocument()).filesPreparation).toBeNull();
    expect(
      normalizeRunSummary(runDocument({ filesPreparation: null }))
        .filesPreparation,
    ).toBeNull();
    // Inventory rows carry only the run identity, never a preparation link.
    const page = normalizeRunInventoryPage(pageDocument());
    expect(page.items[0]?.filesPreparation).toBeNull();
  });

  it("rejects a preparation on a run without the exact Task identity", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({
          task_id: null,
          filesPreparation: {
            discoveryId: "discovery-1",
            resourceLibraryId: "source",
            continuable: true,
          },
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a malformed preparation instead of rendering a guessed link", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({ filesPreparation: { discoveryId: "discovery-1" } }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(
        runDocument({
          filesPreparation: {
            discoveryId: "",
            resourceLibraryId: "source",
            continuable: true,
          },
        }),
      ),
    ).toThrow(RunNormalizationError);
    // A missing eligibility fact is contradictory evidence, not a guessable
    // default: the backend always judges the durable flow status.
    expect(() =>
      normalizeRunSummary(
        runDocument({
          filesPreparation: {
            discoveryId: "discovery-1",
            resourceLibraryId: "source",
          },
        }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(runDocument({ filesPreparation: "discovery-1" })),
    ).toThrow(RunNormalizationError);
  });
});

describe("run original manual Organize acceptance normalization", () => {
  function submissionDocument(overrides: Record<string, unknown> = {}) {
    return {
      executionId: "execution-1",
      previewId: "preview-1",
      intentVersion: 3,
      selectedItemIds: ["item-1"],
      destructiveAuthority: {
        allowOverwrite: false,
        allowSourceCleanup: true,
      },
      status: "completed",
      createdAt: "2026-08-30T12:00:00+00:00",
      items: [
        {
          itemId: "item-1",
          taskItemId: "task-item-1",
          status: "success",
          resultId: "result-1",
          sourcePath: "Dialog/DialogUnknown.2021.mkv",
          checkpointPath: "/api/tasks/task-1/items/task-item-1",
        },
      ],
      sideEffects: "none",
      ...overrides,
    };
  }

  it("normalizes the exact original submission identities and per-item state", () => {
    const run = normalizeRunSummary(
      runDocument({
        task_id: "task-1",
        manualOrganizeSubmissions: [
          submissionDocument(),
          submissionDocument({
            executionId: "execution-2",
            previewId: "preview-2",
            intentVersion: 4,
            selectedItemIds: ["item-2"],
            items: [
              {
                itemId: "item-2",
                taskItemId: "task-item-2",
                status: "admitted",
                resultId: null,
                sourcePath: "Dialog/DialogReopen.2029.mkv",
                checkpointPath: "/api/tasks/task-1/items/task-item-2",
              },
            ],
          }),
        ],
      }),
    );
    expect(run.manualOrganizeSubmissions).toEqual([
      {
        executionId: "execution-1",
        previewId: "preview-1",
        intentVersion: 3,
        selectedItemIds: ["item-1"],
        status: "completed",
        createdAt: "2026-08-30T12:00:00+00:00",
        allowOverwrite: false,
        allowSourceCleanup: true,
        items: [
          {
            itemId: "item-1",
            taskItemId: "task-item-1",
            status: "success",
            resultId: "result-1",
            sourcePath: "Dialog/DialogUnknown.2021.mkv",
            checkpointPath: "/api/tasks/task-1/items/task-item-1",
          },
        ],
      },
      {
        executionId: "execution-2",
        previewId: "preview-2",
        intentVersion: 4,
        selectedItemIds: ["item-2"],
        status: "completed",
        createdAt: "2026-08-30T12:00:00+00:00",
        allowOverwrite: false,
        allowSourceCleanup: true,
        items: [
          {
            itemId: "item-2",
            taskItemId: "task-item-2",
            status: "admitted",
            resultId: null,
            sourcePath: "Dialog/DialogReopen.2029.mkv",
            checkpointPath: "/api/tasks/task-1/items/task-item-2",
          },
        ],
      },
    ]);
  });

  it("normalizes an absent or explicit null acceptance list to empty", () => {
    expect(
      normalizeRunSummary(runDocument()).manualOrganizeSubmissions,
    ).toEqual([]);
    expect(
      normalizeRunSummary(runDocument({ manualOrganizeSubmissions: null }))
        .manualOrganizeSubmissions,
    ).toEqual([]);
    // Inventory rows carry only the run identity, never acceptance records.
    const page = normalizeRunInventoryPage(pageDocument());
    expect(page.items[0]?.manualOrganizeSubmissions).toEqual([]);
  });

  it("rejects an acceptance list without the exact Task identity", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({
          task_id: null,
          manualOrganizeSubmissions: [submissionDocument()],
        }),
      ),
    ).toThrow(RunNormalizationError);
  });

  it("rejects a repeated acceptance identity or a mismatched item list", () => {
    expect(() =>
      normalizeRunSummary(
        runDocument({
          task_id: "task-1",
          manualOrganizeSubmissions: [
            submissionDocument(),
            submissionDocument(),
          ],
        }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(
        runDocument({
          task_id: "task-1",
          manualOrganizeSubmissions: [
            submissionDocument({ selectedItemIds: ["item-2"] }),
          ],
        }),
      ),
    ).toThrow(RunNormalizationError);
    expect(() =>
      normalizeRunSummary(
        runDocument({
          task_id: "task-1",
          manualOrganizeSubmissions: [
            submissionDocument({ sideEffects: "replayed" }),
          ],
        }),
      ),
    ).toThrow(RunNormalizationError);
  });
});

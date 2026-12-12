import { authStore } from "../../shared/api/auth-store";
import type { AutomationCopyIntentModel } from "../../entities/operations/automation-lifecycle";
import {
  fetchAutomationCopyIntent,
  fetchAutomationRemovalIntent,
  reconcileAutomationPublicationFocused,
  type AutomationMutationResult,
} from "../../shared/api/api-client";
import { type PendingAutomationPublication } from "./automation-publication-session";
import { buildCandidateFromPublicationForm } from "./automation-create-form";

import type { PendingCopyIntent } from "./automation-copy-session";
import type { PendingRemovalIntent } from "./automation-removal-session";
import {
  COMMAND_TIMEOUT_MESSAGE,
  startCommandSubmission,
  type CommandSubmission,
} from "../../shared/ui/command-submission";

export const AUTOMATION_RECEIPT_PENDING = "结果暂未确认，请刷新页面核对。";
export { COMMAND_TIMEOUT_MESSAGE };

/**
 * Whether one save reply really answers this request rather than leaving its
 * durable outcome unknown. A transport failure, a malformed answer and an
 * unexplained server failure are unknown; a refused save whose reported prior
 * Active was preserved is that request's own answer.
 */
export function automationSaveAnswered(
  result: AutomationMutationResult<unknown>,
): boolean {
  if (result.ok) return true;
  if (result.status === 0 || result.code === "malformed_response") return false;
  if (result.status < 500) return true;
  const durableState = result.details?.durableState;
  return (
    durableState === "active_preserved" ||
    durableState === "active_unchanged" ||
    durableState === "no_work_started"
  );
}

/** What one Automation save submission established about its exact request. */
export type AutomationSaveOutcome<T, P> =
  | {
      readonly kind: "reply";
      readonly result: AutomationMutationResult<T>;
      readonly progressShown: boolean;
    }
  | {
      readonly kind: "verified";
      readonly proof: P;
      readonly progressShown: boolean;
    }
  | { readonly kind: "timeout"; readonly progressShown: boolean }
  | { readonly kind: "abandoned"; readonly progressShown: boolean };

/**
 * The shared submission rhythm for one Automation create, edit or copy save.
 *
 * The caller keeps the exact typed form, the observed Active fence and the
 * generated request identity; this function sends one write, paints the main
 * button's progress only after the silent half second, reads only this exact
 * request's durable evidence when the reply cannot settle it, and stops all
 * reads at the eight second deadline.
 */
export function startAutomationSaveSubmission<T, P>(options: {
  readonly send: () => Promise<AutomationMutationResult<T>>;
  readonly verify: (signal: AbortSignal) => Promise<P | null>;
  readonly accept: (model: T) => boolean;
  /** This exact request's reconciled explicit refusal, if its proof carries one. */
  readonly rejection?: (proof: P) => AutomationMutationResult<T> | null;
  /** The first confirmed result is known; start the required readback now. */
  readonly onConfirmed?: () => void;
  readonly onProgress: () => void;
  readonly onOutcome: (outcome: AutomationSaveOutcome<T, P>) => void;
}): CommandSubmission {
  const generation = authStore.getGeneration();
  return startCommandSubmission<AutomationMutationResult<T>, P>({
    send: options.send,
    reconcile: options.verify,
    // A successful answer that does not carry the expected publication is not
    // this request's proved outcome; its own evidence may still settle it.
    answered: (result) =>
      automationSaveAnswered(result) &&
      (!result.ok || options.accept(result.model)),
    isCurrent: () => generation === authStore.getGeneration(),
    onConfirmed: options.onConfirmed,
    onProgress: options.onProgress,
    onOutcome: (outcome, timing) => {
      const progressShown = timing.progressShown;
      if (outcome.kind === "abandoned") {
        options.onOutcome({ kind: "abandoned", progressShown });
      } else if (outcome.kind === "timeout") {
        options.onOutcome({ kind: "timeout", progressShown });
      } else if (outcome.kind === "evidence") {
        const rejection = options.rejection?.(outcome.value) ?? null;
        if (rejection !== null) {
          options.onOutcome({
            kind: "reply",
            result: rejection,
            progressShown,
          });
          return;
        }
        options.onOutcome({
          kind: "verified",
          proof: outcome.value,
          progressShown,
        });
      } else {
        options.onOutcome({
          kind: "reply",
          result: outcome.value,
          progressShown,
        });
      }
    },
  });
}

export function awaitAutomationReceipt<T, P>(
  write: Promise<AutomationMutationResult<T>>,
  verify: () => Promise<P | null>,
  options?: {
    readonly accept?: (model: T) => boolean;
    readonly onLateRejection?: () => void;
  },
): Promise<
  | { kind: "reply"; result: AutomationMutationResult<T> }
  | { kind: "verified"; proof: P }
  | { kind: "pending" }
  | { kind: "abandoned" }
> {
  const generation = authStore.getGeneration();
  return new Promise((resolve) => {
    let done = false;
    let timedOut = false;
    let reading = false;
    const finish = (result: Parameters<typeof resolve>[0]) => {
      if (done) return;
      done = true;
      window.clearTimeout(probe);
      window.clearTimeout(deadline);
      resolve(
        generation === authStore.getGeneration()
          ? result
          : { kind: "abandoned" },
      );
    };
    const check = async () => {
      if (done || reading || generation !== authStore.getGeneration()) return;
      reading = true;
      try {
        const proof = await verify();
        if (proof !== null) finish({ kind: "verified", proof });
      } finally {
        reading = false;
      }
    };
    const startCheck = () => void check().catch(() => {});
    const probe = window.setTimeout(startCheck, 1_000);
    const deadline = window.setTimeout(() => {
      timedOut = true;
      finish({ kind: "pending" });
    }, 2_000);
    void write.then((result) => {
      if (
        (result.ok && options?.accept && !options.accept(result.model)) ||
        (!result.ok &&
          (result.status === 0 ||
            result.code === "malformed_response" ||
            (result.status >= 500 &&
              result.details?.durableState !== "active_preserved" &&
              result.details?.durableState !== "active_unchanged" &&
              result.details?.durableState !== "no_work_started")))
      ) {
        startCheck();
      } else if (timedOut) {
        if (!result.ok && generation === authStore.getGeneration())
          options?.onLateRejection?.();
      } else finish({ kind: "reply", result });
    }, startCheck);
  });
}

export async function readAutomationPublication(
  token: string | null,
  intent: PendingAutomationPublication,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const result = await reconcileAutomationPublicationFocused(
    token,
    intent.definitionId,
    {
      action: intent.action,
      object: buildCandidateFromPublicationForm(intent.form),
      expectedRevisionId: intent.authority.revisionId,
      expectedVersion: intent.authority.version,
      expectedDigest: intent.authority.digest,
      // The exact request identity this page submitted. Only the command that
      // carries it can settle this save; a peer's publication or an identical
      // candidate never does.
      ...(intent.requestId === null ? {} : { requestId: intent.requestId }),
    },
    signal === undefined
      ? fetchImpl
      : (url, init) => fetchImpl(url, { ...init, signal }),
  );
  return result.ok &&
    (result.model.state === "published" || result.model.state === "rejected")
    ? result.model
    : null;
}

function intentQuery(intent: PendingCopyIntent | PendingRemovalIntent) {
  const params = new URLSearchParams({
    expectedRevisionId: intent.authority.revisionId,
    expectedVersion: String(intent.authority.version),
    expectedDigest: intent.authority.digest,
  });
  if ("candidateId" in intent && intent.candidateId !== null)
    params.set("candidateId", intent.candidateId);
  if (intent.requestId !== null) params.set("requestId", intent.requestId);
  return `?${params}`;
}

export async function readAutomationCopy(
  token: string | null,
  intent: PendingCopyIntent,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const result = await fetchAutomationCopyIntent(
    token,
    intent.sourceId,
    signal === undefined
      ? fetchImpl
      : (url, init) => fetchImpl(url, { ...init, signal }),
    intentQuery(intent),
  );
  return result.ok &&
    (result.model.committed || result.model.rejection !== null)
    ? result.model
    : null;
}

export function automationCopyReceiptMessage(proof: AutomationCopyIntentModel) {
  const saved = proof.committedName ?? "自动化任务";
  const current = proof.currentDefinition;
  switch (proof.currentDefinitionState) {
    case "current":
    case "present":
      return `已核对：已复制「${saved}」。`;
    case "modified":
      if (current !== null)
        return `副本曾保存为「${saved}」；当前为「${current.name}」，已${current.enabled ? "启用" : "停用"}。`;
      break;
    case "absent":
      return `副本曾保存为「${saved}」；当前不在任务列表。`;
  }
  return `副本曾保存为「${saved}」；当前状态暂无法确认，请刷新查看。`;
}

export async function readAutomationRemoval(
  token: string | null,
  intent: PendingRemovalIntent,
) {
  const result = await fetchAutomationRemovalIntent(
    token,
    intent.sourceId,
    fetch,
    intentQuery(intent),
  );
  return result.ok && result.model.committed ? result.model : null;
}

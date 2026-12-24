import { authStore } from "../../../shared/api/auth-store";
import type { AutomationCopyIntentModel } from "../../../entities/operations/automation-lifecycle";
import {
  fetchAutomationCopyIntent,
  fetchAutomationRemovalIntent,
  reconcileAutomationPublicationFocused,
} from "../../../shared/api/automation-api";
import type { ApiMutationResult as AutomationMutationResult } from "../../../shared/api/api-mutation";
import { type PendingAutomationPublication } from "./automation-publication-session";
import { buildCandidateFromPublicationForm } from "./automation-create-form";

import type { PendingCopyIntent } from "./automation-copy-session";
import type { PendingRemovalIntent } from "./automation-removal-session";
import {
  COMMAND_TIMEOUT_MESSAGE,
  startCommandSubmission,
  type CommandSubmission,
} from "../../../shared/ui/command-submission";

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
  /** The first confirmed result is known; start the required readback only on success. */
  readonly onConfirmed?: (outcome: { readonly success: boolean }) => void;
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
    onConfirmed: (settlement) => {
      const success =
        settlement.kind === "reply"
          ? settlement.value.ok
          : options.rejection?.(settlement.value) === null;
      options.onConfirmed?.({ success });
    },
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

/** The first accepted answer or verified evidence for one lifecycle command. */
export type AutomationLifecycleSettlement<T, P> =
  | {
      readonly kind: "reply";
      readonly result: AutomationMutationResult<T>;
    }
  | { readonly kind: "verified"; readonly proof: P };

/** What one Automation lifecycle command established about its exact request. */
export type AutomationLifecycleOutcome<T, P> =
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
 * The shared submission rhythm for one Automation removal or Run once.
 *
 * The caller captures the exact observed definition/fence and request identity
 * before this call. One write is sent; the main button's progress is painted
 * only after the silent half second; an unsettled reply is checked only by its
 * retained request identity until the eight second deadline. A reply that is
 * not this request's outcome, a transport failure and an unexplained server
 * failure all fall back to that exact evidence instead of being guessed.
 */
export function startAutomationLifecycleSubmission<T, P>(options: {
  readonly send: () => Promise<AutomationMutationResult<T>>;
  readonly verify: (signal: AbortSignal) => Promise<P | null>;
  /**
   * The first accepted answer or verified evidence, before the visible
   * handoff. The caller starts required readback here when it proves success
   * or a conflict that needs current inventory.
   */
  readonly onConfirmed?: (outcome: AutomationLifecycleSettlement<T, P>) => void;
  readonly onProgress: () => void;
  readonly onOutcome: (outcome: AutomationLifecycleOutcome<T, P>) => void;
}): CommandSubmission {
  const generation = authStore.getGeneration();
  return startCommandSubmission<AutomationMutationResult<T>, P>({
    send: options.send,
    reconcile: options.verify,
    answered: automationSaveAnswered,
    isCurrent: () => generation === authStore.getGeneration(),
    onConfirmed: (outcome) => {
      options.onConfirmed?.(
        outcome.kind === "reply"
          ? { kind: "reply", result: outcome.value }
          : { kind: "verified", proof: outcome.value },
      );
    },
    onProgress: options.onProgress,
    onOutcome: (outcome, timing) => {
      const progressShown = timing.progressShown;
      if (outcome.kind === "abandoned" || outcome.kind === "timeout") {
        options.onOutcome({ kind: outcome.kind, progressShown });
      } else if (outcome.kind === "evidence") {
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
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const result = await fetchAutomationRemovalIntent(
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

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

export const AUTOMATION_RECEIPT_PENDING = "结果暂未确认，请刷新页面核对。";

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
    },
  );
  return result.ok && result.model.state === "published" ? result.model : null;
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
) {
  const result = await fetchAutomationCopyIntent(
    token,
    intent.sourceId,
    fetch,
    intentQuery(intent),
  );
  return result.ok && result.model.committed ? result.model : null;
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

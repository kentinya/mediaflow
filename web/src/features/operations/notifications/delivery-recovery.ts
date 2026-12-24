/**
 * The one handoff from a settled delivery recovery back to its own list.
 *
 * The list stays mounted behind the delivery card, so a completed recovery
 * leaves through the ordinary list route with the exact statement this request
 * established. The list then reads its current page again; the statement is
 * never inferred from a later row status.
 */

export type DeliveryRecoveryAction = "requeue" | "resolveStale";

export interface DeliveryRecoveryOutcome {
  readonly deliveryId: string;
  readonly action: DeliveryRecoveryAction | "timeout";
  readonly message: string;
  readonly tone: "status" | "warning";
  readonly readbackId?: string;
}

const OUTCOME_KEY = "deliveryRecoveryOutcome";

export function deliveryRecoveryState(
  outcome: DeliveryRecoveryOutcome,
): Record<string, unknown> {
  return { [OUTCOME_KEY]: outcome };
}

export function readDeliveryRecoveryOutcome(
  state: unknown,
): DeliveryRecoveryOutcome | null {
  if (typeof state !== "object" || state === null) return null;
  const value = (state as Record<string, unknown>)[OUTCOME_KEY];
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  const deliveryId = source["deliveryId"];
  const action = source["action"];
  const message = source["message"];
  const tone = source["tone"];
  const readbackId = source["readbackId"];
  if (
    typeof deliveryId !== "string" ||
    (action !== "requeue" &&
      action !== "resolveStale" &&
      action !== "timeout") ||
    typeof message !== "string" ||
    (tone !== "status" && tone !== "warning") ||
    (readbackId !== undefined &&
      (typeof readbackId !== "string" || readbackId.length > 64))
  ) {
    return null;
  }
  return {
    deliveryId,
    action,
    message,
    tone,
    ...(readbackId === undefined ? {} : { readbackId }),
  };
}

export function deliveryRecoverySuccessMessage(
  action: DeliveryRecoveryAction,
): string {
  return action === "requeue" ? "已将投递重新入队。" : "已恢复过期租约。";
}

export function deliveryRecoveryActionLabel(
  action: DeliveryRecoveryAction,
): string {
  return action === "requeue" ? "重新入队" : "恢复过期租约";
}

export function deliveryRecoveryConfirmLabel(
  action: DeliveryRecoveryAction,
): string {
  return action === "requeue" ? "确认重新入队" : "确认恢复";
}

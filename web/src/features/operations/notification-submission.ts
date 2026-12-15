/**
 * The one submission rhythm of the Notification form cards.
 *
 * Saving a Webhook form sends one explicit write against the exact Active the
 * card read. From the final click the form locks its input and submission
 * intent, shows no progress for the first half second, and after that shows
 * progress only on the main button for at least two seconds. A write whose
 * own reply has not settled yet is checked by its retained request identity:
 * at once after an unknown or failed transport answer, otherwise from the
 * visible rhythm onwards. Either the direct reply or this exact evidence
 * settles it, so a hung response cannot end as an unverified timeout while its
 * receipt is readable. Within eight seconds only that request's own confirmed
 * answer counts: a lost receipt is never inferred from "the current values
 * already match", a missing record or a later publication. At eight seconds
 * the card closes with the timeout statement and every receipt read stops; the
 * already sent write is not cancelled.
 *
 * The silent reveal, the minimum painted progress, the eight second deadline
 * and the receipt pacing are the shared command rhythm; this module only keeps
 * the Notification-facing names its consumers already use.
 */

import {
  COMMAND_SUBMISSION_DEADLINE_MS,
  COMMAND_SUBMISSION_MINIMUM_MS,
  COMMAND_SUBMISSION_REVEAL_MS,
  COMMAND_SUCCESS_HOLD_MS,
  COMMAND_TIMEOUT_MESSAGE,
  startCommandSubmission,
  type CommandSubmission,
  type CommandSubmissionOptions,
  type CommandSubmissionOutcome,
  type CommandSubmissionTiming,
} from "../../shared/ui/command-submission";

export const NOTIFICATION_SUBMISSION_REVEAL_MS = COMMAND_SUBMISSION_REVEAL_MS;
export const NOTIFICATION_SUBMISSION_MINIMUM_MS = COMMAND_SUBMISSION_MINIMUM_MS;
export const NOTIFICATION_SUBMISSION_DEADLINE_MS =
  COMMAND_SUBMISSION_DEADLINE_MS;
export const NOTIFICATION_TIMEOUT_MESSAGE = COMMAND_TIMEOUT_MESSAGE;

export type NotificationSubmissionOutcome<T> = CommandSubmissionOutcome<T>;
export type NotificationSubmissionTiming = CommandSubmissionTiming;
export type NotificationSubmission = CommandSubmission;
export type NotificationSubmissionOptions<
  T,
  E = never,
> = CommandSubmissionOptions<T, E>;

export function startNotificationSubmission<T, E = never>(
  options: NotificationSubmissionOptions<T, E>,
): NotificationSubmission {
  return startCommandSubmission({
    ...options,
    // A slow confirmed outcome keeps the painted progress for half a second
    // after the confirmation, then the card's own exit takes over. The old
    // two second minimum is retired for these confirmed handoffs.
    minimumProgressMs: 0,
    successHoldMs: COMMAND_SUCCESS_HOLD_MS,
  });
}

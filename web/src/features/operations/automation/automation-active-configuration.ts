import type { AutomationActiveConfigurationModel } from "../../../entities/operations/automation";

export function sameActiveConfiguration(
  left: AutomationActiveConfigurationModel | null,
  right: AutomationActiveConfigurationModel | null,
) {
  return (
    left !== null &&
    right !== null &&
    left.revisionId === right.revisionId &&
    left.version === right.version &&
    left.revisionSequence === right.revisionSequence
  );
}

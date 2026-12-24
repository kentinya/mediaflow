import {
  normalizeActionTransport,
  type ActionModel,
  type ActionTransportContract,
} from "./action-transport";
import { fail } from "./automation-normalize";

/** Each advertised action is bound to an exact method, route and object. */
export type AutomationActionKind =
  | "definition-detail"
  | "definition-occurrences"
  | "definition-run-once"
  | "definition-copy"
  | "list-create"
  | "preview-detail"
  | "preview-items"
  | "preview-definition"
  | "occurrence-task";

const AUTOMATION_DEFINITIONS_ROUTE = "/api/automation/task-definitions/";
const OPERATIONS_DEFINITIONS_ROUTE =
  "/api/operations/automation/task-definitions/";
const OPERATIONS_TASKS_ROUTE = "/api/operations/tasks/";

type AutomationActionContract = ActionTransportContract;

export const AUTOMATION_ACTION_CONTRACTS: Readonly<
  Record<AutomationActionKind, AutomationActionContract>
> = {
  "definition-detail": {
    method: "GET",
    routePrefix: OPERATIONS_DEFINITIONS_ROUTE,
    suffix: "",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
  "definition-occurrences": {
    method: "GET",
    routePrefix: OPERATIONS_DEFINITIONS_ROUTE,
    suffix: "occurrences",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
  "definition-run-once": {
    // The one deliberate ``运行一次`` entry of a published definition.  Its
    // bounded discovery is admitted by the existing Run-once service; the
    // retired standalone Preview action is gone and is never restored here.
    method: "POST",
    routePrefix: OPERATIONS_DEFINITIONS_ROUTE,
    suffix: "run-once",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
  "definition-copy": {
    method: "POST",
    routePrefix: AUTOMATION_DEFINITIONS_ROUTE,
    suffix: "copy",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
  "list-create": {
    method: "POST",
    routePrefix: "/api/automation/task-definitions",
    suffix: "",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: false,
  },
  "preview-detail": {
    method: "GET",
    routePrefix: OPERATIONS_DEFINITIONS_ROUTE,
    suffix: "previews/*",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
  "preview-items": {
    method: "GET",
    routePrefix: OPERATIONS_DEFINITIONS_ROUTE,
    suffix: "previews/*/items",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
  "preview-definition": {
    method: "GET",
    routePrefix: OPERATIONS_DEFINITIONS_ROUTE,
    suffix: "",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
  "occurrence-task": {
    method: "GET",
    routePrefix: OPERATIONS_TASKS_ROUTE,
    suffix: "",
    requiresConfirmation: false,
    offeredWithoutTransport: false,
    objectBound: true,
  },
};

export type AutomationActionModel = ActionModel;

export function normalizeAutomationAction(
  value: unknown,
  field: string,
  kind: AutomationActionKind,
  identity: string | null = null,
  parameter: string | null = null,
): AutomationActionModel {
  try {
    return normalizeActionTransport(
      value,
      field,
      AUTOMATION_ACTION_CONTRACTS[kind],
      identity,
      parameter,
    );
  } catch {
    return fail(field);
  }
}

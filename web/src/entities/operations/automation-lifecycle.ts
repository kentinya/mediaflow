/**
 * Frontend-owned bounded models for the native Automation definition lifecycle.
 *
 * The Python contract exposes the focused publication surface under
 * ``/api/operations/automation/definitions``: form authority, typed edit and
 * copy candidates, a zero-mutation schedule preview, removal evidence and one
 * checked publication document per command. Normalization is fail-closed: an
 * unknown enum, a coerced boolean, a missing identity or a contradictory
 * schedule form makes the whole response malformed so the UI renders no control
 * instead of guessing authority. No document here carries a definition
 * fingerprint, a source fingerprint or a raw plan; the only digest present is
 * the immutable Active revision identity the next command fences against.
 */

import {
  normalizeBoolean,
  normalizeBoundedCount,
  normalizeBoundedText,
  normalizeEnum,
  normalizeOptionalText,
  readRecord,
} from "../shared/normalize";
import {
  AUTOMATION_RUN_MODES,
  AUTOMATION_SCHEDULE_TYPES,
  type AutomationDefinitionDocumentModel,
  type AutomationRunMode,
  type AutomationScheduleType,
  normalizeAutomationDefinitionDocument,
} from "./automation";

export class AutomationLifecycleNormalizationError extends Error {
  constructor(field: string) {
    super(
      `automation lifecycle response did not match the expected contract (${field})`,
    );
    this.name = "AutomationLifecycleNormalizationError";
  }
}

function fail(field: string): never {
  throw new AutomationLifecycleNormalizationError(field);
}

function enumOrFail<T extends readonly string[]>(
  value: unknown,
  field: string,
  allowed: T,
): T[number] {
  try {
    return normalizeEnum(value, field, allowed);
  } catch {
    return fail(field);
  }
}

function text(source: Record<string, unknown>, field: string): string {
  try {
    return normalizeBoundedText(source[field], field);
  } catch {
    return fail(field);
  }
}

function optionalText(
  source: Record<string, unknown>,
  field: string,
): string | null {
  try {
    return normalizeOptionalText(source[field], field);
  } catch {
    return fail(field);
  }
}

function flag(source: Record<string, unknown>, field: string): boolean {
  try {
    return normalizeBoolean(source[field], field);
  } catch {
    return fail(field);
  }
}

function count(source: Record<string, unknown>, field: string): number {
  try {
    return normalizeBoundedCount(source[field], field);
  } catch {
    return fail(field);
  }
}

export interface AutomationActiveIdentityModel {
  readonly revisionId: string;
  readonly version: number;
  readonly revisionSequence: number;
  readonly status: string;
  /**
   * The exact optimistic fence the focused command submits back. It is an
   * immutable snapshot identity, not secret evidence; no fingerprint or raw
   * plan travels with it.
   */
  readonly digest: string;
}

export function normalizeAutomationActiveIdentity(
  value: unknown,
  field = "active",
): AutomationActiveIdentityModel {
  const source = readRecord(value, field);
  return {
    revisionId: text(source, "revisionId"),
    version: count(source, "version"),
    revisionSequence: count(source, "revisionSequence"),
    status: text(source, "status"),
    digest: text(source, "digest"),
  };
}

export interface AutomationResourceLibraryOption {
  readonly id: string;
  readonly name: string | null;
  readonly enabled: boolean;
  readonly storageId: string | null;
  readonly storagePath: string | null;
}

function normalizeResourceLibrary(
  value: unknown,
  field: string,
): AutomationResourceLibraryOption {
  const source = readRecord(value, field);
  return {
    id: text(source, "id"),
    name: optionalText(source, "name"),
    enabled: flag(source, "enabled"),
    storageId: optionalText(source, "storageId"),
    storagePath: optionalText(source, "storagePath"),
  };
}

export interface AutomationDefinitionFormAuthorityModel {
  readonly executionEffects: {
    readonly operations: readonly string[];
    readonly overwrite: boolean;
    readonly sourceCleanup: boolean;
  } | null;
  readonly active: AutomationActiveIdentityModel;
  readonly maximumFilesPerRun: number | null;
  readonly fields: readonly string[];
  readonly defaults: Record<string, unknown>;
  readonly resourceLibraries: readonly AutomationResourceLibraryOption[];
  readonly modes: readonly AutomationRunMode[];
  readonly scheduleTypes: readonly AutomationScheduleType[];
  /** The backend-advertised command availability for this principal. */
  readonly actions: {
    readonly create: boolean;
    readonly edit: boolean;
    readonly copy: boolean;
    readonly remove: boolean;
    readonly enable: boolean;
    readonly createEnabled: boolean;
  };
  /** Bounded, secret-free reasons for unavailable enablement commands. */
  readonly actionReasons: {
    readonly enable: string | null;
    readonly createEnabled: string | null;
  } | null;
  readonly limits: {
    readonly id: number;
    readonly name: number;
    readonly sourceScope: number;
    readonly timezone: number;
    readonly itemLimitMinimum: number;
    readonly itemLimitMaximum: number;
    readonly intervalMinimum: number;
    readonly intervalExclusiveMinimum: boolean;
    readonly intervalMaximum: number;
  };
}

export function normalizeAutomationFormAuthority(
  payload: unknown,
): AutomationDefinitionFormAuthorityModel {
  const source = readRecord(payload, "automation_form_authority");
  const rawFields = source["fields"];
  if (!Array.isArray(rawFields) || rawFields.length > 64) {
    return fail("fields");
  }
  const rawLibraries = source["resourceLibraries"];
  if (!Array.isArray(rawLibraries) || rawLibraries.length > 500) {
    return fail("resourceLibraries");
  }
  const enums = readRecord(source["enums"], "enums");
  const rawModes = enums["modes"];
  if (!Array.isArray(rawModes) || rawModes.length === 0) {
    return fail("enums.modes");
  }
  // The current authority advertises exactly the runnable mode set. An unknown
  // value is malformed evidence rather than something to filter out: silently
  // dropping it would present a narrowed form as the backend's real authority.
  const modes: AutomationRunMode[] = [];
  for (const [index, mode] of rawModes.entries()) {
    const retained = enumOrFail(
      mode,
      `enums.modes[${index}]`,
      AUTOMATION_RUN_MODES,
    );
    if (!modes.includes(retained)) {
      modes.push(retained);
    }
  }
  if (modes.length === 0) {
    return fail("enums.modes");
  }
  const rawScheduleTypes = enums["scheduleTypes"];
  if (!Array.isArray(rawScheduleTypes) || rawScheduleTypes.length === 0) {
    return fail("enums.scheduleTypes");
  }
  const scheduleTypes: AutomationScheduleType[] = [];
  for (const [index, value] of rawScheduleTypes.entries()) {
    try {
      scheduleTypes.push(
        normalizeEnum(
          value,
          `enums.scheduleTypes[${index}]`,
          AUTOMATION_SCHEDULE_TYPES,
        ),
      );
    } catch {
      return fail(`enums.scheduleTypes[${index}]`);
    }
  }
  const limits = readRecord(source["limits"], "limits");
  const itemLimit = readRecord(limits["itemLimit"], "limits.itemLimit");
  const interval = readRecord(
    limits["intervalSeconds"],
    "limits.intervalSeconds",
  );
  const defaults = source["defaults"];
  if (
    defaults !== null &&
    defaults !== undefined &&
    typeof defaults !== "object"
  ) {
    return fail("defaults");
  }
  const effects =
    source["executionEffects"] === undefined
      ? null
      : readRecord(source["executionEffects"], "executionEffects");
  const actionsSource =
    source["actions"] === undefined || source["actions"] === null
      ? null
      : readRecord(source["actions"], "actions");
  const rawReasons =
    source["actionReasons"] === undefined || source["actionReasons"] === null
      ? null
      : readRecord(source["actionReasons"], "actionReasons");
  const boundedReason = (value: unknown): string | null => {
    if (value === null || value === undefined) return null;
    if (typeof value !== "string" || value.length > 400) {
      return fail("actionReasons");
    }
    return value;
  };
  const operations = effects === null ? [] : effects["operations"];
  if (
    !Array.isArray(operations) ||
    operations.length > 4 ||
    operations.some(
      (value) =>
        typeof value !== "string" ||
        ![
          "MOVE",
          "COPY",
          "HARDLINK",
          "SOFTLINK",
          "HARD_LINK",
          "SOFT_LINK",
        ].includes(value),
    )
  )
    return fail("executionEffects.operations");
  return {
    executionEffects:
      effects === null
        ? null
        : {
            operations: operations as string[],
            overwrite: flag(effects, "overwrite"),
            sourceCleanup: flag(effects, "sourceCleanup"),
          },
    active: normalizeAutomationActiveIdentity(source["active"]),
    fields: rawFields.filter(
      (item): item is string => typeof item === "string",
    ),
    defaults: (defaults ?? {}) as Record<string, unknown>,
    resourceLibraries: rawLibraries.map((item, index) =>
      normalizeResourceLibrary(item, `resourceLibraries[${index}]`),
    ),
    modes,
    scheduleTypes,
    actions: {
      // Fail closed: a missing or malformed action never becomes permission.
      create: actionsSource !== null && actionsSource["create"] === true,
      edit: actionsSource !== null && actionsSource["edit"] === true,
      copy: actionsSource !== null && actionsSource["copy"] === true,
      remove: actionsSource !== null && actionsSource["remove"] === true,
      enable: actionsSource !== null && actionsSource["enable"] === true,
      createEnabled:
        actionsSource !== null && actionsSource["createEnabled"] === true,
    },
    actionReasons:
      rawReasons === null
        ? null
        : {
            enable: boundedReason(rawReasons["enable"]),
            createEnabled: boundedReason(rawReasons["createEnabled"]),
          },
    maximumFilesPerRun:
      source["maximumFilesPerRun"] === undefined
        ? null
        : count(source, "maximumFilesPerRun"),
    limits: {
      id: count(limits, "id"),
      name: count(limits, "name"),
      sourceScope: count(limits, "sourceScope"),
      timezone: count(limits, "timezone"),
      itemLimitMinimum: count(itemLimit, "minimum"),
      itemLimitMaximum: count(itemLimit, "maximum"),
      intervalMinimum: count(interval, "minimum"),
      intervalExclusiveMinimum:
        interval["exclusiveMinimum"] === undefined
          ? false
          : flag(interval, "exclusiveMinimum"),
      intervalMaximum: count(interval, "maximum"),
    },
  };
}

export interface AutomationEditProjectionModel {
  readonly definition: AutomationDefinitionDocumentModel;
  readonly active: AutomationActiveIdentityModel;
  readonly definitionState: "active" | "draft-only" | "historical";
  /**
   * The exact published definition fingerprint this projection observed, or
   * `null` when the backend cannot compute one (a Draft-only or removed
   * definition). It is the definition half of the Run-once admission fence: it
   * is an immutable identity, not secret evidence.
   */
  readonly definitionFingerprint: string | null;
}

export function normalizeAutomationEditProjection(
  payload: unknown,
): AutomationEditProjectionModel {
  const source = readRecord(payload, "automation_edit_projection");
  return {
    definition: normalizeAutomationDefinitionDocument(source["definition"]),
    active: normalizeAutomationActiveIdentity(source["active"]),
    definitionState: enumOrFail(source["definitionState"], "definitionState", [
      "active",
      "draft-only",
      "historical",
    ] as const),
    definitionFingerprint: optionalText(source, "definitionFingerprint"),
  };
}

export interface AutomationCopyCandidateModel {
  readonly definition: AutomationDefinitionDocumentModel;
  readonly sourceId: string;
  readonly sourceName: string | null;
  /** The exact source definition identity this candidate was computed from. */
  readonly sourceFingerprint: string | null;
  readonly sourceState: "active" | "draft-only";
  readonly active: AutomationActiveIdentityModel;
}

export function normalizeAutomationCopyCandidate(
  payload: unknown,
): AutomationCopyCandidateModel {
  const source = readRecord(payload, "automation_copy_candidate");
  const candidate = normalizeAutomationDefinitionDocument(source["definition"]);
  const origin = readRecord(source["source"], "source");
  if (candidate.enabled) {
    // A copy candidate must never arrive enabled: inheriting schedule authority
    // is exactly what the copy boundary forbids.
    return fail("definition.enabled");
  }
  return {
    definition: candidate,
    sourceId: text(origin, "id"),
    sourceName: optionalText(origin, "name"),
    sourceFingerprint: optionalText(source, "sourceFingerprint"),
    sourceState: enumOrFail(source["sourceState"], "sourceState", [
      "active",
      "draft-only",
    ] as const),
    active: normalizeAutomationActiveIdentity(source["active"]),
  };
}

/**
 * Durable reconciliation evidence for one submitted Copy command.
 *
 * A Copy whose HTTP response was lost is an unknown publication outcome, not
 * a rejection: the backend may have committed it. This read resolves the exact
 * outcome from durable audit evidence so the page never allocates a second
 * copy or replays the command automatically.
 */
export interface AutomationCopyIntentModel {
  readonly definitionId: string;
  readonly sourcePresent: boolean | null;
  readonly committed: boolean;
  readonly committedDefinitionId: string | null;
  readonly committedName: string | null;
  readonly currentDefinitionState:
    "current" | "modified" | "present" | "absent" | "unreadable" | "unknown";
  readonly currentDefinition: {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
  } | null;
  readonly lastObserved: {
    readonly auditId: string;
    readonly action: string;
    readonly occurredAt: string;
    readonly candidateId: string;
    readonly published: boolean;
  } | null;
  readonly rejection: AutomationPublicationRejectionModel | null;
  readonly observedCommands: number;
  /**
   * Whether the backend walked the whole durable command trail and could read
   * every publication proof it needed. Only a complete read may be presented
   * as a proven non-publication; when it is false the outcome stays unknown and
   * the resubmission block must hold.
   */
  readonly evidenceComplete: boolean;
  readonly active: AutomationActiveIdentityModel | null;
  readonly nextAction: string;
}

function boundedOptionalRecord(
  value: unknown,
  field: string,
): Record<string, unknown> | null {
  if (value === null || value === undefined) {
    return null;
  }
  return readRecord(value, field);
}

export function normalizeAutomationCopyIntent(
  payload: unknown,
): AutomationCopyIntentModel {
  const source = readRecord(payload, "automation_copy_intent");
  const observed = boundedOptionalRecord(
    source["lastObserved"],
    "lastObserved",
  );
  const currentDefinition = boundedOptionalRecord(
    source["currentDefinition"],
    "currentDefinition",
  );
  const committedId = optionalText(source, "committedDefinitionId");
  if (source["committed"] === true && committedId === null) {
    // A committed reconciliation without its identity is malformed: the page
    // could not name what to inspect instead of resubmitting.
    return fail("committedDefinitionId");
  }
  return {
    definitionId: text(source, "definitionId"),
    sourcePresent:
      source["sourcePresent"] === null || source["sourcePresent"] === undefined
        ? null
        : flag(source, "sourcePresent"),
    committed: flag(source, "committed"),
    committedDefinitionId: committedId,
    committedName: optionalText(source, "committedName"),
    currentDefinitionState: enumOrFail(
      source["currentDefinitionState"] ?? "unknown",
      "currentDefinitionState",
      [
        "current",
        "modified",
        "present",
        "absent",
        "unreadable",
        "unknown",
      ] as const,
    ),
    currentDefinition:
      currentDefinition === null
        ? null
        : {
            id: text(currentDefinition, "id"),
            name: text(currentDefinition, "name"),
            enabled: flag(currentDefinition, "enabled"),
          },
    lastObserved:
      observed === null
        ? null
        : {
            auditId: text(observed, "auditId"),
            action: text(observed, "action"),
            occurredAt: text(observed, "occurredAt"),
            candidateId: text(observed, "candidateId"),
            published: flag(observed, "published"),
          },
    rejection: normalizedRejection(source["rejection"], "copyRejection"),
    observedCommands: count(source, "observedCommands"),
    // Fail closed: only an explicit `true` from the backend proves the durable
    // evidence read was complete. An absent, malformed or false value leaves
    // the outcome unknown, so the release action can never appear merely
    // because a field was missing from the response.
    evidenceComplete: source["evidenceComplete"] === true,
    active:
      source["active"] === null || source["active"] === undefined
        ? null
        : normalizeAutomationActiveIdentity(source["active"]),
    nextAction: text(source, "nextAction"),
  };
}

export interface AutomationRemovalImpactModel {
  readonly definitionId: string;
  readonly definitionName: string | null;
  readonly definitionEnabled: boolean;
  readonly definitionState: "active" | "draft-only";
  readonly referenceTotal: number;
  readonly authorityStatus: string;
  readonly active: AutomationActiveIdentityModel;
}

export function normalizeAutomationRemovalImpact(
  payload: unknown,
): AutomationRemovalImpactModel {
  const source = readRecord(payload, "automation_removal_impact");
  const definition = readRecord(source["definition"], "definition");
  const references = readRecord(source["references"], "references");
  const authority = readRecord(source["authority"], "authority");
  return {
    definitionId: text(definition, "id"),
    definitionName: optionalText(definition, "name"),
    definitionEnabled: flag(definition, "enabled"),
    definitionState: enumOrFail(source["definitionState"], "definitionState", [
      "active",
      "draft-only",
    ] as const),
    referenceTotal: count(references, "total"),
    authorityStatus: text(authority, "status"),
    active: normalizeAutomationActiveIdentity(source["active"]),
  };
}

export interface AutomationRemovalIntentModel {
  readonly definitionId: string;
  readonly sourcePresent: boolean | null;
  readonly committed: boolean;
  readonly observedCommands: number;
  readonly evidenceComplete: boolean;
  readonly lastObserved: {
    readonly auditId: string;
    readonly action: string;
    readonly occurredAt: string;
    readonly baseRevisionId: string;
    readonly published: boolean;
    readonly publishedRevisionId: string | null;
  } | null;
  readonly currentDefinitionState: "present" | "absent" | "unreadable";
  /** This exact request's durable refusal, when the evidence proved one. */
  readonly rejection: AutomationPublicationRejectionModel | null;
  readonly active: AutomationActiveIdentityModel | null;
  readonly nextAction: string;
}

export function normalizeAutomationRemovalIntent(
  payload: unknown,
): AutomationRemovalIntentModel {
  const source = readRecord(payload, "automation_removal_intent");
  const observed = boundedOptionalRecord(
    source["lastObserved"],
    "lastObserved",
  );
  const sourcePresent =
    source["sourcePresent"] === null || source["sourcePresent"] === undefined
      ? null
      : flag(source, "sourcePresent");
  return {
    definitionId: text(source, "definitionId"),
    sourcePresent,
    committed: flag(source, "committed"),
    observedCommands: count(source, "observedCommands"),
    evidenceComplete: source["evidenceComplete"] === true,
    lastObserved:
      observed === null
        ? null
        : {
            auditId: text(observed, "auditId"),
            action: text(observed, "action"),
            occurredAt: text(observed, "occurredAt"),
            baseRevisionId: text(observed, "baseRevisionId"),
            published: flag(observed, "published"),
            publishedRevisionId: optionalText(observed, "publishedRevisionId"),
          },
    currentDefinitionState: enumOrFail(
      source["currentDefinitionState"],
      "currentDefinitionState",
      ["present", "absent", "unreadable"] as const,
    ),
    rejection: normalizedRejection(source["rejection"], "removalRejection"),
    active:
      source["active"] === null || source["active"] === undefined
        ? null
        : normalizeAutomationActiveIdentity(source["active"]),
    nextAction: text(source, "nextAction"),
  };
}

export interface AutomationSchedulePreviewModel {
  readonly scheduleType: AutomationScheduleType;
  readonly timezone: string | null;
  readonly intervalSeconds: number | null;
  readonly cron: string | null;
  readonly upcoming: readonly string[];
  readonly notes: readonly string[];
  readonly zeroMutation: boolean;
}

export function normalizeAutomationSchedulePreview(
  payload: unknown,
): AutomationSchedulePreviewModel {
  const source = readRecord(payload, "automation_schedule_preview");
  const scheduleType = enumOrFail(
    source["scheduleType"],
    "scheduleType",
    AUTOMATION_SCHEDULE_TYPES,
  );
  const rawUpcoming = source["upcoming"];
  if (!Array.isArray(rawUpcoming) || rawUpcoming.length > 64) {
    return fail("upcoming");
  }
  const upcoming: string[] = [];
  for (const [index, item] of rawUpcoming.entries()) {
    const entry = readRecord(item, `upcoming[${index}]`);
    upcoming.push(text(entry, "at"));
  }
  const rawNotes = source["notes"];
  const notes = Array.isArray(rawNotes)
    ? rawNotes.filter((item): item is string => typeof item === "string")
    : [];
  if (!flag(source, "zeroMutation")) {
    return fail("zeroMutation");
  }
  return {
    scheduleType,
    timezone: optionalText(source, "timezone"),
    intervalSeconds:
      source["intervalSeconds"] === null ||
      source["intervalSeconds"] === undefined
        ? null
        : count(source, "intervalSeconds"),
    cron: optionalText(source, "cron"),
    upcoming,
    notes,
    zeroMutation: true,
  };
}

export interface AutomationPublicationModel {
  readonly action: string;
  readonly definition: AutomationDefinitionDocumentModel | null;
  readonly removedId: string | null;
  readonly active: AutomationActiveIdentityModel;
}

export function normalizeAutomationPublication(
  payload: unknown,
): AutomationPublicationModel {
  const source = readRecord(payload, "automation_publication");
  const action = text(source, "action");
  const rawDefinition = source["definition"];
  const definition =
    rawDefinition === null || rawDefinition === undefined
      ? null
      : normalizeAutomationDefinitionDocument(rawDefinition);
  const removed = source["removed"];
  const removedId =
    removed === null || removed === undefined
      ? null
      : text(readRecord(removed, "removed"), "id");
  if (action === "remove" && (definition !== null || removedId === null)) {
    // A removal never publishes a definition and must name what was removed.
    return fail("removed");
  }
  if (action !== "remove" && definition === null) {
    return fail("definition");
  }
  return {
    action,
    definition,
    removedId,
    active: normalizeAutomationActiveIdentity(source["active"]),
  };
}

/**
 * The definition's current saved state at reconciliation time.
 *
 * `current` means the stored definition still equals the proved command's
 * candidate; `modified` means a later publication changed it; `absent` means
 * it is no longer in the Active configuration; `unreadable` means the current
 * Active could not be read or verified, so the current state stays
 * unconfirmable. A proved publication is never allowed to pose as the current
 * state, so a missing or malformed current read degrades to `unreadable`
 * instead of claiming `current`.
 */
export type AutomationCurrentDefinitionState =
  "current" | "modified" | "absent" | "unreadable";

const AUTOMATION_CURRENT_DEFINITION_STATES = [
  "current",
  "modified",
  "absent",
  "unreadable",
] as const;

export interface AutomationPublicationRejectionModel {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown> | null;
}

export interface AutomationPublicationReconciliationModel {
  readonly state: "published" | "rejected" | "unknown";
  readonly publication: AutomationPublicationModel | null;
  /** The exact request's durable rejection when `state` is `"rejected"`. */
  readonly rejection: AutomationPublicationRejectionModel | null;
  /** Only meaningful when `state` is `"published"`; `null` otherwise. */
  readonly currentState: AutomationCurrentDefinitionState | null;
  readonly currentDefinition: AutomationDefinitionDocumentModel | null;
  /** The current Active identity when it could be read; `null` otherwise. */
  readonly currentActive: AutomationActiveIdentityModel | null;
}

function normalizedRejection(
  value: unknown,
  field: string,
): AutomationPublicationRejectionModel | null {
  if (value === null || value === undefined) return null;
  const source = readRecord(value, field);
  const status = source["status"];
  if (
    typeof status !== "number" ||
    !Number.isSafeInteger(status) ||
    status < 400 ||
    status > 599
  ) {
    fail(`${field}.status`);
  }
  const details = source["details"];
  if (
    details !== null &&
    details !== undefined &&
    (typeof details !== "object" || Array.isArray(details))
  ) {
    fail(`${field}.details`);
  }
  return {
    status,
    code: text(source, "code"),
    details:
      details === null || details === undefined
        ? null
        : (details as Record<string, unknown>),
  };
}

export function normalizeAutomationPublicationReconciliation(
  payload: unknown,
): AutomationPublicationReconciliationModel {
  const value = readRecord(payload, "publicationIntent");
  if (value["state"] === "published") {
    const publication = normalizeAutomationPublication(value["publication"]);
    const rawState = value["currentDefinitionState"];
    let currentState: AutomationCurrentDefinitionState = "unreadable";
    let currentDefinition: AutomationDefinitionDocumentModel | null = null;
    let currentActive: AutomationActiveIdentityModel | null = null;
    if (
      typeof rawState === "string" &&
      (AUTOMATION_CURRENT_DEFINITION_STATES as readonly string[]).includes(
        rawState,
      )
    ) {
      currentState = rawState as AutomationCurrentDefinitionState;
      const rawDefinition = value["currentDefinition"];
      if (rawDefinition !== null && rawDefinition !== undefined) {
        try {
          currentDefinition =
            normalizeAutomationDefinitionDocument(rawDefinition);
        } catch {
          // A malformed current read degrades to unreadable; the proved
          // publication fact itself stands on its own evidence.
          currentState = "unreadable";
          currentDefinition = null;
        }
      }
      const rawActive = value["currentActive"];
      if (rawActive !== null && rawActive !== undefined) {
        try {
          currentActive = normalizeAutomationActiveIdentity(rawActive);
        } catch {
          currentActive = null;
        }
      }
    }
    if (currentState !== "current" && currentState !== "modified") {
      // Only a read that proves the current values may carry them.
      currentDefinition = null;
    }
    return {
      state: "published",
      publication,
      rejection: null,
      currentState,
      currentDefinition,
      currentActive,
    };
  }
  if (value["state"] === "rejected" && value["publication"] === null) {
    const rejection = normalizedRejection(
      value["rejection"],
      "publicationRejection",
    );
    if (rejection === null) fail("publicationRejection");
    return {
      state: "rejected",
      publication: null,
      rejection,
      currentState: null,
      currentDefinition: null,
      currentActive: null,
    };
  }
  if (value["state"] !== "unknown" || value["publication"] !== null) {
    throw new Error("malformed publication reconciliation");
  }
  return {
    state: "unknown",
    publication: null,
    rejection: null,
    currentState: null,
    currentDefinition: null,
    currentActive: null,
  };
}

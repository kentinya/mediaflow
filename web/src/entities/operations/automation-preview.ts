import { readRecord } from "../shared/normalize";
import {
  count,
  enumOrFail,
  fail,
  flag,
  optionalCount,
  optionalText,
  stringList,
  text,
} from "./automation-normalize";
import {
  normalizeAutomationAction,
  type AutomationActionModel,
} from "./automation-actions";
import {
  AUTOMATION_RUN_MODES,
  type AutomationDocumentRunMode,
} from "./automation-definitions";

export const AUTOMATION_PREVIEW_STATUSES = [
  "previewed",
  "partial",
  "blocked",
  "failed",
  "stale",
  "unavailable",
] as const;

export const AUTOMATION_PREVIEW_ITEM_STATUSES = [
  "previewed",
  "blocked",
  "failed",
  "unavailable",
  "excluded",
  "unstable",
  "truncated",
  "stale",
] as const;

export interface AutomationPreviewItemModel {
  readonly previewItemId: string;
  readonly previewId: string;
  readonly definitionId: string;
  readonly position: number;
  readonly source: {
    readonly storageId: string;
    readonly resourceLibraryId: string;
    readonly path: string;
    readonly filename: string;
    readonly extension: string | null;
    readonly size: number;
    readonly stability: string;
    readonly scanStatus: string;
  };
  readonly status: string;
  readonly recognition: {
    readonly status: string | null;
    readonly ruleId: string | null;
    readonly recognitionTypeId: string | null;
  };
  readonly policies: {
    readonly metadataPolicyId: string | null;
    readonly namingPolicyId: string | null;
    readonly classificationPolicyId: string | null;
    readonly organizePolicyId: string | null;
  };
  readonly metadata: {
    readonly provider: string | null;
    readonly providerId: string | null;
    readonly mediaType: string | null;
    readonly status: string | null;
    readonly title: string | null;
    readonly year: number | null;
  };
  readonly naming: {
    readonly directory: string | null;
    readonly filename: string | null;
  };
  readonly classification: {
    readonly mediaLibraryId: string | null;
    readonly relativePath: string | null;
  };
  readonly destination: {
    readonly storageId: string | null;
    readonly path: string | null;
  };
  readonly operation: string | null;
  readonly attachments: readonly string[];
  readonly capabilities: {
    readonly verdict: string | null;
  };
  readonly conflictStrategy: string | null;
  readonly conflicts: readonly string[];
  readonly warnings: readonly string[];
  readonly blocker: string | null;
  readonly nextAction: string | null;
  readonly zeroMutation: boolean;
}

function normalizePreviewItem(
  value: unknown,
  field: string,
): AutomationPreviewItemModel {
  const source = readRecord(value, field);
  const itemSource = readRecord(source["source"], `${field}.source`);
  const recognition = readRecord(source["recognition"], `${field}.recognition`);
  const policies = readRecord(
    source["recognitionTypePolicy"],
    `${field}.recognitionTypePolicy`,
  );
  const metadata = readRecord(source["metadata"], `${field}.metadata`);
  const naming = readRecord(source["naming"], `${field}.naming`);
  const classification = readRecord(
    source["classification"],
    `${field}.classification`,
  );
  const destination = readRecord(source["destination"], `${field}.destination`);
  const capabilities = readRecord(
    source["capabilities"],
    `${field}.capabilities`,
  );
  const year = metadata["year"];
  return {
    previewItemId: text(source, "previewItemId"),
    previewId: text(source, "previewId"),
    definitionId: text(source, "definitionId"),
    position: count(source, "position"),
    source: {
      storageId: text(itemSource, "storageId"),
      resourceLibraryId: text(itemSource, "resourceLibraryId"),
      path: text(itemSource, "path"),
      filename: text(itemSource, "filename"),
      extension: optionalText(itemSource, "extension"),
      size: count(itemSource, "size"),
      stability: text(itemSource, "stability"),
      scanStatus: text(itemSource, "scanStatus"),
    },
    status: enumOrFail(
      source["status"],
      `${field}.status`,
      AUTOMATION_PREVIEW_ITEM_STATUSES,
    ),
    recognition: {
      status: optionalText(recognition, "status"),
      ruleId: optionalText(recognition, "ruleId"),
      recognitionTypeId: optionalText(recognition, "recognitionTypeId"),
    },
    policies: {
      metadataPolicyId: optionalText(policies, "metadataPolicyId"),
      namingPolicyId: optionalText(policies, "namingPolicyId"),
      classificationPolicyId: optionalText(policies, "classificationPolicyId"),
      organizePolicyId: optionalText(policies, "organizePolicyId"),
    },
    metadata: {
      provider: optionalText(metadata, "provider"),
      providerId: optionalText(metadata, "providerId"),
      mediaType: optionalText(metadata, "mediaType"),
      status: optionalText(metadata, "status"),
      title: optionalText(metadata, "title"),
      year:
        year === null || year === undefined ? null : count(metadata, "year"),
    },
    naming: {
      directory: optionalText(naming, "directory"),
      filename: optionalText(naming, "filename"),
    },
    classification: {
      mediaLibraryId: optionalText(classification, "mediaLibraryId"),
      relativePath: optionalText(classification, "relativePath"),
    },
    destination: {
      storageId: optionalText(destination, "storageId"),
      path: optionalText(destination, "path"),
    },
    operation: optionalText(source, "operation"),
    attachments: stringList(source, "attachments"),
    capabilities: {
      verdict: optionalText(capabilities, "verdict"),
    },
    conflictStrategy: optionalText(source, "conflictStrategy"),
    conflicts: stringList(source, "conflicts"),
    warnings: stringList(source, "warnings"),
    blocker: optionalText(source, "blocker"),
    nextAction: optionalText(source, "nextAction"),
    zeroMutation: flag(source, "zeroMutation"),
  };
}

export interface AutomationPreviewModel {
  readonly previewId: string;
  readonly definitionId: string;
  readonly configurationRevisionId: string;
  readonly configurationRevisionVersion: number;
  readonly configurationStatus: string;
  readonly resourceLibraryId: string;
  readonly sourceScope: string | null;
  readonly runMode: AutomationDocumentRunMode;
  readonly effectiveItemLimit: number;
  readonly counts: {
    readonly discovered: number;
    readonly selected: number;
    readonly permitted: number;
    readonly excludedIgnored: number;
    readonly unstable: number;
    readonly truncatedByLimit: number;
  };
  readonly status: string;
  readonly items: readonly AutomationPreviewItemModel[];
  readonly itemTotal: number;
  readonly itemsTruncated: boolean;
  readonly boundaryErrors: readonly string[];
  readonly nextAction: string | null;
  readonly error: string | null;
  readonly zeroMutation: boolean;
  readonly current: boolean;
  readonly staleReason: string | null;
  readonly truncated: boolean;
  readonly actions: {
    readonly detail: AutomationActionModel;
    readonly items: AutomationActionModel;
    readonly definition: AutomationActionModel;
  };
}

export function normalizeAutomationPreview(
  value: unknown,
  field = "preview",
): AutomationPreviewModel {
  const source = readRecord(value, field);
  const previewId = text(source, "previewId");
  const definitionId = text(source, "definitionId");
  const rawCounts = readRecord(source["counts"], `${field}.counts`);
  const rawItems = source["items"];
  if (!Array.isArray(rawItems) || rawItems.length > 100) {
    return fail(`${field}.items`);
  }
  const actions = readRecord(source["actions"], `${field}.actions`);
  return {
    previewId,
    definitionId,
    configurationRevisionId: text(source, "configurationRevisionId"),
    configurationRevisionVersion: count(source, "configurationRevisionVersion"),
    configurationStatus: text(source, "configurationStatus"),
    resourceLibraryId: text(source, "resourceLibraryId"),
    sourceScope: optionalText(source, "sourceScope"),
    runMode: enumOrFail(
      source["runMode"],
      `${field}.runMode`,
      AUTOMATION_RUN_MODES,
    ),
    effectiveItemLimit: count(source, "effectiveItemLimit"),
    counts: {
      discovered: count(rawCounts, "discovered"),
      selected: count(rawCounts, "selected"),
      permitted: count(rawCounts, "permitted"),
      excludedIgnored: count(rawCounts, "excludedIgnored"),
      unstable: count(rawCounts, "unstable"),
      truncatedByLimit: count(rawCounts, "truncatedByLimit"),
    },
    status: enumOrFail(
      source["status"],
      `${field}.status`,
      AUTOMATION_PREVIEW_STATUSES,
    ),
    items: rawItems.map((item) =>
      normalizePreviewItem(item, `${field}.items[]`),
    ),
    itemTotal: count(source, "itemTotal"),
    itemsTruncated: flag(source, "itemsTruncated"),
    boundaryErrors: stringList(source, "boundaryErrors"),
    nextAction: optionalText(source, "nextAction"),
    error: optionalText(source, "error"),
    zeroMutation: flag(source, "zeroMutation"),
    current: flag(source, "current"),
    staleReason: optionalText(source, "staleReason"),
    truncated: flag(source, "truncated"),
    actions: {
      detail: normalizeAutomationAction(
        actions["detail"],
        `${field}.actions.detail`,
        "preview-detail",
        definitionId,
        previewId,
      ),
      items: normalizeAutomationAction(
        actions["items"],
        `${field}.actions.items`,
        "preview-items",
        definitionId,
        previewId,
      ),
      definition: normalizeAutomationAction(
        actions["definition"],
        `${field}.actions.definition`,
        "preview-definition",
        definitionId,
      ),
    },
  };
}

export interface AutomationPreviewItemsPage {
  readonly previewId: string;
  readonly items: readonly AutomationPreviewItemModel[];
  readonly total: number;
  readonly nextAfter: number | null;
}

export function normalizeAutomationPreviewItemsPage(
  payload: unknown,
): AutomationPreviewItemsPage {
  const source = readRecord(payload, "automation_preview_items");
  const rawItems = source["items"];
  if (!Array.isArray(rawItems) || rawItems.length > 500) {
    return fail("items");
  }
  return {
    previewId: text(source, "previewId"),
    items: rawItems.map((item) => normalizePreviewItem(item, "items[]")),
    total: count(source, "total"),
    nextAfter: optionalCount(source, "nextAfter"),
  };
}

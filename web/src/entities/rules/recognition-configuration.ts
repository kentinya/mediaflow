import { readExactSearchString } from "../../shared/navigation/exact-search-value";
import {
  normalizeBoolean,
  normalizeBoundedCount,
  normalizeBoundedText,
  normalizeEnum,
  normalizeFiniteNumber,
  normalizeIdentityText,
  normalizeOptionalText,
  readRecord,
} from "../shared/normalize";
import {
  RULES_INVENTORY_LIMITS,
  type RulesWorkspaceModel,
} from "./rules-workspace";

import {
  CONDITION_FIELD_LABELS,
  OPERATOR_LABELS,
} from "./recognition-condition-labels";

const CONDITION_FIELDS = Object.keys(CONDITION_FIELD_LABELS);
const CONDITION_OPERATORS = Object.keys(OPERATOR_LABELS);

/**
 * The identity a published Active rules object actually carries.
 *
 * Typed policy-object routes, copy/remove/state commands and deep-link
 * segments share this exact published grammar: any non-blank text up to 64
 * characters without `/`, `\` or NUL. Separators, blank input and length
 * limits stay enforced; the real published ID is never trimmed or rewritten.
 */
export function isRulesObjectId(value: string): boolean {
  return isRecognitionObjectId(value);
}

/**
 * The identity a published Active object actually carries.
 *
 * `ConfigurationObjectService._canonical_objects` accepts any non-blank ID up
 * to 64 characters without `/`, `\` or NUL. A recognition read that used the
 * narrower typed-policy grammar would reject legal published rows and hide the
 * whole inventory, so the recognition list, detail GET and `view` address share
 * exactly this rule. The URL layer percent-encodes the text; an ID no
 * published section can hold still fails before any request.
 */
export function isRecognitionObjectId(value: string): boolean {
  if (value.trim().length === 0 || [...value].length > 64) return false;
  // The same three characters the published section rejects as separators or
  // terminators; the string check avoids a control character in a regex.
  return !value.includes("/") && !value.includes("\\") && !value.includes("\0");
}

/**
 * The exact `view` identity a Rules address carries, or `null`.
 *
 * The address is written by this app's own navigation, so it is read through
 * the same codec that wrote it: one `view` parameter, decoded once, then
 * unwrapped exactly like any other canonical search string. An ID whose own
 * text is a JSON-quoted string (`"2026"`) therefore comes back as `"2026"`,
 * and no second grammar decides whether a published row is viewable.
 */
export function readRecognitionViewId(
  search: URLSearchParams,
  key = "view",
): string | null {
  const values = search.getAll(key);
  if (values.length !== 1) return null;
  const value = readExactSearchString(values[0]!);
  return value !== null && isRecognitionObjectId(value) ? value : null;
}

export interface RecognitionConfigurationRow {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
}

type ActiveRead = NonNullable<RulesWorkspaceModel["active"]>;
export interface RecognitionConfigurationIndex {
  readonly active: ActiveRead;
  readonly items: readonly RecognitionConfigurationRow[];
  readonly canManage?: boolean;
  readonly hasMore?: boolean;
  readonly nextAfter?: string | null;
}

type Operand = string | number | boolean | null;
export type RecognitionCondition =
  | {
      readonly operator: "and" | "or" | "not" | "always";
      readonly children: readonly RecognitionCondition[];
    }
  | {
      readonly field: string;
      readonly operator: string;
      readonly value: Operand | readonly Operand[];
      readonly caseSensitive: boolean;
    };

export const RECOGNITION_POLICY_FIELDS = [
  ["metadataPolicy", "元数据策略", "database"],
  ["namingPolicy", "命名规则", "file"],
  ["classificationPolicy", "分类规则", "folder"],
  ["organizePolicy", "整理策略", "action"],
] as const;

const UNAVAILABLE_DESTINATIONS = ["unavailable", "unconfigured"] as const;
type Destination =
  | {
      readonly state: "available";
      readonly library: RecognitionConfigurationRow & {
        readonly rootPath: string;
      };
    }
  | {
      readonly state: (typeof UNAVAILABLE_DESTINATIONS)[number];
      readonly library: null;
    };

export interface RecognitionConfigurationDetail extends RecognitionConfigurationRow {
  readonly description: string;
  readonly matches: readonly {
    readonly id: string;
    readonly condition: RecognitionCondition;
    readonly enabled: boolean;
    readonly priority: number;
    readonly score: number;
    readonly stopOnMatch: boolean;
  }[];
  readonly bindingState: "bound" | "unbound";
  readonly policies: Readonly<
    Record<
      (typeof RECOGNITION_POLICY_FIELDS)[number][0],
      RecognitionConfigurationRow | null
    >
  >;
  readonly destination: Destination;
}

export interface RecognitionConfigurationView {
  readonly active: ActiveRead;
  readonly object: RecognitionConfigurationDetail;
}

function activeRead(value: unknown): ActiveRead {
  const source = readRecord(value, "recognition.active");
  return {
    status: normalizeEnum(source.status, "recognition.active.status", [
      "ACTIVE",
    ]),
    version: normalizeBoundedCount(
      source.version,
      "recognition.active.version",
    ),
    sequence: normalizeBoundedCount(
      source.sequence,
      "recognition.active.sequence",
    ),
  };
}

function row(value: unknown): RecognitionConfigurationRow {
  const source = readRecord(value, "recognition.row");
  const id = normalizeIdentityText(source.id, "recognition.row.id", 128);
  return {
    id,
    name: normalizeBoundedText(source.name, "recognition.row.name", 1024),
    enabled: normalizeBoolean(source.enabled, "recognition.row.enabled"),
  };
}

function recognitionRow(value: unknown): RecognitionConfigurationRow {
  const identity = row(value);
  if (!isRecognitionObjectId(identity.id))
    throw new Error("invalid recognition ID");
  return identity;
}

export function normalizeRecognitionConfigurationRows(
  rows: unknown,
): readonly RecognitionConfigurationRow[] {
  if (
    !Array.isArray(rows) ||
    rows.length > RULES_INVENTORY_LIMITS.recognitionConfigurations
  )
    throw new Error("invalid recognition index");
  const items = rows.map(recognitionRow);
  if (new Set(items.map((item) => item.id)).size !== items.length)
    throw new Error("duplicate recognition ID");
  return items;
}

export function normalizeRecognitionConfigurationIndex(
  payload: unknown,
): RecognitionConfigurationIndex {
  const source = readRecord(payload, "recognition.index");
  const hasMore =
    source.hasMore === undefined
      ? undefined
      : normalizeBoolean(source.hasMore, "recognition.index.hasMore");
  let nextAfter: string | null | undefined;
  if (source.nextAfter !== undefined) {
    nextAfter =
      source.nextAfter === null
        ? null
        : normalizeIdentityText(
            source.nextAfter,
            "recognition.index.nextAfter",
            64,
          );
  }
  return {
    active: activeRead(source.active),
    items: normalizeRecognitionConfigurationRows(source.items),
    ...(source.canManage === undefined
      ? {}
      : {
          canManage: normalizeBoolean(
            source.canManage,
            "recognition.index.canManage",
          ),
        }),
    ...(hasMore === undefined ? {} : { hasMore }),
    ...(nextAfter === undefined ? {} : { nextAfter }),
  };
}

function operand(value: unknown): Operand {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number")
    return normalizeFiniteNumber(value, "recognition.operand");
  if (typeof value === "string" && value.length <= 65536) return value;
  throw new Error("invalid recognition operand");
}

export function normalizeRecognitionCondition(
  value: unknown,
  depth = 0,
): RecognitionCondition {
  const source = readRecord(value, "recognition.condition");
  if (depth > 128) throw new Error("recognition condition too deep");
  if ("field" in source) {
    return {
      field: normalizeEnum(
        source.field,
        "recognition.condition.field",
        CONDITION_FIELDS,
      ),
      operator: normalizeEnum(
        source.operator,
        "recognition.condition.operator",
        CONDITION_OPERATORS,
      ),
      value: Array.isArray(source.value)
        ? source.value.map(operand)
        : operand(source.value ?? null),
      caseSensitive:
        source.caseSensitive === undefined
          ? false
          : normalizeBoolean(
              source.caseSensitive,
              "recognition.condition.caseSensitive",
            ),
    };
  }
  const children = source.children ?? [];
  if (!Array.isArray(children))
    throw new Error("invalid recognition condition children");
  return {
    operator: normalizeEnum(source.operator, "recognition.condition.operator", [
      "and",
      "or",
      "not",
      "always",
    ]),
    children: children.map((child: unknown) =>
      normalizeRecognitionCondition(child, depth + 1),
    ),
  };
}

function destination(value: unknown): Destination {
  const source = readRecord(value, "recognition.destination");
  if (source.state === "available") {
    const library = readRecord(source.library, "recognition.library");
    const rootPath =
      library.rootPath === ""
        ? ""
        : normalizeIdentityText(
            library.rootPath,
            "recognition.library.rootPath",
            4096,
          );
    return { state: "available", library: { ...row(library), rootPath } };
  }
  if (source.library !== null)
    throw new Error("unexpected recognition library");
  return {
    state: normalizeEnum(
      source.state,
      "recognition.destination.state",
      UNAVAILABLE_DESTINATIONS,
    ),
    library: null,
  };
}

export function normalizeRecognitionConfigurationView(
  payload: unknown,
  expectedId: string,
): RecognitionConfigurationView {
  const source = readRecord(payload, "recognition.view");
  const object = readRecord(source.object, "recognition.object");
  const identity = recognitionRow(object);
  if (identity.id !== expectedId) throw new Error("recognition ID mismatch");
  if (
    !Array.isArray(object.matches) ||
    object.matches.length > RULES_INVENTORY_LIMITS.recognitionConfigurations
  )
    throw new Error("invalid recognition match list");
  const policies = readRecord(object.policies, "recognition.policies");
  const reference = (key: string) =>
    policies[key] === null ? null : row(policies[key]);
  return {
    active: activeRead(source.active),
    object: {
      ...identity,
      description:
        normalizeOptionalText(
          object.description,
          "recognition.description",
          1024,
        ) ?? "",
      bindingState: normalizeEnum(
        object.bindingState,
        "recognition.bindingState",
        ["bound", "unbound"],
      ),
      matches: object.matches.map((match: unknown) => {
        const item = readRecord(match, "recognition.match");
        return {
          id: normalizeIdentityText(item.id, "recognition.match.id", 128),
          condition: normalizeRecognitionCondition(item.condition),
          enabled: normalizeBoolean(item.enabled, "recognition.match.enabled"),
          priority: normalizeFiniteNumber(
            item.priority,
            "recognition.match.priority",
          ),
          score: normalizeFiniteNumber(item.score, "recognition.match.score"),
          stopOnMatch: normalizeBoolean(
            item.stopOnMatch,
            "recognition.match.stopOnMatch",
          ),
        };
      }),
      policies: {
        metadataPolicy: reference("metadataPolicy"),
        namingPolicy: reference("namingPolicy"),
        classificationPolicy: reference("classificationPolicy"),
        organizePolicy: reference("organizePolicy"),
      },
      destination: destination(object.destination),
    },
  };
}

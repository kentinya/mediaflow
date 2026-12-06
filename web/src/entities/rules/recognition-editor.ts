import {
  normalizeBoolean,
  normalizeBoundedText,
  normalizeEnum,
  normalizeFiniteNumber,
  normalizeIdentityText,
  readRecord,
} from "../shared/normalize";
import {
  isRecognitionObjectId,
  normalizeRecognitionCondition,
  RECOGNITION_POLICY_FIELDS,
  type RecognitionCondition,
} from "./recognition-configuration";
import { authorityIdentity, type ActiveAuthorityIdentity } from "./rules-form";

export const RECOGNITION_ACTION_LABELS = {
  create: "添加",
  edit: "编辑",
  copy: "复制",
  enable: "启用",
  disable: "停用",
  remove: "移除",
} as const;
export type RecognitionAction = keyof typeof RECOGNITION_ACTION_LABELS;
export type RecognitionEntry =
  | { action: "create"; id?: undefined }
  | { action: "edit"; id: string }
  | { action: "copy"; id: string }
  | { action: "enable" | "disable" | "remove"; id: string; rowName: string };

export function isRecognitionAction(
  value: unknown,
): value is RecognitionAction {
  return (
    typeof value === "string" && Object.hasOwn(RECOGNITION_ACTION_LABELS, value)
  );
}

export const RECOGNITION_REFERENCES = [
  ...RECOGNITION_POLICY_FIELDS,
  ["mediaLibraryId", "目标媒体库", "folder"],
] as const;
type ReferenceField = (typeof RECOGNITION_REFERENCES)[number][0];
export interface RecognitionMatchInput {
  id: string;
  condition: RecognitionCondition;
  priority: number;
  score: number;
  stopOnMatch: boolean;
  enabled: boolean;
}
export type RecognitionCandidate = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  matches: readonly RecognitionMatchInput[];
} & Record<ReferenceField, string | null>;

export type RecognitionReferenceOption = {
  id: string;
  name: string;
  enabled: boolean;
  rootPath?: string;
};
export interface RecognitionEditorModel {
  active: ActiveAuthorityIdentity;
  subjectDigest: string | null;
  object: RecognitionCandidate;
  referencesByField: Record<
    ReferenceField,
    readonly RecognitionReferenceOption[]
  >;
  references: readonly { section: string; id: string; label: string }[];
  truncated: boolean;
  conditionFields: readonly {
    field: string;
    numeric: boolean;
    operators: readonly string[];
  }[];
  logicalOperators: readonly Extract<
    RecognitionCondition,
    { children: unknown }
  >["operator"][];
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("expected array");
  return value.map((item) => normalizeBoundedText(item, "option", 64));
}

export function normalizeRecognitionEditor(
  payload: unknown,
  entry: RecognitionEntry,
): RecognitionEditorModel {
  const source = readRecord(payload, "recognition.editor");
  const object = readRecord(source.object, "recognition.editor.object");
  const id = object.id;
  if (
    typeof id !== "string" ||
    (entry.action === "create" ? id !== "" : !isRecognitionObjectId(id)) ||
    (entry.action !== "create" && entry.action !== "copy" && id !== entry.id)
  )
    throw new Error("recognition editor identity mismatch");
  const subjectDigest = source.subjectDigest;
  if (
    entry.action === "create"
      ? subjectDigest !== null
      : typeof subjectDigest !== "string" ||
        !/^[a-f0-9]{64}$/.test(subjectDigest)
  )
    throw new Error("invalid recognition subject digest");
  const fields = RECOGNITION_REFERENCES.map(([field]) => field);
  const catalogs = readRecord(
    source.referencesByField,
    "recognition.editor.catalogs",
  );
  const optionsFor = (field: ReferenceField): RecognitionReferenceOption[] => {
    const options = catalogs[field];
    if (!Array.isArray(options)) throw new Error("expected reference catalog");
    return options.map((raw) => {
      const item = readRecord(raw, field);
      return {
        id: normalizeIdentityText(item.id, field, 128),
        name: normalizeBoundedText(item.name, field, 1024),
        enabled: normalizeBoolean(item.enabled, field),
        ...(typeof item.rootPath === "string"
          ? { rootPath: item.rootPath }
          : {}),
      };
    });
  };
  const values = Object.fromEntries(
    fields.map((field) => [
      field,
      object[field] == null
        ? null
        : normalizeIdentityText(object[field], field, 128),
    ]),
  ) as Record<ReferenceField, string | null>;
  const refs =
    source.references === null
      ? null
      : readRecord(source.references, "recognition.editor.references");
  if (
    !Array.isArray(object.matches) ||
    !Array.isArray(source.conditionFields) ||
    (refs !== null && (!Array.isArray(refs.items) || refs.items.length > 32))
  )
    throw new Error("invalid recognition editor");
  return {
    active: authorityIdentity(readRecord(source.active, "recognition.active")),
    subjectDigest: subjectDigest as string | null,
    object: {
      id,
      name:
        id === ""
          ? ""
          : normalizeIdentityText(object.name, "recognition.name", 1024),
      description:
        object.description === undefined || object.description === ""
          ? ""
          : normalizeIdentityText(
              object.description,
              "recognition.description",
              2048,
            ),
      enabled: normalizeBoolean(object.enabled, "recognition.enabled"),
      matches: object.matches.map((raw) => {
        const item = readRecord(raw, "recognition.match");
        return {
          id: normalizeIdentityText(item.id, "recognition.match.id", 128),
          condition: normalizeRecognitionCondition(item.condition),
          priority: normalizeFiniteNumber(item.priority ?? 0, "priority"),
          score: normalizeFiniteNumber(item.score ?? 1, "score"),
          stopOnMatch:
            item.stopOnMatch === undefined
              ? false
              : normalizeBoolean(item.stopOnMatch, "stopOnMatch"),
          enabled:
            item.enabled === undefined
              ? true
              : normalizeBoolean(item.enabled, "enabled"),
        };
      }),
      ...values,
    },
    referencesByField: {
      metadataPolicy: optionsFor("metadataPolicy"),
      namingPolicy: optionsFor("namingPolicy"),
      classificationPolicy: optionsFor("classificationPolicy"),
      organizePolicy: optionsFor("organizePolicy"),
      mediaLibraryId: optionsFor("mediaLibraryId"),
    },
    references:
      refs === null
        ? []
        : (refs.items as unknown[]).map((raw) => {
            const item = readRecord(raw, "reference");
            return {
              section: normalizeBoundedText(item.section, "section", 64),
              id: normalizeIdentityText(item.id, "id", 128),
              label: normalizeBoundedText(item.label, "label", 128),
            };
          }),
    truncated: refs?.truncated === true,
    conditionFields: source.conditionFields.map((raw) => {
      const item = readRecord(raw, "condition field");
      return {
        field: normalizeBoundedText(item.field, "field", 64),
        numeric: normalizeBoolean(item.numeric, "numeric"),
        operators: strings(item.operators),
      };
    }),
    logicalOperators: strings(source.logicalOperators).map((item) =>
      normalizeEnum(item, "logic", ["and", "or", "not", "always"]),
    ),
  };
}

export type RecognitionReceipt =
  | { state: "COMMITTED"; revisionId: string }
  | {
      state: "NOT_COMMITTED";
      code: string;
      field?: string;
      conditionGroup?: number;
      reason?:
        | "missing_value"
        | "invalid_regex"
        | "unsafe_regex"
        | "empty_group"
        | "empty_subgroup"
        | "not_integer"
        | "too_long";
      maxLength?: number;
    }
  | { state: "UNRESOLVED" };

export function normalizeRecognitionReceipt(
  payload: unknown,
  id: string,
): RecognitionReceipt {
  const source = readRecord(payload, "recognition.receipt");
  if (source.submissionId !== id)
    throw new Error("recognition submission mismatch");
  if (source.state === "COMMITTED") {
    return {
      state: "COMMITTED",
      revisionId: normalizeBoundedText(source.revisionId, "revisionId", 128),
    };
  }
  if (source.state === "NOT_COMMITTED") {
    const failure = readRecord(source.failure, "recognition.refusal");
    const { conditionGroup, reason, maxLength } = failure;
    return {
      state: "NOT_COMMITTED",
      code: normalizeBoundedText(failure.code, "code", 128),
      ...(typeof failure.field === "string" && failure.field.length <= 64
        ? { field: failure.field }
        : {}),
      ...(typeof conditionGroup === "number" &&
      Number.isSafeInteger(conditionGroup) &&
      conditionGroup > 0
        ? { conditionGroup }
        : {}),
      ...(reason === "missing_value" ||
      reason === "invalid_regex" ||
      reason === "unsafe_regex" ||
      reason === "empty_group" ||
      reason === "empty_subgroup" ||
      reason === "not_integer" ||
      reason === "too_long"
        ? { reason }
        : {}),
      ...(typeof maxLength === "number" &&
      Number.isSafeInteger(maxLength) &&
      maxLength > 0
        ? { maxLength }
        : {}),
    };
  }
  return { state: "UNRESOLVED" };
}

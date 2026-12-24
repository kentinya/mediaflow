import { useEffect, useRef, useState } from "react";
import type { SystemStorage } from "../../entities/library/system-status";
import type {
  ResourceLibraryScanRule,
  ResourceLibraryStabilityPolicy,
  SaveMediaLibraryOptions,
  SaveResourceLibraryOptions,
} from "../../shared/api/library-configuration-api";
import { sameFormValue } from "../../shared/ui/form-values";
import { isSafeRelativePath } from "./library-relative-path";

interface LibraryDraft {
  readonly name: string;
  readonly libraryId: string;
  readonly storageId: string;
  readonly rootPath: string;
  readonly enabled: boolean;
  readonly includeRulesText: string;
  readonly excludeRulesText: string;
  readonly minimumAgeSeconds: string;
  readonly modifiedThresholdSeconds: string;
  readonly stableSizeDurationSeconds: string;
}

export type LibraryDraftInput =
  | {
      readonly kind: "media";
      readonly initial?: SaveMediaLibraryOptions;
      readonly onSave: (candidate: SaveMediaLibraryOptions) => void;
    }
  | {
      readonly kind: "resource";
      readonly initial?: SaveResourceLibraryOptions;
      readonly onSave: (candidate: SaveResourceLibraryOptions) => void;
    };

function libraryDraft(
  kind: LibraryDraftInput["kind"],
  initial: LibraryDraftInput["initial"],
  storageId: string,
): LibraryDraft {
  const media = initial && "mediaLibraryId" in initial ? initial : undefined;
  const resource =
    initial && "resourceLibraryId" in initial ? initial : undefined;
  const rulesText = (rules: SaveResourceLibraryOptions["includeRules"]) =>
    rules
      ?.map((rule) =>
        typeof rule === "string"
          ? rule
          : `${rule.kind ?? "glob"}:${rule.pattern}`,
      )
      .join("\n") ?? "";

  return {
    name: initial?.name ?? "",
    libraryId: media?.mediaLibraryId ?? resource?.resourceLibraryId ?? "",
    storageId: initial?.storageId ?? storageId,
    rootPath:
      media?.rootPath ??
      resource?.storagePath ??
      (kind === "media" ? "media" : "media/incoming"),
    enabled: initial?.enabled ?? true,
    includeRulesText: rulesText(resource?.includeRules),
    excludeRulesText: rulesText(resource?.excludeRules),
    minimumAgeSeconds: String(resource?.stability?.minimumAgeSeconds ?? 0),
    modifiedThresholdSeconds: String(
      resource?.stability?.modifiedThresholdSeconds ?? 0,
    ),
    stableSizeDurationSeconds: String(
      resource?.stability?.stableSizeDurationSeconds ?? 0,
    ),
  };
}

/**
 * Parse the operator's rule text into the exact backend rule shape.
 *
 * Each non-empty line is either a bare glob/path string or an explicit
 * `kind:pattern` object, matching the managed document vocabulary. Invalid
 * input is refused here rather than published as a weaker policy.
 */
function parseRules(
  text: string,
): readonly (string | ResourceLibraryScanRule)[] | null {
  const rules: (string | ResourceLibraryScanRule)[] = [];
  for (const line of text.split("\n")) {
    const value = line.trim();
    if (value === "") continue;
    const separator = value.indexOf(":");
    const kind = separator > 0 ? value.slice(0, separator) : "";
    const pattern = separator > 0 ? value.slice(separator + 1) : value;
    if (pattern === "") return null;
    rules.push(kind === "" ? pattern : { kind, pattern });
  }
  return rules;
}

function parseSeconds(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return 0;
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

export function useLibraryDraft(
  input: LibraryDraftInput,
  storages: readonly SystemStorage[],
) {
  const { kind, initial } = input;
  const libraryLabel = kind === "media" ? "媒体库" : "资源库";
  const firstStorageId = storages[0]?.id ?? "";
  const [baseline, setBaseline] = useState(() =>
    libraryDraft(kind, initial, firstStorageId),
  );
  const [draft, setDraft] = useState(baseline);
  const [step, setStep] = useState(1);
  const [validationError, setValidationError] = useState<string | null>(null);

  // The Edit projection seeds the already-open card once. An Add keeps its
  // typed values when the available Storage choices refresh.
  const seededProjectionRef = useRef(initial);
  useEffect(() => {
    if (initial === undefined || seededProjectionRef.current === initial)
      return;
    seededProjectionRef.current = initial;
    const seeded = libraryDraft(kind, initial, firstStorageId);
    setBaseline(seeded);
    setDraft(seeded);
    setValidationError(null);
    setStep(1);
  }, [kind, initial, firstStorageId]);

  const selectedStorageId = storages.some(
    (storage) => storage.id === draft.storageId,
  )
    ? draft.storageId
    : firstStorageId;
  const baselineStorageId =
    baseline.storageId !== "" ? baseline.storageId : firstStorageId;

  const isDirty = () =>
    !sameFormValue(
      { ...draft, storageId: selectedStorageId },
      { ...baseline, storageId: baselineStorageId },
    );

  const discard = () => {
    setDraft({ ...baseline, storageId: baselineStorageId });
    setValidationError(null);
    setStep(1);
  };

  const changeField = <Field extends keyof LibraryDraft>(
    field: Field,
    value: LibraryDraft[Field],
  ) => {
    setValidationError(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const validateBasics = (): boolean => {
    if (draft.name.trim() === "") {
      setValidationError(`请输入${libraryLabel}名称。`);
      return false;
    }
    if (
      draft.name.length > 120 ||
      draft.name.includes("\u0000") ||
      draft.name.includes("\r") ||
      draft.name.includes("\n")
    ) {
      setValidationError(
        `${libraryLabel}名称不能超过 120 个字符，且不能包含控制字符。`,
      );
      return false;
    }
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(draft.libraryId)) {
      setValidationError(
        `${libraryLabel} ID 仅支持小写字母、数字和连字符，长度为 1-64。`,
      );
      return false;
    }
    setValidationError(null);
    return true;
  };

  const validateStorage = (): boolean => {
    if (!storages.some((storage) => storage.id === selectedStorageId)) {
      setValidationError("请选择当前 Active 配置中的可用 Storage。");
      return false;
    }
    if (!isSafeRelativePath(draft.rootPath)) {
      setValidationError("根路径必须是 Storage 内安全的相对路径。");
      return false;
    }
    setValidationError(null);
    return true;
  };

  const goNext = () => {
    if (step === 1 && !validateBasics()) return;
    if (step === 2 && !validateStorage()) return;
    setValidationError(null);
    setStep((current) => Math.min(3, current + 1));
  };

  const goToStep = (target: number) => {
    if (target <= step) {
      setValidationError(null);
      setStep(target);
      return;
    }
    goNext();
  };

  const save = () => {
    if (!validateBasics() || !validateStorage()) return;
    const binding = {
      name: draft.name.trim(),
      enabled: draft.enabled,
      storageId: selectedStorageId,
    };
    const id = draft.libraryId.trim();
    const rootPath = draft.rootPath.trim();
    if (input.kind === "media") {
      input.onSave({ ...binding, mediaLibraryId: id, rootPath });
      return;
    }
    const resource = input.initial;
    const includeRules = parseRules(draft.includeRulesText);
    const excludeRules = parseRules(draft.excludeRulesText);
    const minimumAge = parseSeconds(draft.minimumAgeSeconds);
    const modifiedThreshold = parseSeconds(draft.modifiedThresholdSeconds);
    const stableSize = parseSeconds(draft.stableSizeDurationSeconds);
    if (
      includeRules === null ||
      excludeRules === null ||
      minimumAge === null ||
      modifiedThreshold === null ||
      stableSize === null
    ) {
      setValidationError(
        "整理规则或稳定性设置格式无效：规则每行一条（可用 kind:pattern），稳定性必须是非负整数秒。",
      );
      return;
    }
    setValidationError(null);
    const candidate: {
      resourceLibraryId: string;
      name: string;
      enabled: boolean;
      storageId: string;
      storagePath: string;
      includeRules?: readonly (string | ResourceLibraryScanRule)[];
      excludeRules?: readonly (string | ResourceLibraryScanRule)[];
      stability?: ResourceLibraryStabilityPolicy;
    } = {
      ...binding,
      resourceLibraryId: id,
      storagePath: rootPath,
    };
    // Only publish policy the operator actually supplied or edited, so an
    // untouched field preserves the exact admitted value.
    const policyEdited =
      includeRules.length > 0 ||
      excludeRules.length > 0 ||
      minimumAge > 0 ||
      modifiedThreshold > 0 ||
      stableSize > 0 ||
      resource?.includeRules !== undefined ||
      resource?.excludeRules !== undefined ||
      resource?.stability !== undefined;
    if (policyEdited) {
      if (includeRules.length > 0) candidate.includeRules = includeRules;
      if (excludeRules.length > 0) candidate.excludeRules = excludeRules;
      candidate.stability = {
        minimumAgeSeconds: minimumAge,
        modifiedThresholdSeconds: modifiedThreshold,
        stableSizeDurationSeconds: stableSize,
      };
    }
    input.onSave(candidate);
  };

  const selectedStorage = storages.find(
    (storage) => storage.id === selectedStorageId,
  );
  const selectedStorageName =
    selectedStorage?.name ??
    (selectedStorageId === "" ? "未选择" : selectedStorageId);

  return {
    draft,
    step,
    validationError,
    selectedStorageId,
    selectedStorageName,
    isDirty,
    discard,
    changeField,
    goNext,
    goToStep,
    save,
  };
}

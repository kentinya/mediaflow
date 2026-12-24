import { useEffect, useRef, useState } from "react";
import type { SystemStorage } from "../../entities/library/system-status";
import type { SaveMediaLibraryOptions } from "../../shared/api/library-configuration-api";
import { sameFormValue } from "../../shared/ui/form-values";
import { isSafeRelativePath } from "./library-relative-path";

function mediaLibraryDraft(
  initial: SaveMediaLibraryOptions | undefined,
  storageId: string,
): SaveMediaLibraryOptions {
  return {
    name: initial?.name ?? "",
    mediaLibraryId: initial?.mediaLibraryId ?? "",
    storageId: initial?.storageId ?? storageId,
    rootPath: initial?.rootPath ?? "media",
    enabled: initial?.enabled ?? true,
  };
}

export function useMediaLibraryDraft(
  initial: SaveMediaLibraryOptions | undefined,
  storages: readonly SystemStorage[],
  onSave: (candidate: SaveMediaLibraryOptions) => void,
) {
  const [baseline, setBaseline] = useState(() =>
    mediaLibraryDraft(initial, storages[0]?.id ?? ""),
  );
  const [draft, setDraft] = useState(baseline);
  const [step, setStep] = useState(1);
  const [validationError, setValidationError] = useState<string | null>(null);

  const seededProjectionRef = useRef(initial);
  useEffect(() => {
    if (initial === undefined || seededProjectionRef.current === initial)
      return;
    seededProjectionRef.current = initial;
    const seeded = mediaLibraryDraft(initial, "");
    setBaseline(seeded);
    setDraft(seeded);
    setValidationError(null);
    setStep(1);
  }, [initial]);

  const selectedStorageId = storages.some(
    (storage) => storage.id === draft.storageId,
  )
    ? draft.storageId
    : (storages[0]?.id ?? "");
  const baselineStorageId =
    baseline.storageId !== "" ? baseline.storageId : (storages[0]?.id ?? "");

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

  const changeField = <Field extends keyof SaveMediaLibraryOptions>(
    field: Field,
    value: SaveMediaLibraryOptions[Field],
  ) => {
    setValidationError(null);
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const validateBasics = (): boolean => {
    if (draft.name.trim() === "") {
      setValidationError("请输入媒体库名称。");
      return false;
    }
    if (
      draft.name.length > 120 ||
      draft.name.includes("\u0000") ||
      draft.name.includes("\r") ||
      draft.name.includes("\n")
    ) {
      setValidationError("媒体库名称不能超过 120 个字符，且不能包含控制字符。");
      return false;
    }
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(draft.mediaLibraryId)) {
      setValidationError(
        "媒体库 ID 仅支持小写字母、数字和连字符，长度为 1-64。",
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
    onSave({
      mediaLibraryId: draft.mediaLibraryId.trim(),
      name: draft.name.trim(),
      enabled: draft.enabled,
      storageId: selectedStorageId,
      rootPath: draft.rootPath.trim(),
    });
  };

  return {
    draft,
    step,
    validationError,
    selectedStorageId,
    isDirty,
    discard,
    changeField,
    goNext,
    goToStep,
    save,
  };
}

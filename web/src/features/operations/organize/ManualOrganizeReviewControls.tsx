import type {
  OrganizeAllowedMetadataIdentityModel,
  OrganizeRecognitionOptionModel,
} from "../../../entities/operations/organize";
import { Button } from "../../../shared/ui/Button";
import { mediaTypeLabel, metadataKey } from "./manual-organize-review-text";

interface ManualOrganizeCorrectionProps {
  readonly filename: string;
  readonly open: boolean;
  readonly draftDirty: boolean;
  readonly inputDisabled: boolean;
  readonly recognition: {
    readonly value: string;
    readonly options: readonly OrganizeRecognitionOptionModel[];
    readonly mappingComplete: boolean;
    readonly onChange: (value: string) => void;
  };
  readonly metadata: {
    readonly value: string;
    readonly options: readonly OrganizeAllowedMetadataIdentityModel[];
    readonly onChange: (value: string) => void;
  };
  readonly actions?: {
    readonly analysisPhase: "reading" | "awaiting" | "unreadable" | undefined;
    readonly saveDisabled: boolean;
    readonly saving: boolean;
    readonly onSave: () => void;
    readonly onRead: () => void;
  };
}

export function ManualOrganizeCorrection({
  filename,
  open,
  draftDirty,
  inputDisabled,
  recognition,
  metadata,
  actions,
}: ManualOrganizeCorrectionProps) {
  return (
    <details
      className="mf-organize-correction mf-organize-decision"
      open={open}
    >
      <summary className="mf-organize-correction-summary">
        修正识别或作品
        {draftDirty ? "（有未保存输入）" : ""}
      </summary>
      <div className="mf-organize-decision-fields">
        <label className="mf-organize-decision-field">
          <span className="mf-organize-decision-label">识别类型</span>
          <select
            aria-label={`识别类型 ${filename}`}
            value={recognition.value}
            disabled={inputDisabled}
            onChange={(event) => recognition.onChange(event.target.value)}
          >
            <option value="">选择识别类型</option>
            {recognition.options.map((value) => (
              <option key={value.id} value={value.id}>
                {value.name ?? value.id}
              </option>
            ))}
          </select>
        </label>
        {metadata.options.length > 0 ? (
          <label className="mf-organize-decision-field">
            <span className="mf-organize-decision-label">作品身份</span>
            <select
              aria-label={`元数据身份 ${filename}`}
              value={metadata.value}
              disabled={inputDisabled}
              onChange={(event) => metadata.onChange(event.target.value)}
            >
              <option value="">选择已固定身份</option>
              {metadata.options.map((value) => (
                <option key={metadataKey(value)} value={metadataKey(value)}>
                  {value.title ?? value.providerId}
                  {value.year !== null ? ` (${value.year})` : ""} ·{" "}
                  {mediaTypeLabel(value.mediaType)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      {metadata.options.length === 0 ? (
        <p className="mf-organize-section-note">
          本文件当前没有可供选择的识别类型修正。
        </p>
      ) : null}
      {recognition.value !== "" && !recognition.mappingComplete ? (
        <p className="mf-organize-section-note" role="status">
          当前固定配置中该识别类型缺少完整策略映射,不能保存;不能单独修改下游策略。
        </p>
      ) : null}
      <p className="mf-organize-decision-hint">
        翻页不会自动保存。保存只记录当前文件的选择并重新运行零变更分析，不会执行整理。
      </p>
      {actions !== undefined ? (
        <div className="mf-actions">
          <Button
            type="button"
            disabled={actions.saveDisabled}
            aria-busy={actions.saving || undefined}
            onClick={actions.onSave}
          >
            {actions.analysisPhase === "reading"
              ? "正在核对分析结果…"
              : actions.analysisPhase === "awaiting"
                ? "等待新的零变更方案…"
                : actions.analysisPhase === "unreadable"
                  ? "分析结果待核对"
                  : "保存并重新分析"}
          </Button>
          {actions.analysisPhase === "unreadable" ? (
            <Button
              type="button"
              variant="secondary"
              disabled={actions.saving}
              onClick={actions.onRead}
            >
              重新读取分析状态
            </Button>
          ) : null}
        </div>
      ) : null}
    </details>
  );
}

export function ManualOrganizeInclusion({
  filename,
  included,
  disabled,
  unavailableReason,
  onChange,
}: {
  readonly filename: string;
  readonly included: boolean;
  readonly disabled: boolean;
  readonly unavailableReason: string | null;
  readonly onChange: (included: boolean) => void;
}) {
  return (
    <div className="mf-organize-selection">
      <label>
        <input
          type="checkbox"
          aria-label={`纳入 ${filename}`}
          checked={included}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />{" "}
        纳入本次整理
      </label>
      {unavailableReason !== null ? (
        <p className="mf-organize-section-note" role="status">
          {unavailableReason}
        </p>
      ) : null}
    </div>
  );
}

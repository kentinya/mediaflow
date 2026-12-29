import { useId } from "react";
import { classificationPathIssue } from "../../entities/rules/rules-form";
import { Icon } from "../../shared/ui/Icons";
import {
  CATALOG_MATCH_LABEL,
  classificationModeLabel,
  relativePathText,
} from "./classification-rule-draft";

export function ClassificationArchiveFields({
  result,
  disabled,
  error,
  changeMode,
  changePath,
}: {
  readonly result: Readonly<Record<string, unknown>>;
  readonly disabled: boolean;
  readonly error?: string;
  readonly changeMode: (grouped: boolean) => void;
  readonly changePath: (path: string) => void;
}) {
  const id = useId();
  const grouped = result.groupByCatalogPrefix === true;
  const path = relativePathText(result);
  const pathIssue = classificationPathIssue(result.path, grouped);
  const previewPath = (prefix: string) =>
    [path, prefix].filter(Boolean).join("/") + "/";
  return (
    <div className="mf-classification-archive">
      <fieldset className="mf-classification-modes" disabled={disabled}>
        <legend className="mf-rules-subhead">归档方式</legend>
        {[false, true].map((option) => {
          const title = classificationModeLabel(option);
          const description = `${id}-${option ? "numbered" : "fixed"}`;
          return (
            <label className="mf-classification-mode" key={title}>
              <span className="mf-classification-mode-icon" aria-hidden="true">
                {option ? "#" : <Icon name="folder" />}
              </span>
              <span>
                <strong>{title}</strong>
                <span
                  className="mf-classification-mode-description"
                  id={description}
                >
                  {option
                    ? "相同番号前缀放进同一个目录"
                    : "匹配的文件放进同一个目录"}
                </span>
              </span>
              <input
                type="radio"
                name={`${id}-mode`}
                aria-label={title}
                aria-describedby={description}
                checked={grouped === option}
                onChange={() => changeMode(option)}
              />
            </label>
          );
        })}
      </fieldset>

      <div className="mf-classification-archive-settings">
        <div className="mf-rules-rule-grid">
          <h4 className="mf-rules-subhead">归档设置</h4>
          <div className="mf-classification-match mf-rules-field-full">
            <span>匹配对象</span>
            <p>
              {grouped ? CATALOG_MATCH_LABEL : "进入此策略的文件"}
              {grouped && (
                <span className="mf-classification-badge">自动匹配</span>
              )}
            </p>
          </div>
          <label className="mf-rules-field-full" htmlFor={id}>
            <span>
              {grouped ? "上级目录" : "相对路径"}
              {grouped && (
                <span className="mf-classification-optional" aria-hidden="true">
                  （可选）
                </span>
              )}
            </span>
            <input
              id={id}
              value={path}
              placeholder={grouped ? "例如 JAV" : undefined}
              disabled={disabled}
              aria-invalid={error ? true : undefined}
              aria-describedby={
                error ? `${id}-error` : grouped ? `${id}-hint` : undefined
              }
              onChange={(event) => changePath(event.target.value)}
            />
          </label>
          {error ? (
            <p
              className="mf-rules-field-error mf-rules-field-full"
              id={`${id}-error`}
            >
              {error}
            </p>
          ) : grouped ? (
            <p
              className="mf-rules-field-hint mf-rules-field-full"
              id={`${id}-hint`}
            >
              留空时，直接在媒体库根目录下分组。
            </p>
          ) : null}
        </div>
        <section className="mf-classification-preview" aria-label="归档预览">
          <div className="mf-classification-preview-title">
            <strong>归档预览</strong>
            <span className="mf-classification-badge">示例</span>
          </div>
          {pathIssue ? (
            <p>填写有效目录后显示示例。</p>
          ) : grouped ? (
            <ul>
              <li>
                <strong>
                  <Icon name="folder" />
                  <code>{previewPath("ABC")}</code>
                </strong>
                <span>ABC-123、ABC-456</span>
              </li>
              <li>
                <strong>
                  <Icon name="folder" />
                  <code>{previewPath("FC2")}</code>
                </strong>
                <span>FC2-PPV-1234567</span>
              </li>
            </ul>
          ) : (
            <strong>
              <Icon name="folder" />
              <code>{previewPath("")}</code>
            </strong>
          )}
          <p>
            {grouped
              ? "没有有效番号的文件不匹配这条规则。"
              : "固定目录不按番号前缀分组。"}
          </p>
        </section>
      </div>
    </div>
  );
}

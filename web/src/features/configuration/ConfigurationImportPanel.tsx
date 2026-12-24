import { useRef } from "react";
import { Icon } from "../../shared/ui/Icons";
import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { SettingsJsonTextarea } from "./SettingsJsonTextarea";
import type { BusyState } from "./use-configuration-publication";
import type {
  ConfigurationImportDraft,
  useConfigurationImport,
} from "./use-configuration-import";

export function ConfigurationImportPanel({
  draft,
  canImport,
  activeHealthy,
  statusFailed,
  awaitingVerification,
  busy,
  applyConfigurationImport,
}: {
  readonly draft: ConfigurationImportDraft;
  readonly canImport: boolean;
  readonly activeHealthy: boolean;
  readonly statusFailed: boolean;
  readonly awaitingVerification: boolean;
  readonly busy: BusyState | null;
  readonly applyConfigurationImport: () => Promise<void>;
}) {
  const {
    importMode,
    changeImportMode,
    importFile,
    selectImportFile,
    removeImportFile,
    importError,
    jsonImportNeedsReview,
    jsonImportConfirmation,
    jsonImportReview,
    jsonImportMatchesActive,
  } = draft;
  const importFileInput = useRef<HTMLInputElement>(null);
  const chooseImportFileButton = useRef<HTMLButtonElement>(null);

  return (
    <section
      className="mf-panel mf-settings-import"
      aria-labelledby="settings-import-title"
    >
      <h2 id="settings-import-title">导入配置</h2>
      {!canImport ? (
        <p className="mf-settings-readonly">
          当前账号没有管理并激活配置的权限，不能导入配置。
        </p>
      ) : (
        <>
          <div
            className="mf-settings-import-modes"
            role="group"
            aria-label="导入配置种类"
          >
            <button
              type="button"
              aria-pressed={importMode === "json"}
              onClick={() => changeImportMode("json")}
            >
              完整配置 JSON
            </button>
            <button
              type="button"
              aria-pressed={importMode === "package"}
              disabled={!activeHealthy || statusFailed}
              onClick={() => changeImportMode("package")}
            >
              脱敏配置包
            </button>
          </div>
          <div className="mf-settings-import-file">
            <div className="mf-settings-import-file-info">
              <Icon name="file" />
              <div>
                <p className="mf-settings-import-filename">
                  {importFile?.name ?? "未选择文件"}
                </p>
                <p className="mf-settings-group-note">
                  {importMode === "json"
                    ? "导入完整 JSON 会替换整份配置。"
                    : "使用从配置工具下载的完整配置包。"}
                </p>
              </div>
            </div>
            <div className="mf-settings-import-file-actions">
              <Button
                ref={chooseImportFileButton}
                type="button"
                variant="secondary"
                disabled={busy !== null || awaitingVerification}
                onClick={() => importFileInput.current?.click()}
              >
                {importFile === null ? "选择 JSON 文件" : "重新选择文件"}
              </Button>
              <input
                ref={importFileInput}
                type="file"
                aria-label={
                  importMode === "json" ? "导入完整配置 JSON" : "导入脱敏配置包"
                }
                accept=".json,application/json"
                disabled={busy !== null || awaitingVerification}
                hidden
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file !== undefined) void selectImportFile(file);
                }}
              />
              {importFile !== null && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy !== null || awaitingVerification}
                  onClick={() => {
                    chooseImportFileButton.current?.focus();
                    removeImportFile();
                  }}
                >
                  移除文件
                </Button>
              )}
            </div>
          </div>
          {importFile?.state === "failed" && (
            <p className="mf-settings-field-error" role="alert">
              无法读取文件，请重新选择。
            </p>
          )}
          {importError !== null && (
            <p className="mf-settings-field-error" role="alert">
              {importError}
            </p>
          )}
          {importMode === "json" &&
            jsonImportNeedsReview &&
            !awaitingVerification &&
            busy === null && (
              <p className="mf-settings-group-note" role="status">
                {jsonImportConfirmation !== null
                  ? `生效配置已更新。本次将整份覆盖配置序号 ${jsonImportConfirmation.expectedActiveVersion}，不会合并。可在「配置内容」查看当前 JSON。`
                  : jsonImportReview === "read" ||
                      statusFailed ||
                      !activeHealthy
                    ? "未能读取可用的生效配置，请重新读取。"
                    : "生效配置已更新，请先读取当前配置。"}
              </p>
            )}
          <div className="mf-settings-import-footer">
            <Button
              type="button"
              disabled={
                busy !== null ||
                awaitingVerification ||
                importFile?.state !== "ready" ||
                (importMode === "json" &&
                  !jsonImportNeedsReview &&
                  !jsonImportMatchesActive)
              }
              onClick={() => void applyConfigurationImport()}
            >
              {busy?.kind === "import"
                ? "正在核对并发布…"
                : busy?.kind === "read-import"
                  ? "正在读取当前配置…"
                  : importMode === "json" &&
                      jsonImportNeedsReview &&
                      !awaitingVerification
                    ? jsonImportConfirmation === null
                      ? "读取当前配置"
                      : "确认整份覆盖并发布"
                    : "核对并应用"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export function ConfigurationReplacementPanel({
  showManage,
  awaitingVerification,
  busy,
  commands,
}: {
  readonly showManage: boolean;
  readonly awaitingVerification: boolean;
  readonly busy: BusyState | null;
  readonly commands: Pick<
    ReturnType<typeof useConfigurationImport>,
    | "replacementText"
    | "replacementError"
    | "setReplacementText"
    | "applyReplacement"
  >;
}) {
  const {
    replacementText,
    replacementError,
    setReplacementText,
    applyReplacement,
  } = commands;
  return (
    <StatusBanner variant="error" title="生效配置需要恢复">
      <p>
        {showManage ? "请粘贴一份完整配置来恢复。" : "请联系管理员恢复配置。"}
      </p>
      {showManage && (
        <div className="mf-settings-replacement">
          <label htmlFor="settings-replacement">完整配置 JSON</label>
          <SettingsJsonTextarea
            id="settings-replacement"
            className="mf-settings-json"
            aria-label="完整配置 JSON"
            rows={12}
            spellCheck={false}
            value={replacementText}
            disabled={busy !== null || awaitingVerification}
            onChange={(event) => setReplacementText(event.target.value)}
          />
          {replacementError !== null && (
            <p className="mf-settings-field-error" role="alert">
              {replacementError}
            </p>
          )}
          <div className="mf-actions">
            <Button
              type="button"
              disabled={
                busy !== null ||
                awaitingVerification ||
                replacementText.trim() === ""
              }
              onClick={() => void applyReplacement()}
            >
              {busy !== null ? "正在发布…" : "应用完整替换"}
            </Button>
          </div>
        </div>
      )}
    </StatusBanner>
  );
}

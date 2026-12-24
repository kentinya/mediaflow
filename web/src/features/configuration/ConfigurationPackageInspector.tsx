import { useState } from "react";
import { exportConfigurationPackage } from "../../shared/api/configuration-api";
import { Button } from "../../shared/ui/Button";
import { downloadJsonText } from "../../shared/ui/json-download";
import {
  SETTINGS_READ_FAILURE,
  emptyView,
  text,
  type RevisionView,
} from "./configuration-revision-view";
import { SettingsJsonTextarea } from "./SettingsJsonTextarea";
import type {
  BusyState,
  ConfigurationPublication,
} from "./use-configuration-publication";
import type { ConfigurationRevision } from "./use-configuration-revision";

export function useConfigurationPackage(
  token: string | null,
  revision: Pick<
    ConfigurationRevision,
    "selectedView" | "selectedSequence" | "epochRef" | "updateViews"
  >,
  publication: Pick<
    ConfigurationPublication,
    "busy" | "setBusy" | "setNotice" | "setReadNotice" | "writeFailure"
  >,
) {
  const { selectedView, selectedSequence, epochRef, updateViews } = revision;
  const { busy, setBusy, setNotice, setReadNotice, writeFailure } = publication;
  const [showInspector, setShowInspector] = useState(false);

  const exportPackage = async () => {
    if (selectedView === null || busy !== null) return;
    const revisionId = selectedView.revisionId;
    const epoch = epochRef.current[revisionId] ?? 0;
    updateViews((previous) => ({
      ...previous,
      [revisionId]: {
        ...(previous[revisionId] ?? emptyView(revisionId)),
        packageState: "loading",
        packageError: null,
      },
    }));
    setBusy({ kind: "export", revisionId });
    setNotice(null);
    setReadNotice(null);
    try {
      const packageJson = await exportConfigurationPackage(token, revisionId);
      const value = JSON.parse(packageJson) as Record<string, unknown>;
      if ((epochRef.current[revisionId] ?? 0) !== epoch) return;
      const packageKind = text(
        value.packageKind,
        text(value.kind, "配置文件包"),
      );
      updateViews((previous) => {
        const current = previous[revisionId] ?? emptyView(revisionId);
        return {
          ...previous,
          [revisionId]: {
            ...current,
            packageState: "ready",
            packageJson,
            packageKind,
            packageError: null,
          },
        };
      });
      // The complete package leaves through the file download the operator
      // asked for; the page itself only ever shows system configuration
      // fields, so rules never appear as an on-page preview.
      downloadJsonText(
        `mediaflow-configuration-${revisionId}.json`,
        packageJson,
      );
      setShowInspector(false);
      setNotice({
        tone: "success",
        title: "已下载完整配置包",
        text: `配置包来源：生效配置（配置序号 ${
          selectedSequence ?? "未知"
        }）；规则数据完整随包，未改变任何配置。`,
      });
    } catch (error) {
      if ((epochRef.current[revisionId] ?? 0) === epoch) {
        updateViews((previous) => {
          const current = previous[revisionId] ?? emptyView(revisionId);
          return {
            ...previous,
            [revisionId]: {
              ...current,
              packageState: "error",
              packageJson: null,
              packageError: "配置包导出失败；没有使用旧内容替代。",
            },
          };
        });
      }
      writeFailure(error, "export");
    } finally {
      setBusy(null);
    }
  };
  const toggleInspector = () => setShowInspector((value) => !value);

  return { showInspector, toggleInspector, exportPackage };
}

export function ConfigurationPackageInspector({
  selectedView,
  selectedSequence,
  busy,
  controls,
}: {
  readonly selectedView: RevisionView;
  readonly selectedSequence: number | null;
  readonly busy: BusyState | null;
  readonly controls: ReturnType<typeof useConfigurationPackage>;
}) {
  const { showInspector, toggleInspector, exportPackage } = controls;
  // The on-page preview is the system-settings projection the API already
  // returns. It never reconstructs or borrows the complete configuration
  // document, so rule objects cannot appear here.
  const systemSettingsJson =
    selectedView?.settings === null || selectedView?.settings === undefined
      ? ""
      : JSON.stringify(
          {
            revisionId: selectedView.revisionId,
            revisionVersion: selectedView.revisionVersion,
            revisionDigest: selectedView.digest,
            sections: selectedView.settings.sections,
            settings: selectedView.settings.settings,
          },
          null,
          2,
        );
  return (
    <section className="mf-panel mf-settings-inspector" aria-label="配置内容">
      <header className="mf-settings-inspector-head">
        <div>
          <h3>配置内容</h3>
          <p>本页只显示系统配置字段；完整配置包请下载，规则数据随包保留。</p>
        </div>
        <div className="mf-actions">
          <Button
            type="button"
            variant="secondary"
            disabled={busy !== null}
            onClick={toggleInspector}
          >
            {showInspector ? "收起配置内容" : "配置 JSON"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy !== null || selectedView.settingsState !== "ready"}
            onClick={() => void exportPackage()}
          >
            {busy?.kind === "export" ? "导出中…" : "下载完整配置包"}
          </Button>
        </div>
      </header>
      {selectedView.packageState === "error" ? (
        <p className="mf-settings-read-error" role="alert">
          {selectedView.packageError ?? "配置包导出失败；没有使用旧内容替代。"}
          请重新点击「下载完整配置包」。
        </p>
      ) : selectedView.packageState === "ready" &&
        selectedView.packageJson !== null ? (
        <p className="mf-settings-source" role="status">
          已下载完整配置包
          {selectedView.packageKind !== null
            ? `（${selectedView.packageKind}）`
            : ""}
          ，来源：生效配置（配置序号 {selectedSequence ?? "未知"}
          ）。规则数据完整随包往返。
        </p>
      ) : null}
      {showInspector && (
        <>
          <p className="mf-settings-source">
            内容：系统配置字段 · 来源：生效配置（配置序号{" "}
            {selectedSequence ?? "未知"}）
          </p>
          {selectedView.settingsState === "loading" ? (
            <p className="mf-settings-loading" role="status">
              正在读取系统配置字段…
            </p>
          ) : selectedView.settingsState === "error" ? (
            <p className="mf-settings-read-error" role="alert">
              {selectedView.readError ?? SETTINGS_READ_FAILURE}
            </p>
          ) : (
            <SettingsJsonTextarea
              className="mf-settings-json"
              aria-label="系统配置 JSON"
              readOnly
              value={systemSettingsJson}
              rows={16}
            />
          )}
        </>
      )}
    </section>
  );
}

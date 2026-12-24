import { Button } from "../../shared/ui/Button";
import { StatusBanner } from "../../shared/ui/StatusBanner";
import { SETTINGS_READ_FAILURE } from "./configuration-revision-view";
import { fieldChanged, groupChanged } from "./configuration-settings";
import type { BusyState } from "./use-configuration-publication";
import type { ConfigurationRevision } from "./use-configuration-revision";
import type { SettingsGroupEditor } from "./use-settings-group-editor";

export function SettingsGeneralPanel({
  active,
  revision,
  editor,
  showManage,
  busy,
}: {
  readonly active: boolean;
  readonly revision: Pick<
    ConfigurationRevision,
    | "selectedView"
    | "groups"
    | "values"
    | "baseline"
    | "form"
    | "setActiveGroup"
  >;
  readonly editor: SettingsGroupEditor;
  readonly showManage: boolean;
  readonly busy: BusyState | null;
}) {
  const { selectedView, groups, values, baseline, form, setActiveGroup } =
    revision;
  const {
    fieldErrors,
    inputsLocked,
    canWrite,
    effectiveGroupId,
    startGroup,
    changeField,
    saveGroup,
    discardGroup,
  } = editor;

  return (
    <div id="settings-section-general" hidden={!active}>
      {selectedView === null ? (
        <StatusBanner variant="info" title="配置不可编辑">
          <p>请查看上方的配置状态和恢复说明。</p>
        </StatusBanner>
      ) : (
        <section
          className="mf-panel mf-settings-groups"
          aria-label="高级设置字段"
        >
          {selectedView.settingsState === "error" ? (
            <StatusBanner variant="error" title="系统设置读取失败">
              <p>{selectedView.readError ?? SETTINGS_READ_FAILURE}</p>
            </StatusBanner>
          ) : selectedView.settingsState === "loading" ? (
            <p className="mf-settings-loading" role="status">
              正在读取允许的设置字段…
            </p>
          ) : groups.length === 0 ? (
            <p className="mf-settings-loading" role="status">
              后端没有提供可编辑的设置字段；这里不会生成默认值。
            </p>
          ) : (
            <>
              {selectedView.detailState === "error" && (
                <StatusBanner variant="warning" title="修订状态未知">
                  <p>
                    配置 JSON
                    读取失败，因此当前生效内容无法确认；请刷新后再应用更改。
                  </p>
                </StatusBanner>
              )}
              <div
                className="mf-settings-group-tabs"
                role="group"
                aria-label="设置分组"
              >
                {groups.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    className="mf-settings-group-tab"
                    aria-pressed={group.id === effectiveGroupId}
                    onClick={() => setActiveGroup(group.id)}
                  >
                    {group.title}
                    {groupChanged(group, values, baseline) && (
                      <span className="mf-settings-dirty-dot" />
                    )}
                  </button>
                ))}
              </div>
              {startGroup !== null && (
                <div
                  className="mf-settings-group"
                  role="group"
                  aria-label={`${startGroup.title}设置`}
                >
                  <div className="mf-settings-field-grid">
                    {startGroup.fields.map((field) => {
                      const fieldError =
                        fieldErrors[startGroup.id]?.[field.path];
                      const inputId = `settings-field-${field.path.replaceAll(
                        ".",
                        "-",
                      )}`;
                      const value = values[field.path] ?? "";
                      const changed = fieldChanged(field, value, baseline);
                      const editBaseline = form?.initial[field.path];
                      const remoteChanged =
                        form !== undefined &&
                        editBaseline !== undefined &&
                        editBaseline !== (baseline[field.path] ?? "");
                      const fieldBoundary =
                        field.boundary === "restart_required"
                          ? "重启后生效"
                          : null;
                      const rangeHelp =
                        field.minimum !== null && field.maximum !== null
                          ? `允许范围 ${field.minimum}–${field.maximum}`
                          : field.positive
                            ? "必须是有限正数"
                            : null;
                      return (
                        <div
                          className={`mf-settings-field${
                            changed ? " mf-settings-field-changed" : ""
                          }${remoteChanged ? " mf-settings-field-remote" : ""}`}
                          key={field.path}
                        >
                          <label htmlFor={inputId}>
                            <span>{field.label}</span>
                            {field.required && (
                              <span className="mf-settings-required">必填</span>
                            )}
                          </label>
                          {remoteChanged && (
                            <p
                              className="mf-settings-remote-change"
                              role="status"
                            >
                              其他会话已修改此字段；编辑基线仍为{" "}
                              {editBaseline === "" ? "未配置" : editBaseline}
                              ，当前生效值为{" "}
                              {(baseline[field.path] ?? "") === ""
                                ? "未配置"
                                : baseline[field.path]}
                              {changed ? "，你的输入已保留。" : "。"}
                            </p>
                          )}
                          <div className="mf-settings-control">
                            {field.valueType === "boolean" ? (
                              <select
                                id={inputId}
                                value={value}
                                disabled={!showManage || inputsLocked}
                                onChange={(event) =>
                                  changeField(
                                    startGroup,
                                    field,
                                    event.target.value,
                                  )
                                }
                              >
                                <option value="true">开启</option>
                                <option value="false">关闭</option>
                                {value === "unset" && (
                                  <option value="unset">未配置</option>
                                )}
                              </select>
                            ) : field.valueType === "enum" ? (
                              <select
                                id={inputId}
                                value={value}
                                disabled={!showManage || inputsLocked}
                                onChange={(event) =>
                                  changeField(
                                    startGroup,
                                    field,
                                    event.target.value,
                                  )
                                }
                              >
                                {field.options.map((option) => (
                                  <option
                                    key={option.value}
                                    value={option.value}
                                  >
                                    {option.label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                id={inputId}
                                type="text"
                                inputMode={
                                  field.valueType === "integer" ||
                                  field.valueType === "number"
                                    ? "decimal"
                                    : "text"
                                }
                                spellCheck={false}
                                autoComplete="off"
                                value={value}
                                placeholder={
                                  field.rawValue === null ||
                                  field.rawValue === undefined
                                    ? "未配置（留空不提交）"
                                    : undefined
                                }
                                disabled={!showManage || inputsLocked}
                                aria-invalid={
                                  fieldError !== undefined ? true : undefined
                                }
                                onChange={(event) =>
                                  changeField(
                                    startGroup,
                                    field,
                                    event.target.value,
                                  )
                                }
                              />
                            )}
                            {field.unit !== null &&
                              field.valueType !== "boolean" && (
                                <span className="mf-settings-unit">
                                  {field.unit}
                                </span>
                              )}
                          </div>
                          {(fieldBoundary !== null || rangeHelp !== null) && (
                            <p className="mf-settings-field-help">
                              {fieldBoundary !== null && (
                                <span>{fieldBoundary}</span>
                              )}
                              {fieldBoundary !== null &&
                                rangeHelp !== null &&
                                " · "}
                              {rangeHelp}
                            </p>
                          )}
                          {fieldError !== undefined && (
                            <p className="mf-settings-field-error" role="alert">
                              {fieldError}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="mf-settings-group-actions">
                    {showManage && (
                      <>
                        <Button
                          type="button"
                          disabled={
                            !canWrite ||
                            !groupChanged(startGroup, values, baseline)
                          }
                          onClick={() => void saveGroup(startGroup)}
                        >
                          {busy?.kind === "save" &&
                          busy.groupId === startGroup.id
                            ? "保存中…"
                            : "应用更改"}
                        </Button>
                        {groupChanged(startGroup, values, baseline) && (
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={busy !== null}
                            onClick={() => discardGroup(startGroup)}
                          >
                            放弃本组修改
                          </Button>
                        )}
                      </>
                    )}
                    <span className="mf-dashboard-meta">
                      {groupChanged(startGroup, values, baseline)
                        ? "本组有未保存修改；保存只提交这些字段。"
                        : "本组与最新读取一致。"}
                    </span>
                  </div>
                  {!showManage && (
                    <p className="mf-settings-readonly">
                      当前账号没有管理配置的权限，只能查看。
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}

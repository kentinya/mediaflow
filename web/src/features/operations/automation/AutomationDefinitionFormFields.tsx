/**
 * The shared Automation definition form card (V2-AUTO-014).
 *
 * Creation and saved-definition editing render exactly these fields, this
 * validation display, the bounded directory browser, the backend upcoming-time
 * preview and the explicit enablement choice. There is no second form model or
 * validator: both entries own an `AutomationCreateForm`, initialize it once
 * (create) or backfill it exactly (edit), and receive every change through one
 * `onPatch` callback. The component starts no work and mutates nothing; the
 * backend command remains the only publication path.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAuthToken } from "../../../shared/api/auth-context";
import { previewAutomationSchedule } from "../../../shared/api/automation-api";
import type { AutomationDefinitionFormAuthorityModel } from "../../../entities/operations/automation-lifecycle";
import { Button } from "../../../shared/ui/Button";
import { AutomationSourceDirectoryCard } from "./AutomationSourceDirectoryCard";
import {
  prefersReducedMotion,
  useAutomationCardLayer,
} from "./automation-card-shell";
import {
  buildCreateCandidate,
  browserTimeZone,
  formatPreviewTime,
  scheduleSummary,
  type AutomationCreateForm,
  type CreateFormIssue,
  type CreateScheduleKind,
  type IntervalUnit,
} from "./automation-create-form";

export type DefinitionFormMode = "create" | "edit" | "copy";

export type PreviewState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "ready";
      readonly timezone: string | null;
      readonly nextRun: string | null;
      readonly reveal: boolean;
    }
  | { readonly kind: "error"; readonly code: string };

const WEEKDAYS = [
  ["1", "周一"],
  ["2", "周二"],
  ["3", "周三"],
  ["4", "周四"],
  ["5", "周五"],
  ["6", "周六"],
  ["0", "周日"],
] as const;

export interface AutomationDefinitionFormFieldsProps {
  readonly mode: DefinitionFormMode;
  readonly form: AutomationCreateForm;
  readonly authority: AutomationDefinitionFormAuthorityModel;
  readonly issues: readonly CreateFormIssue[];
  readonly showIssues: boolean;
  readonly scheduleRejected: boolean;
  /**
   * The submitted command is still the one being decided (in flight or in its
   * exit). The submitted field values stay in view without accepting changes.
   */
  readonly locked?: boolean;
  readonly onInitialPreviewReady?: () => void;
  readonly onPatch: (patch: Partial<AutomationCreateForm>) => void;
  readonly onScheduleKind: (kind: CreateScheduleKind) => void;
}

export function AutomationDefinitionFormFields({
  mode,
  form,
  authority,
  issues,
  showIssues,
  scheduleRejected,
  locked = false,
  onInitialPreviewReady,
  onPatch,
  onScheduleKind,
}: AutomationDefinitionFormFieldsProps) {
  const token = useAuthToken();
  const browserZone = useMemo(() => browserTimeZone(), []);
  const previewGeneration = useRef(0);
  const scheduleFieldsRef = useRef<HTMLDivElement>(null);
  const previousScheduleLayout = useRef<{
    readonly height: number;
    readonly fields: Set<Element>;
  } | null>(null);
  const cardLayer = useAutomationCardLayer();
  const [directoryPicker, setDirectoryPicker] = useState<{
    readonly host: HTMLDivElement;
    readonly libraryId: string;
    readonly path: string;
    readonly selectingRoot?: boolean;
  } | null>(null);
  const directoryReturnFocus = useRef<"scope" | null>(null);
  const showSubdirectory = form.scopeMode === "subdirectory";
  if (
    directoryPicker !== null &&
    (locked ||
      !cardLayer.active ||
      (!showSubdirectory && !directoryPicker.selectingRoot) ||
      directoryPicker.libraryId !== form.resourceLibraryId)
  ) {
    setDirectoryPicker(null);
  }
  const sourceLibrary = authority.resourceLibraries.find(
    (entry) => entry.enabled && entry.id === form.resourceLibraryId,
  );
  const [touchedFields, setTouchedFields] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const shownIssues = showIssues
    ? issues
    : issues.filter((issue) => touchedFields.has(issue.fieldId));
  const trackBlur = (event: React.FocusEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const raw = target.id;
    if (!raw) return;
    const fieldId =
      raw === "automation-create-scope-mode" ? "automation-create-scope" : raw;
    if (!fieldId.startsWith("automation-create-")) return;
    setTouchedFields((previous) => {
      if (previous.has(fieldId)) return previous;
      const next = new Set(previous);
      next.add(fieldId);
      return next;
    });
  };
  const trackChange = (event: React.ChangeEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    const raw = target.id;
    if (!raw) return;
    const fieldId =
      raw === "automation-create-scope-mode" ? "automation-create-scope" : raw;
    setTouchedFields((previous) => {
      if (!previous.has(fieldId)) return previous;
      const next = new Set(previous);
      next.delete(fieldId);
      return next;
    });
  };
  const [previewState, setPreviewState] = useState<{
    readonly key: string | null;
    readonly value: PreviewState;
  }>({ key: null, value: { kind: "idle" } });

  const previewReady = form.name.trim().length > 0 && issues.length === 0;
  // Enablement is a save choice, not an input to the upcoming-time calculation.
  // The exact preview request keys both the visible result and the effect.
  const previewCandidate = previewReady
    ? buildCreateCandidate({ ...form, enabled: false })
    : null;
  const previewKey =
    previewCandidate === null
      ? null
      : JSON.stringify({
          candidate: previewCandidate,
          objectId: mode === "edit" ? form.id : null,
        });
  const preview: PreviewState =
    previewState.key === previewKey ? previewState.value : { kind: "idle" };

  useEffect(() => {
    const generation = ++previewGeneration.current;
    if (
      previewKey === null ||
      locked ||
      (previewState.key === previewKey && previewState.value.kind !== "idle")
    ) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        if (previewGeneration.current !== generation) return;
        const request: Parameters<typeof previewAutomationSchedule>[1] =
          JSON.parse(previewKey);
        void previewAutomationSchedule(token, request, (input, init) =>
          fetch(input, {
            ...init,
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(2_000),
            ]),
          }),
        ).then((result) => {
          if (previewGeneration.current !== generation) {
            return;
          }
          if (result.ok) {
            setPreviewState({
              key: previewKey,
              value: {
                kind: "ready",
                timezone: result.model.timezone,
                nextRun: result.model.upcoming[0] ?? null,
                reveal: onInitialPreviewReady === undefined,
              },
            });
          } else {
            setPreviewState({
              key: previewKey,
              value: { kind: "error", code: result.code },
            });
          }
        });
      },
      onInitialPreviewReady ? 0 : 400,
    );
    return () => {
      previewGeneration.current += 1;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    previewKey,
    token,
    locked,
    previewState.key,
    previewState.value.kind,
    onInitialPreviewReady,
  ]);

  useEffect(() => {
    if (previewKey === null || preview.kind !== "idle") {
      onInitialPreviewReady?.();
    }
  }, [onInitialPreviewReady, preview.kind, previewKey]);

  useLayoutEffect(() => {
    const region = scheduleFieldsRef.current;
    const previous = previousScheduleLayout.current;
    previousScheduleLayout.current = null;
    if (region === null || previous === null || !region.animate) return;

    // A second selection starts from the height on screen, not the last target.
    region.getAnimations().forEach((animation) => animation.cancel());
    if (prefersReducedMotion()) return;
    const height = region.offsetHeight;
    if (previous.height !== height) {
      region.animate(
        [
          { height: `${previous.height}px`, overflowY: "clip" },
          { height: `${height}px`, overflowY: "clip" },
        ],
        { duration: 180, easing: "ease-out" },
      );
    }
    for (const field of region.children) {
      if (!previous.fields.has(field)) {
        field.animate([{ opacity: 0.65 }, { opacity: 1 }], {
          duration: 160,
          easing: "ease-out",
        });
      }
    }
  }, [form.schedule]);

  // The enablement choice's real availability comes from the backend's
  // principal projection, never from browser state. Creation publishes
  // enabled only through the command's explicit choice; editing enables the
  // saved definition through the same checked publication and needs the
  // scheduled execution permission. Disabling an already-enabled definition
  // stays available.
  const enablementBlocked =
    mode === "create"
      ? !authority.actions.createEnabled
      : mode === "copy"
        ? true
        : !form.enabled && !authority.actions.enable;
  const enablementReason = enablementBlocked
    ? mode === "create"
      ? (authority.actionReasons?.createEnabled ?? null)
      : mode === "copy"
        ? "副本固定为停用；保存后可在编辑卡中按普通启用流程启用。"
        : (authority.actionReasons?.enable ?? null)
    : null;

  function updateFields(patch: Partial<AutomationCreateForm>) {
    onPatch(patch);
  }

  function changeScheduleKind(kind: CreateScheduleKind) {
    const region = scheduleFieldsRef.current;
    if (region !== null && kind !== form.schedule) {
      previousScheduleLayout.current = {
        height: region.offsetHeight,
        fields: new Set(region.children),
      };
    }
    onScheduleKind(kind);
  }

  function changeLibrary(value: string) {
    onPatch({
      resourceLibraryId: value,
      scopeMode: "root",
      sourceScope: "",
    });
  }

  function closeDirectoryPicker() {
    const focusScope = directoryReturnFocus.current === "scope" && !locked;
    directoryReturnFocus.current = null;
    setDirectoryPicker(null);
    if (focusScope) {
      window.requestAnimationFrame(() => {
        document
          .getElementById("automation-create-scope-mode")
          ?.focus({ preventScroll: true });
      });
    }
  }

  function openDirectoryBrowser() {
    const host = cardLayer.layerRef.current;
    if (
      host === null ||
      sourceLibrary === undefined ||
      locked ||
      !cardLayer.active ||
      directoryPicker !== null
    )
      return;
    setDirectoryPicker({
      host,
      libraryId: sourceLibrary.id,
      path: form.sourceScope.trim(),
    });
  }

  const issueFor = (fieldId: string) =>
    shownIssues.some((issue) => issue.fieldId === fieldId);

  return (
    <>
      <section
        className="mf-automation-create-section"
        aria-label="基本信息与来源"
        onBlurCapture={trackBlur}
        onChangeCapture={trackChange}
      >
        <div className="mf-automation-create-grid">
          <div className="mf-automation-create-field mf-automation-create-field-full">
            <label htmlFor="automation-create-name">
              任务名称 <span aria-hidden="true">*</span>
            </label>
            <input
              id="automation-create-name"
              type="text"
              value={form.name}
              disabled={locked}
              maxLength={authority.limits.name}
              autoComplete="off"
              aria-required="true"
              aria-invalid={issueFor("automation-create-name")}
              aria-describedby={
                issueFor("automation-create-name")
                  ? "automation-create-name-error"
                  : undefined
              }
              onChange={(event) => updateFields({ name: event.target.value })}
            />
            <p className="mf-automation-create-hint">
              用于在任务列表中识别这次自动整理。
            </p>
            {shownIssues
              .filter((issue) => issue.fieldId === "automation-create-name")
              .map((issue) => (
                <p
                  className="mf-automation-create-field-error"
                  id="automation-create-name-error"
                  key={issue.message}
                >
                  {issue.message}
                </p>
              ))}
          </div>

          <div className="mf-automation-create-field">
            <label htmlFor="automation-create-library">
              资源库 <span aria-hidden="true">*</span>
            </label>
            <select
              id="automation-create-library"
              value={form.resourceLibraryId}
              disabled={locked}
              aria-required="true"
              aria-invalid={issueFor("automation-create-library")}
              onChange={(event) => changeLibrary(event.target.value)}
            >
              <option value="">请选择资源库</option>
              {authority.resourceLibraries.map((option) => (
                <option
                  key={option.id}
                  value={option.id}
                  disabled={!option.enabled}
                >
                  {option.name ?? option.id}
                  {option.enabled ? "" : "（已停用）"}
                </option>
              ))}
            </select>
            {shownIssues
              .filter((issue) => issue.fieldId === "automation-create-library")
              .map((issue) => (
                <p
                  className="mf-automation-create-field-error"
                  key={issue.message}
                >
                  {issue.message}
                </p>
              ))}
          </div>

          <div className="mf-automation-create-field">
            <label htmlFor="automation-create-scope-mode">来源范围</label>
            <select
              id="automation-create-scope-mode"
              value={form.scopeMode}
              disabled={locked}
              onChange={(event) =>
                updateFields({
                  scopeMode:
                    event.target.value === "subdirectory"
                      ? "subdirectory"
                      : "root",
                  sourceScope:
                    event.target.value === "root" ? "" : form.sourceScope,
                })
              }
            >
              <option value="root">整个资源库</option>
              <option value="subdirectory">指定子目录</option>
            </select>
            <p className="mf-automation-create-hint">
              {form.scopeMode === "root"
                ? "扫描此资源库的整个已保存范围。"
                : "只扫描选定的资源库内子目录。"}
            </p>
          </div>
        </div>
        <div
          className="mf-automation-source-scope"
          data-open={showSubdirectory}
          inert={!showSubdirectory}
          aria-hidden={!showSubdirectory || undefined}
        >
          <div className="mf-automation-source-scope-content">
            <div className="mf-automation-create-field">
              <label htmlFor="automation-create-scope">来源子目录</label>
              <div className="mf-automation-create-inline">
                <input
                  id="automation-create-scope"
                  type="text"
                  value={form.sourceScope}
                  disabled={locked}
                  placeholder="例如：电影/华语"
                  aria-required="true"
                  aria-invalid={issueFor("automation-create-scope")}
                  onChange={(event) =>
                    updateFields({ sourceScope: event.target.value })
                  }
                />
                <Button
                  type="button"
                  variant="secondary"
                  disabled={sourceLibrary === undefined}
                  aria-disabled={
                    locked || directoryPicker !== null || undefined
                  }
                  aria-haspopup="dialog"
                  id="automation-create-browse-directory"
                  onClick={openDirectoryBrowser}
                >
                  浏览目录
                </Button>
              </div>
              <p className="mf-automation-create-hint">
                也可以直接输入资源库内的相对路径；不能以斜杠开头或包含 ..。
              </p>
              {shownIssues
                .filter((issue) => issue.fieldId === "automation-create-scope")
                .map((issue) => (
                  <p
                    className="mf-automation-create-field-error"
                    key={issue.message}
                  >
                    {issue.message}
                  </p>
                ))}
            </div>
          </div>
        </div>
      </section>

      {directoryPicker !== null && (
        <AutomationSourceDirectoryCard
          host={directoryPicker.host}
          token={token}
          libraryId={directoryPicker.libraryId}
          libraryName={sourceLibrary?.name ?? directoryPicker.libraryId}
          initialPath={directoryPicker.path}
          focusReturnId={
            directoryPicker.selectingRoot
              ? "automation-create-scope-mode"
              : "automation-create-browse-directory"
          }
          onClosed={closeDirectoryPicker}
          onChoose={(path) => {
            if (path === "") {
              directoryReturnFocus.current = "scope";
              setDirectoryPicker({ ...directoryPicker, selectingRoot: true });
            }
            onPatch({
              scopeMode: path === "" ? "root" : "subdirectory",
              sourceScope: path,
            });
          }}
        />
      )}

      <section
        className="mf-automation-create-section"
        id="automation-create-schedule-section"
        aria-label="运行时间"
      >
        <div
          className="mf-automation-create-grid mf-automation-create-schedule-fields"
          ref={scheduleFieldsRef}
        >
          <div className="mf-automation-create-field">
            <label htmlFor="automation-create-schedule-kind">执行频率</label>
            <select
              id="automation-create-schedule-kind"
              value={form.schedule}
              disabled={locked}
              onChange={(event) =>
                changeScheduleKind(event.target.value as CreateScheduleKind)
              }
            >
              <option value="interval">每隔一段时间</option>
              <option value="daily">每天固定时间</option>
              <option value="weekly">每周固定时间</option>
              <option value="cron">高级 Cron</option>
            </select>
          </div>

          {form.schedule === "interval" && (
            <div className="mf-automation-create-field">
              <label htmlFor="automation-create-interval">执行间隔</label>
              <div className="mf-automation-create-inline mf-automation-create-inline-compact">
                <input
                  id="automation-create-interval"
                  type="text"
                  inputMode="decimal"
                  value={form.intervalValue}
                  disabled={locked}
                  aria-required="true"
                  aria-invalid={issueFor("automation-create-interval")}
                  onChange={(event) =>
                    updateFields({ intervalValue: event.target.value })
                  }
                />
                <select
                  aria-label="间隔单位"
                  value={form.intervalUnit}
                  disabled={locked}
                  onChange={(event) =>
                    updateFields({
                      intervalUnit: event.target.value as IntervalUnit,
                    })
                  }
                >
                  <option value="seconds">秒</option>
                  <option value="minutes">分钟</option>
                  <option value="hours">小时</option>
                </select>
              </div>
              <p className="mf-automation-create-hint">
                {mode === "edit"
                  ? "支持小数，例如 1.5 秒；保存的值按秒提交，原值不会被打散或改写。"
                  : "默认每隔 1 小时；支持小数，例如 1.5 小时会转换为 5400 秒。"}
              </p>
              {shownIssues
                .filter(
                  (issue) => issue.fieldId === "automation-create-interval",
                )
                .map((issue) => (
                  <p
                    className="mf-automation-create-field-error"
                    key={issue.message}
                  >
                    {issue.message}
                  </p>
                ))}
            </div>
          )}

          {form.schedule === "daily" && (
            <div className="mf-automation-create-field">
              <label htmlFor="automation-create-daily-time">每天运行时间</label>
              <input
                id="automation-create-daily-time"
                type="time"
                value={form.dailyTime}
                disabled={locked}
                aria-required="true"
                onChange={(event) =>
                  updateFields({ dailyTime: event.target.value })
                }
              />
              {shownIssues
                .filter(
                  (issue) => issue.fieldId === "automation-create-daily-time",
                )
                .map((issue) => (
                  <p
                    className="mf-automation-create-field-error"
                    key={issue.message}
                  >
                    {issue.message}
                  </p>
                ))}
            </div>
          )}

          {form.schedule === "weekly" && (
            <>
              <div className="mf-automation-create-field">
                <label htmlFor="automation-create-weekly-day">每周星期</label>
                <select
                  id="automation-create-weekly-day"
                  value={form.weeklyDay}
                  disabled={locked}
                  onChange={(event) =>
                    updateFields({ weeklyDay: event.target.value })
                  }
                >
                  {WEEKDAYS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="mf-automation-create-field">
                <label htmlFor="automation-create-weekly-time">运行时间</label>
                <input
                  id="automation-create-weekly-time"
                  disabled={locked}
                  type="time"
                  value={form.weeklyTime}
                  onChange={(event) =>
                    updateFields({ weeklyTime: event.target.value })
                  }
                />
                {shownIssues
                  .filter(
                    (issue) =>
                      issue.fieldId === "automation-create-weekly-time",
                  )
                  .map((issue) => (
                    <p
                      className="mf-automation-create-field-error"
                      key={issue.message}
                    >
                      {issue.message}
                    </p>
                  ))}
              </div>
            </>
          )}

          {form.schedule === "cron" && (
            <div className="mf-automation-create-field mf-automation-create-field-full">
              <label htmlFor="automation-create-cron">Cron 表达式</label>
              <input
                id="automation-create-cron"
                disabled={locked}
                type="text"
                value={form.cron}
                placeholder="0 8 * * *"
                aria-required="true"
                aria-invalid={
                  scheduleRejected || issueFor("automation-create-cron")
                }
                aria-describedby="automation-create-cron-error"
                onChange={(event) => updateFields({ cron: event.target.value })}
              />
              <p className="mf-automation-create-hint">
                使用后端支持的五段
                Cron；这里只检查格式与取值范围，不会自行改写或计算实际触发时间。
              </p>
              {shownIssues
                .filter((issue) => issue.fieldId === "automation-create-cron")
                .map((issue) => (
                  <p
                    className="mf-automation-create-field-error"
                    id="automation-create-cron-error"
                    key={issue.message}
                  >
                    {issue.message}
                  </p>
                ))}
            </div>
          )}

          {form.schedule !== "interval" && (
            <div className="mf-automation-create-field">
              <label htmlFor="automation-create-timezone">时区</label>
              <input
                id="automation-create-timezone"
                disabled={locked}
                type="text"
                value={form.timezone}
                placeholder="Asia/Shanghai"
                aria-required="true"
                onChange={(event) =>
                  updateFields({ timezone: event.target.value })
                }
              />
              <p className="mf-automation-create-hint">
                {browserZone.recognized
                  ? `已预填本机时区；可改为其他 IANA 时区。`
                  : "无法识别本机时区，已明确使用 UTC；可填写其他 IANA 时区。"}
              </p>
              {shownIssues
                .filter(
                  (issue) => issue.fieldId === "automation-create-timezone",
                )
                .map((issue) => (
                  <p
                    className="mf-automation-create-field-error"
                    key={issue.message}
                  >
                    {issue.message}
                  </p>
                ))}
            </div>
          )}
        </div>
        <div className="mf-automation-create-preview">
          <p className="mf-automation-create-summary">
            {scheduleSummary(form)}
          </p>
          <div className="mf-automation-create-preview-result">
            {preview.kind === "error" && (
              <p className="mf-automation-create-hint" role="status">
                暂时无法预览运行时间，请检查时间设置；保存时仍会校验。
              </p>
            )}
            {preview.kind === "ready" &&
              (preview.nextRun === null ? (
                <p className="mf-automation-create-hint">
                  暂无下次运行时间预览。
                </p>
              ) : (
                <p
                  className="mf-automation-create-upcoming"
                  data-reveal={preview.reveal || undefined}
                >
                  下次运行预览：
                  <time
                    dateTime={preview.nextRun}
                    title={preview.timezone ?? browserZone.timeZone}
                  >
                    {formatPreviewTime(preview.nextRun, preview.timezone)}
                  </time>
                </p>
              ))}
          </div>
          <p className="mf-automation-create-note">
            保存并启用后按计划运行，不会立即执行。
          </p>
        </div>
      </section>

      <section
        className="mf-automation-create-section"
        aria-label="处理限制与启用状态"
      >
        <div className="mf-automation-create-grid">
          <div className="mf-automation-create-field">
            <label htmlFor="automation-create-limit">处理上限</label>
            <input
              id="automation-create-limit"
              type="text"
              inputMode="numeric"
              value={form.itemLimit}
              disabled={locked}
              aria-required="true"
              aria-invalid={issueFor("automation-create-limit")}
              onChange={(event) =>
                updateFields({ itemLimit: event.target.value })
              }
            />
            <p className="mf-automation-create-hint">
              限制单次来源范围最多处理的数量（
              {authority.limits.itemLimitMinimum}–
              {authority.limits.itemLimitMaximum}
              ）。超过上限时需要缩小来源范围；系统不会自动分批，也不会只处理前 N
              个。
            </p>
            {shownIssues
              .filter((issue) => issue.fieldId === "automation-create-limit")
              .map((issue) => (
                <p
                  className="mf-automation-create-field-error"
                  key={issue.message}
                >
                  {issue.message}
                </p>
              ))}
          </div>
          <div className="mf-automation-create-field">
            <span className="mf-automation-create-label">启用自动化任务</span>
            <label
              className="mf-automation-create-toggle"
              htmlFor="automation-create-enabled"
            >
              <input
                id="automation-create-enabled"
                type="checkbox"
                role="switch"
                checked={form.enabled}
                disabled={enablementBlocked || locked}
                data-submit-lock={
                  locked && !enablementBlocked ? "true" : undefined
                }
                onChange={(event) =>
                  updateFields({ enabled: event.target.checked })
                }
              />
              <span className="mf-automation-create-toggle-text">
                启用定时计划
              </span>
            </label>
            <p className="mf-automation-create-hint">
              {mode === "create"
                ? form.enabled
                  ? "保存时将同时启用：创建成功后立即按保存的计划定时运行。"
                  : "默认停用。创建后可在任务列表或编辑中随时启用。"
                : mode === "copy"
                  ? "副本固定为停用，不继承来源任务的运行授权；保存后在编辑卡中按普通流程启用。"
                  : form.enabled
                    ? "保存后定义保持启用，按计划定时运行。"
                    : "保存后定义保持停用，不产生定时运行。"}
            </p>
            {enablementReason !== null && (
              <p className="mf-automation-create-field-error" role="alert">
                {enablementReason}
              </p>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

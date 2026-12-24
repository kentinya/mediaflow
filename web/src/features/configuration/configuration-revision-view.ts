import {
  ConfigurationApiError,
  type ConfigurationStatus,
} from "../../shared/api/configuration-api";
import {
  baselineValues,
  fieldChanged,
  readSettingGroups,
  type SettingField,
  type SettingGroup,
} from "./configuration-settings";
import {
  configurationActiveUnavailable,
  configurationRevisionId,
} from "./settings-queries";

export const text = (value: unknown, fallback = "-"): string =>
  typeof value === "string" || typeof value === "number"
    ? String(value)
    : fallback;

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const numberValue = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export const revisionIdOf = (value: unknown) =>
  configurationRevisionId(asRecord(value));

export interface StatusModel {
  readonly activeId: string | null;
  readonly activeRecord: Record<string, unknown> | null;
  readonly activeVersion: number | null;
  readonly activeHealthy: boolean;
  readonly activeUnavailable: boolean;
  readonly setupRequired: boolean;
  readonly canManage: boolean;
  readonly canActivate: boolean;
}

export function readStatusModel(
  data: ConfigurationStatus | undefined,
): StatusModel {
  const activeRecord = asRecord(data?.active);
  const activeId = revisionIdOf(activeRecord);
  const activeVersion =
    numberValue(activeRecord?.revisionSequence) ??
    numberValue(activeRecord?.version);
  const activeUnavailable = configurationActiveUnavailable(data);
  const activeHealthy = activeId !== null && !activeUnavailable;
  return {
    activeId,
    activeRecord,
    activeVersion,
    activeHealthy,
    activeUnavailable,
    setupRequired: data?.setupRequired === true,
    canManage: data?.canManageConfiguration !== false,
    canActivate: data?.canActivateConfiguration !== false,
  };
}

export const SETTINGS_READ_FAILURE =
  "读取修订或系统设置失败；没有使用旧内容替代当前结果。请刷新后重试。";
export const DETAIL_READ_FAILURE =
  "读取配置 JSON 失败；没有使用旧内容替代当前结果。请重新读取。";

export function readFailureCopy(error: unknown, fallback: string): string {
  if (error instanceof ConfigurationApiError) {
    if (error.category === "unauthorized") {
      return "当前登录状态已失效，无法读取该配置；请重新连接后刷新。";
    }
    if (error.category === "forbidden") {
      return "当前账号无权读取该配置。";
    }
    if (error.category === "unavailable") {
      return "配置服务暂不可用，未读取到当前内容。请稍后刷新。";
    }
  }
  return fallback;
}

type LoadState = "idle" | "loading" | "ready" | "empty" | "error";

export interface RevisionView {
  readonly revisionId: string;
  readonly status: string | null;
  readonly revisionVersion: number | null;
  readonly draftVersion: number | null;
  readonly digest: string | null;
  readonly detailState: LoadState;
  readonly settingsState: LoadState;
  readonly json: string | null;
  readonly settings: Record<string, unknown> | null;
  readonly readError: string | null;
  readonly packageJson: string | null;
  readonly packageKind: string | null;
  readonly packageState: LoadState;
  readonly packageError: string | null;
  /** The revision's own object projection, used to derive publish checks. */
  readonly objects: Record<string, unknown> | null;
  readonly checksState: LoadState;
  readonly storageChecks: readonly Record<string, unknown>[];
  readonly strategyTest: Record<string, unknown> | null;
  readonly destinationPrecheck: Record<string, unknown> | null;
}

export function emptyView(revisionId: string): RevisionView {
  return {
    revisionId,
    status: null,
    revisionVersion: null,
    draftVersion: null,
    digest: null,
    detailState: "idle",
    settingsState: "idle",
    json: null,
    settings: null,
    readError: null,
    packageJson: null,
    packageKind: null,
    packageState: "idle",
    packageError: null,
    objects: null,
    checksState: "idle",
    storageChecks: [],
    strategyTest: null,
    destinationPrecheck: null,
  };
}

export interface InputAuthority {
  readonly kind: "active" | "draft";
  readonly revisionId: string;
  readonly revisionVersion: number | null;
  readonly draftVersion: number | null;
  readonly digest: string | null;
}

export interface FormState {
  readonly values: Record<string, string>;
  /** Values when this edit session started; untouched fields follow authority. */
  readonly initial: Record<string, string>;
  readonly authority: InputAuthority;
}

export type FormMap = Readonly<Record<string, FormState>>;

export function authorityOf(
  view: RevisionView,
  activeId: string | null,
): InputAuthority {
  return {
    kind: activeId === view.revisionId ? "active" : "draft",
    revisionId: view.revisionId,
    revisionVersion: view.revisionVersion,
    draftVersion: view.draftVersion,
    digest: view.digest,
  };
}

/**
 * The value one field currently displays: a genuinely typed value wins, while
 * an untouched field follows the latest authoritative read instead of the stale
 * value captured when the edit session started.
 */
function displayedValue(
  form: FormState | undefined,
  field: SettingField,
  baseline: Readonly<Record<string, string>>,
): string {
  const authoritative = baseline[field.path] ?? "";
  if (form === undefined) return authoritative;
  const typed = form.values[field.path];
  if (typed === undefined) return authoritative;
  return typed === form.initial[field.path] ? authoritative : typed;
}

export function formValues(
  form: FormState | undefined,
  groups: readonly SettingGroup[],
  baseline: Readonly<Record<string, string>>,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const group of groups) {
    for (const field of group.fields) {
      values[field.path] = displayedValue(form, field, baseline);
    }
  }
  return values;
}

export function anyUnsaved(
  views: Readonly<Record<string, RevisionView>>,
  forms: FormMap,
): boolean {
  for (const [id, form] of Object.entries(forms)) {
    const view = views[id];
    if (view === undefined) continue;
    const groups = readSettingGroups(view.settings);
    const baseline = baselineValues(groups);
    for (const group of groups) {
      for (const field of group.fields) {
        if (
          fieldChanged(field, displayedValue(form, field, baseline), baseline)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

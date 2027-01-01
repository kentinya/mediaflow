import type { MediaLibraryListItem } from "../../../entities/library/media-library-files";
import type { SystemResourceLibrary } from "../../../entities/library/system-status";
import type {
  ManualPreviewAttachmentModel,
  ManualPreviewItemModel,
} from "../../../entities/operations/preview";
import { displayEnum } from "./organize-summary";

/**
 * A technical stage the item's own published analysis evidence proves. A
 * metadata provider error is not a metadata candidate: there are no grounded
 * candidates and no linked problem TaskItem to decide, so the Files content
 * must name the failed stage instead of inventing a decision.
 */
export function previewItemTechnicalStage(
  item: ManualPreviewItemModel,
): "metadata" | null {
  return item.analysis?.metadata?.status === "provider_error"
    ? "metadata"
    : null;
}

/** How to read the original preparation Task the failed stage belongs to. */
function technicalTaskPointer(organizeTaskId: string | null): string {
  return organizeTaskId === null
    ? "关闭本弹窗后，可在任务中心查看本次整理准备任务的阶段与结果。"
    : `关闭本弹窗后，可在任务中心打开原整理准备任务 ${organizeTaskId} 查看阶段与结果。`;
}

/**
 * One Files conclusion for a metadata-stage technical failure.  The backend
 * may have a confirmed work, but has no season/episode result or new candidate
 * decision. The overview, file detail, batch exclusion and read-only summary must
 * name the same failed stage and the same real next step instead of falling
 * back to the raw generic failure message.
 */
export function metadataTechnicalFailureReason(
  item: ManualPreviewItemModel,
): string {
  if (item.analysis?.metadata?.errorCode === "catalog_pending") {
    return "LibreDMM 仍在处理该番号，未补查其他片库。该文件未进入执行，原文件未变更。";
  }
  if (item.analysis?.metadata?.identity != null && item.failure !== null) {
    return `${item.failure.message}该文件未进入执行，原文件未变更。`;
  }
  return "分析阶段的元数据服务查询失败。该文件未进入执行，原文件未变更。";
}

export function metadataTechnicalFailureNextStep(
  item: ManualPreviewItemModel,
  organizeTaskId: string | null,
  flowEnded: boolean,
): string {
  const nextStep =
    item.analysis?.metadata?.errorCode === "catalog_pending"
      ? "请稍后从资源库文件页重新选择该文件发起整理。"
      : flowEnded
        ? "该整理工作已结束；请关闭本弹窗后从资源库文件页重新选择该文件发起新的整理。"
        : item.analysis?.metadata?.identity != null && item.failure !== null
          ? item.failure.nextAction
          : "请检查已配置的 Metadata Provider 的连接、凭据与可用性。";
  return `${nextStep}${technicalTaskPointer(organizeTaskId)}`;
}

export function metadataTechnicalFailureSummary(
  item: ManualPreviewItemModel,
  organizeTaskId: string | null,
  flowEnded: boolean,
): string {
  return `${metadataTechnicalFailureReason(item)}${metadataTechnicalFailureNextStep(
    item,
    organizeTaskId,
    flowEnded,
  )}`;
}

/** The compact operation wording an operator reads on one reviewed file. */
export function operationLabel(value: string | null): string {
  return value === null ? "—" : displayEnum(value);
}

/** Whether the reviewed operation keeps the source, beside the operation. */
export function operationRetentionLabel(value: string | null): string | null {
  switch (value) {
    case "MOVE":
      return "来源不保留";
    case "COPY":
    case "LINK":
      return "来源保留";
    case "NOOP":
    case "SKIP":
      return "不执行文件操作，来源保留";
    default:
      return null;
  }
}

/**
 * The actual source effect of one reviewed operation, shown beside its
 * target so an operator never has to infer it from the operation word.
 */
export function operationImpactLabel(value: string | null): string | null {
  switch (value) {
    case "MOVE":
      return "移动成功后原位置不再保留";
    case "COPY":
    case "LINK":
      return "来源文件保留";
    case "NOOP":
    case "SKIP":
      return "不执行文件操作，来源保留";
    default:
      return null;
  }
}

/** A library-confirmed path, or the exact Storage identity it falls back to. */
interface FilesBatchLocation {
  readonly text: string;
  readonly exact: boolean;
}

/** Strip the Storage prefix only when the plan's path is exactly under it. */
function libraryRelativePath(
  value: string | null,
  rootPath: string,
): string | null {
  if (value === null) return null;
  const root = rootPath.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (root === "" || root === ".") return value;
  if (value === root) return "";
  if (!value.startsWith(`${root}/`)) return null;
  return value.slice(root.length + 1);
}

/** One selected Files source with its verified ResourceLibrary identity. */
export function filesSourceLocation(
  item: ManualPreviewItemModel,
  libraries: readonly SystemResourceLibrary[],
): FilesBatchLocation {
  const exactText = `来源 ${item.sourceStorageId ?? "—"}:${item.sourcePath ?? "—"}`;
  const libraryId = item.resourceLibraryId;
  if (libraryId === null) return { text: exactText, exact: true };
  const library = libraries.find((value) => value.id === libraryId);
  if (
    library === undefined ||
    library.name === null ||
    item.sourceStorageId !== library.storageId
  ) {
    return { text: exactText, exact: true };
  }
  const relative = libraryRelativePath(item.sourcePath, library.rootPath);
  if (relative === null || relative === "") {
    return { text: exactText, exact: true };
  }
  return { text: `来源 ${library.name}：${relative}`, exact: false };
}

/** The exact Storage path a MediaLibrary root composes for one library-relative path. */
function composedStoragePath(
  rootPath: string,
  relativePath: string,
): string | null {
  const root = rootPath.trim().replace(/\/+$/, "");
  if (root === "") return null;
  if (root === ".") return relativePath;
  return root === "/" ? `/${relativePath}` : `${root}/${relativePath}`;
}

/** One selected Files target with its verified MediaLibrary identity. */
export function filesTargetLocation(
  item: ManualPreviewItemModel,
  libraries: readonly MediaLibraryListItem[],
): FilesBatchLocation {
  const storageId = item.destination?.storageId ?? item.targetStorageId;
  const targetPath =
    item.targetPath ?? item.destination?.storageRelativePath ?? null;
  const exactText = `目标 ${storageId ?? "—"}:${targetPath ?? "—"}`;
  const libraryId = item.analysis?.classification?.mediaLibraryId ?? null;
  const relativePath = item.destination?.relativePath ?? null;
  if (libraryId === null || relativePath === null) {
    return { text: exactText, exact: true };
  }
  const library = libraries.find((value) => value.id === libraryId);
  if (
    library === undefined ||
    library.name === "" ||
    storageId !== library.storage.id
  ) {
    return { text: exactText, exact: true };
  }
  // The plan's `relativePath` is already MediaLibrary-relative; the root only
  // composes the exact Storage path. Confirm that correspondence before naming
  // the library, so a plan from another root stays exact and a legal leading
  // directory that repeats the root's own name is never hidden.
  const storageRelativePath = item.destination?.storageRelativePath ?? null;
  if (
    relativePath === "" ||
    storageRelativePath === null ||
    storageRelativePath !== composedStoragePath(library.rootPath, relativePath)
  ) {
    return { text: exactText, exact: true };
  }
  return { text: `目标 ${library.name}：${relativePath}`, exact: false };
}

const ATTACHMENT_TYPE_LABELS: Readonly<Record<string, string>> = {
  subtitle: "字幕",
  nfo: "NFO",
  poster: "海报",
  fanart: "背景图",
  trailer: "预告片",
  image: "图片",
  other: "附件",
};

const ATTACHMENT_LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  zh: "中文",
  zho: "中文",
  chi: "中文",
  en: "英文",
  eng: "英文",
  ja: "日文",
  jpn: "日文",
  jp: "日文",
  ko: "韩文",
  kor: "韩文",
  fr: "法文",
  fre: "法文",
  de: "德文",
  ger: "德文",
  es: "西班牙文",
  spa: "西班牙文",
  ru: "俄文",
  rus: "俄文",
  it: "意大利文",
  ita: "意大利文",
  pt: "葡萄牙文",
  por: "葡萄牙文",
};

function attachmentLanguageLabel(value: string | null): string | null {
  if (value === null) return null;
  const base = value.trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  return ATTACHMENT_LANGUAGE_LABELS[base] ?? null;
}

function attachmentExtension(attachment: ManualPreviewAttachmentModel): string {
  const name =
    attachment.filename ??
    attachment.destination?.path ??
    attachment.source?.path ??
    "";
  const last = name.split("/").pop() ?? "";
  const dot = last.lastIndexOf(".");
  return dot > 0 ? last.slice(dot) : "";
}

/** The language/format suffix an ordinary sidecar shows without expansion. */
function attachmentSuffixLabel(
  attachment: ManualPreviewAttachmentModel,
): string {
  const extension = attachmentExtension(attachment);
  let qualifier = (attachment.suffix ?? "").trim();
  if (
    qualifier !== "" &&
    !qualifier.startsWith(".") &&
    !qualifier.startsWith("-")
  ) {
    qualifier = `.${qualifier}`;
  }
  const language = (attachment.language ?? "").trim();
  if (qualifier === "" && language !== "") qualifier = `.${language}`;
  if (qualifier === "") return extension;
  if (extension !== "" && qualifier.toLowerCase() === extension.toLowerCase()) {
    return language === "" ? extension : `.${language}${extension}`;
  }
  if (
    extension !== "" &&
    !qualifier.toLowerCase().endsWith(extension.toLowerCase())
  ) {
    return `${qualifier}${extension}`;
  }
  return qualifier;
}

/** The plain-language sidecar brief on one selected Files row. */
function attachmentBriefLabel(
  attachment: ManualPreviewAttachmentModel,
): string {
  const type = attachment.type?.trim().toLowerCase() ?? "";
  const typeLabel =
    ATTACHMENT_TYPE_LABELS[type] ??
    (attachment.type === null ? "附件" : displayEnum(attachment.type));
  const language = attachmentLanguageLabel(attachment.language);
  const name =
    type === "subtitle" && language !== null
      ? `${language}${typeLabel}`
      : typeLabel;
  const suffix = attachmentSuffixLabel(attachment);
  return suffix === "" ? name : `${name}（${suffix}）`;
}

/** Nothing is rendered for a file without sidecars. */
export function attachmentBrief(
  attachments: readonly ManualPreviewAttachmentModel[],
): string | null {
  if (attachments.length === 0) return null;
  return attachments.map(attachmentBriefLabel).join("、");
}

/** The operator-facing media kind, never the raw provider enum. */
export function mediaTypeLabel(value: string | null): string {
  if (value === "movie") return "电影";
  if (value === "tv") return "剧集";
  return value === null ? "类型未知" : displayEnum(value);
}

export const metadataKey = (value: {
  readonly provider: string | null;
  readonly providerId: string | null;
  readonly mediaType: string | null;
}): string =>
  `${value.provider ?? ""}/${value.providerId ?? ""}/${value.mediaType ?? ""}`;

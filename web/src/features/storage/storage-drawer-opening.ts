import type { StorageFormModel } from "../../entities/storage/storage-form";
import type { StorageInventoryModel } from "../../entities/storage/storage-management";
import { ApiReadError } from "../../shared/api/api-errors";
import {
  fetchStorageAuthority,
  fetchStorageEdit,
} from "../../shared/api/storage-configuration-api";
import { fetchStorageInventory } from "../../shared/api/storage-management-api";
import type { createCardReadDeadline } from "../../shared/ui/card-opening-read";
import {
  addStorageContent,
  copyStorageContent,
  editStorageContent,
} from "./StorageEditDrawer";
import { projectionAuthority } from "./storage-configuration-authority";

export class StorageOpeningFailure extends Error {
  constructor(
    readonly detail: string | null,
    readonly missing = false,
  ) {
    super(detail ?? "storage opening failed");
  }
}

function copyIdentityForSuffix(sourceId: string, suffix: string): string {
  const prefixLength = Math.max(1, 64 - suffix.length);
  return `${sourceId.slice(0, prefixLength)}${suffix}`;
}

/**
 * Pick the first unoccupied copy ID from the complete exact-Active inventory.
 *
 * Exact-ID searches are paged independently of the workspace's visible type
 * page, so an earlier hidden copy cannot be suggested again. If either the
 * Active identity moves or the search cannot finish, the card stops instead of
 * presenting an unverified ID.
 */
async function availableCopyIdentity(
  token: string | null,
  source: StorageFormModel,
  readBeforeDeadline: ReturnType<typeof createCardReadDeadline>,
): Promise<
  | { readonly id: string }
  | { readonly error: string }
  | { readonly readFailed: true }
> {
  for (let attempt = 1; attempt <= 100; attempt += 1) {
    const suffix = attempt === 1 ? "-copy" : `-copy-${attempt}`;
    const candidateId = copyIdentityForSuffix(source.values.id, suffix);
    let after: string | null = null;
    let occupied = false;
    let complete = false;
    for (let page = 0; page < 100; page += 1) {
      let inventory: StorageInventoryModel;
      try {
        inventory = await readBeforeDeadline((read) =>
          fetchStorageInventory(
            token,
            { query: candidateId, limit: 100, after },
            read,
          ),
        );
      } catch (error) {
        if (
          error instanceof ApiReadError &&
          (error.category === "unauthorized" || error.category === "forbidden")
        ) {
          throw error;
        }
        return { readFailed: true };
      }
      if (
        inventory.active === null ||
        inventory.active.revisionId !== source.activeRevisionId ||
        (inventory.active.revisionSequence ?? inventory.active.version) !==
          source.activeRevisionSequence
      ) {
        return { error: "无法确认可用的副本标识符" };
      }
      if (inventory.items.some((item) => item.id === candidateId)) {
        occupied = true;
        break;
      }
      if (!inventory.hasMore) {
        complete = true;
        break;
      }
      if (inventory.nextAfter === null) {
        return { readFailed: true };
      }
      if (inventory.nextAfter === after) {
        return { readFailed: true };
      }
      after = inventory.nextAfter;
    }
    if (!occupied && !complete) {
      return { readFailed: true };
    }
    if (!occupied) return { id: candidateId };
  }
  return { error: "连续 100 个复制 ID 均已占用，无法确认可用的副本标识符" };
}

export async function readStorageDrawer(
  token: string | null,
  storageId: string | null,
  editing: boolean,
  signal: AbortSignal,
) {
  const fetchWithSignal = (url: string, init?: RequestInit) =>
    fetch(url, { ...init, signal });
  if (storageId === null) {
    const authority = await fetchStorageAuthority(token, fetchWithSignal);
    if (!authority.ok) {
      if (authority.status === 401) throw new ApiReadError("unauthorized");
      if (authority.status === 403) throw new ApiReadError("forbidden");
      throw new Error("authority read failed");
    }
    return {
      content: addStorageContent("local"),
      expected: authority.model,
      source: null,
    };
  }
  const projection = await fetchStorageEdit(token, storageId, fetchWithSignal);
  if (!projection.ok) {
    if (
      projection.status === 404 ||
      projection.code === "storage_not_found" ||
      projection.code === "not_found"
    ) {
      throw new StorageOpeningFailure(
        editing ? "要编辑的存储已不在当前配置中" : "复制源已不在当前配置中",
        true,
      );
    }
    if (projection.status === 401) throw new ApiReadError("unauthorized");
    if (projection.status === 403) throw new ApiReadError("forbidden");
    throw new Error("projection read failed");
  }
  const source = projection.model;
  const expected = projectionAuthority(source);
  if (editing) {
    return {
      content: editStorageContent(source),
      expected,
      source,
    };
  }
  const available = await availableCopyIdentity(
    token,
    source,
    (operation, explicitSignal) =>
      operation((url, init) =>
        fetch(url, { ...init, signal: explicitSignal ?? signal }),
      ),
  );
  if ("readFailed" in available) throw new Error("copy lookup failed");
  if ("error" in available) {
    throw new StorageOpeningFailure(available.error);
  }
  const content = copyStorageContent(source);
  return {
    content: {
      ...content,
      values: { ...content.values, id: available.id },
    },
    expected,
    source,
  };
}

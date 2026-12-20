export class ResourceLibraryRemovalNormalizationError extends Error {}

function expectObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ResourceLibraryRemovalNormalizationError(
      "expected an object payload",
    );
  }
  return value as Record<string, unknown>;
}

function expectString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw new ResourceLibraryRemovalNormalizationError(
      `expected string ${key}`,
    );
  }
  return value;
}

function expectNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ResourceLibraryRemovalNormalizationError(
      `expected non-negative number ${key}`,
    );
  }
  return value;
}

export interface RemovalReferenceItem {
  readonly section: string;
  readonly id: string;
  readonly field: string;
}

export interface RemovalActiveIdentity {
  readonly revisionId: string;
  readonly version: number;
  readonly digest: string;
}

export interface RemovalPreviewModel {
  readonly resourceLibrary: {
    readonly id: string;
    readonly name: string;
    readonly storageId: string;
    readonly storagePath: string;
    readonly enabled: boolean;
  };
  readonly storage: {
    readonly id: string;
    readonly name: string;
    readonly type: string;
    readonly enabled: boolean;
  } | null;
  readonly references: {
    readonly total: number;
    readonly items: readonly RemovalReferenceItem[];
    readonly truncated: boolean;
  };
  /** The exact Active revision this preview was computed against. */
  readonly active: RemovalActiveIdentity;
}

export function normalizeRemovalPreview(payload: unknown): RemovalPreviewModel {
  const record = expectObject(payload);
  const library = expectObject(record.resourceLibrary);
  const rawReferences = expectObject(record.references);
  const rawItems = rawReferences.items;
  if (!Array.isArray(rawItems)) {
    throw new ResourceLibraryRemovalNormalizationError(
      "expected reference items",
    );
  }
  const rawStorage = record.storage;
  const storage =
    rawStorage === null || rawStorage === undefined
      ? null
      : (() => {
          const storageRecord = expectObject(rawStorage);
          return {
            id: expectString(storageRecord, "id"),
            name: expectString(storageRecord, "name"),
            type: expectString(storageRecord, "type"),
            enabled: storageRecord.enabled !== false,
          };
        })();
  // The confirmation must bind to the exact previewed Active revision, so the
  // active identity is mandatory in the preview document.
  const active = expectObject(record.active);
  return {
    resourceLibrary: {
      id: expectString(library, "id"),
      name: expectString(library, "name"),
      storageId: expectString(library, "storageId"),
      storagePath: expectString(library, "storagePath"),
      enabled: library.enabled !== false,
    },
    storage,
    references: {
      total: expectNumber(rawReferences, "total"),
      items: rawItems.slice(0, 64).map((item) => {
        const reference = expectObject(item);
        return {
          section: expectString(reference, "section"),
          id: expectString(reference, "id"),
          field: expectString(reference, "field"),
        };
      }),
      truncated: rawReferences.truncated === true,
    },
    active: {
      revisionId: expectString(active, "revisionId"),
      version: expectNumber(active, "version"),
      digest: expectString(active, "digest"),
    },
  };
}

export interface ResourceLibraryRemovalModel {
  readonly removedId: string;
  readonly activeRevisionId: string;
}

export function normalizeResourceLibraryRemoval(
  payload: unknown,
): ResourceLibraryRemovalModel {
  const record = expectObject(payload);
  const removed = expectObject(record.removed);
  const active = expectObject(record.active);
  const model: ResourceLibraryRemovalModel = {
    removedId: expectString(removed, "id"),
    activeRevisionId: expectString(active, "revisionId"),
  };
  return model;
}

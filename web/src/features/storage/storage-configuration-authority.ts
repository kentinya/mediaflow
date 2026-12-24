import type { StorageActiveIdentity } from "../../entities/storage/storage-management";
import type { StorageFormModel } from "../../entities/storage/storage-form";
import type { StorageSaveAuthority } from "../../shared/api/storage-configuration-api";

export function activeMatchesAuthority(
  active: StorageActiveIdentity,
  authority: StorageSaveAuthority,
): boolean {
  return (
    active.revisionId === authority.expectedRevisionId &&
    (active.revisionSequence ?? active.version) === authority.expectedVersion
  );
}

export function projectionAuthority(
  model: StorageFormModel,
): StorageSaveAuthority {
  return {
    expectedRevisionId: model.activeRevisionId,
    expectedVersion: model.activeRevisionSequence,
    expectedDigest: model.activeDigest,
  };
}

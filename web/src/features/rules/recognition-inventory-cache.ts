import {
  normalizeRecognitionConfigurationRows,
  type RecognitionConfigurationRow,
} from "../../entities/rules/recognition-configuration";

const key = (principalId: string) =>
  `mediaflow.rules.recognition-inventory.${principalId}`;

export function readRecognitionInventoryCache(principalId: string) {
  try {
    const cached = sessionStorage.getItem(key(principalId));
    if (cached !== null)
      return normalizeRecognitionConfigurationRows(JSON.parse(cached));
  } catch {
    // This tab has no usable cached rows.
  }
}

export function cacheRecognitionInventory(
  principalId: string,
  rows: readonly RecognitionConfigurationRow[],
): void {
  try {
    sessionStorage.setItem(key(principalId), JSON.stringify(rows));
  } catch {
    // Displaying a live read does not require browser storage.
  }
}

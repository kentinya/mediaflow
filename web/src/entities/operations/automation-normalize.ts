import {
  normalizeBoolean,
  normalizeBoundedCount,
  normalizeBoundedText,
  normalizeEnum,
  normalizeOptionalFiniteNumber,
  normalizeOptionalText,
  readRecord,
  normalizeTextArray,
} from "../shared/normalize";

export class AutomationNormalizationError extends Error {
  constructor(field: string) {
    super(`automation response did not match the expected contract (${field})`);
    this.name = "AutomationNormalizationError";
  }
}

export function fail(field: string): never {
  throw new AutomationNormalizationError(field);
}

export function enumOrFail<T extends readonly string[]>(
  value: unknown,
  field: string,
  allowed: T,
): T[number] {
  try {
    return normalizeEnum(value, field, allowed);
  } catch {
    return fail(field);
  }
}

export function text(source: Record<string, unknown>, field: string): string {
  try {
    return normalizeBoundedText(source[field], field);
  } catch {
    return fail(field);
  }
}

export function optionalText(
  source: Record<string, unknown>,
  field: string,
): string | null {
  try {
    return normalizeOptionalText(source[field], field);
  } catch {
    return fail(field);
  }
}

export function flag(source: Record<string, unknown>, field: string): boolean {
  try {
    return normalizeBoolean(source[field], field);
  } catch {
    return fail(field);
  }
}

export function count(source: Record<string, unknown>, field: string): number {
  try {
    return normalizeBoundedCount(source[field], field);
  } catch {
    return fail(field);
  }
}

export function optionalCount(
  source: Record<string, unknown>,
  field: string,
): number | null {
  if (source[field] === null || source[field] === undefined) {
    return null;
  }
  return count(source, field);
}

export function optionalFlag(
  source: Record<string, unknown>,
  field: string,
): boolean | null {
  if (source[field] === null || source[field] === undefined) {
    return null;
  }
  return flag(source, field);
}

export function optionalFiniteNumber(
  source: Record<string, unknown>,
  field: string,
): number | null {
  if (source[field] === null || source[field] === undefined) {
    return null;
  }
  try {
    return normalizeOptionalFiniteNumber(source[field], field);
  } catch {
    return fail(field);
  }
}

export function optionalRecord(
  value: unknown,
  field: string,
): Record<string, unknown> | null {
  if (value === null || value === undefined) {
    return null;
  }
  return readRecord(value, field);
}

export function stringList(
  source: Record<string, unknown>,
  field: string,
): string[] {
  try {
    return [...normalizeTextArray(source[field], field, 100)];
  } catch {
    return fail(field);
  }
}

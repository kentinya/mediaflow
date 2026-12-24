import {
  normalizeBoolean,
  normalizeBoundedCount,
  normalizeBoundedText,
  normalizeOptionalText,
  readRecord,
} from "../shared/normalize";
import { RUN_PROBLEM_TYPES, type RunProblemType } from "./run-problems";

export class RunNormalizationError extends Error {
  constructor() {
    super("operations run response did not match the expected contract");
    this.name = "RunNormalizationError";
  }
}

export function fail(): never {
  throw new RunNormalizationError();
}

export function text(source: Record<string, unknown>, field: string): string {
  try {
    return normalizeBoundedText(source[field], field);
  } catch {
    return fail();
  }
}

export function optionalText(
  source: Record<string, unknown>,
  field: string,
): string | null {
  try {
    return normalizeOptionalText(source[field], field);
  } catch {
    return fail();
  }
}

export function optionalCount(
  source: Record<string, unknown>,
  field: string,
): number | null {
  const raw = source[field];
  if (raw === null || raw === undefined) {
    return null;
  }
  try {
    return normalizeBoundedCount(raw, field);
  } catch {
    return fail();
  }
}

export function flag(source: Record<string, unknown>, field: string): boolean {
  try {
    return normalizeBoolean(source[field], field);
  } catch {
    return fail();
  }
}

export function normalizeProblemCounts(
  value: unknown,
  field: string,
): Readonly<Record<RunProblemType, number>> {
  const source = readRecord(value, field);
  const counts: Record<string, number> = {};
  for (const problem of RUN_PROBLEM_TYPES) {
    try {
      counts[problem] = normalizeBoundedCount(
        source[problem],
        `${field}.${problem}`,
      );
    } catch {
      return fail();
    }
  }
  return counts as Readonly<Record<RunProblemType, number>>;
}

export function normalizeOptionalProblemCounts(
  value: unknown,
  field: string,
): Readonly<Record<RunProblemType, number>> | null {
  return value === undefined || value === null
    ? null
    : normalizeProblemCounts(value, field);
}

import type { RefObject } from "react";
import type { RecognitionConfigurationRow } from "../../entities/rules/recognition-configuration";
import type {
  RuleInventoryItem,
  RulesPolicyFamily,
  RulesWorkspaceModel,
} from "../../entities/rules/rules-workspace";
import { ApiReadError } from "../../shared/api/api-errors";
import type { RulesConfirmedEvidence } from "./rules-card-session";

export const RULES_PAGE_LIMIT = 100;

export type RulesSection = "recognition" | RulesPolicyFamily;

export interface RulesActive {
  readonly version: number;
  readonly sequence: number;
}

export interface RulesPlacement {
  readonly id: string;
  readonly action: "add" | "copy" | "edit";
  readonly sourceId: string | null;
  readonly active: RulesActive;
  readonly sourceVisible: boolean;
}

export const RULES_SECTIONS: readonly RulesSection[] = [
  "recognition",
  "metadataPolicies",
  "namingPolicies",
  "classificationPolicies",
  "organizePolicies",
];

interface BaseTab {
  readonly active: RulesActive | null;
  readonly phase: "idle" | "loading" | "ready" | "error";
  readonly error: unknown;
  readonly retrying: boolean;
  readonly hasMore: boolean;
  readonly nextAfter: string | null;
  readonly loadedPages: number;
  readonly loadingMore: boolean;
  readonly tailError: boolean;
  readonly rebuilding: boolean;
  readonly rebuildError: boolean;
  readonly placement: RulesPlacement | null;
  readonly highlightedId: string | null;
}

export interface PolicyTabView extends BaseTab {
  readonly kind: "policy";
  readonly rows: readonly RuleInventoryItem[];
  readonly model: RulesWorkspaceModel | null;
}

export interface RecognitionTabView extends BaseTab {
  readonly kind: "recognition";
  readonly rows: readonly RecognitionConfigurationRow[];
  readonly canManage: boolean | null;
}

export type RulesTabView = PolicyTabView | RecognitionTabView;

export interface RulesReadbackResult {
  readonly section: RulesSection;
  readonly active: RulesActive;
  readonly rows: readonly (RuleInventoryItem | RecognitionConfigurationRow)[];
  readonly model: RulesWorkspaceModel | null;
  readonly canManage: boolean | null;
  readonly hasMore: boolean;
  readonly nextAfter: string | null;
  readonly loadedPages: number;
  readonly target: RulesReadbackTarget;
  readonly placement: RulesPlacement | null;
  readonly found: boolean;
  /** The read row still matches the values this command submitted. */
  readonly matched: boolean;
  readonly removalMotion: (() => void) | null;
  readonly removalRows: readonly string[];
}

export interface RulesReadbackTarget {
  readonly section: RulesSection;
  readonly id: string;
  readonly action:
    "create" | "edit" | "copy" | "enable" | "disable" | "remove" | "refresh";
  readonly sourceId?: string | null;
  readonly published?: RulesActive | null;
  readonly expected?: RulesConfirmedEvidence;
}

export type RulesTabs = Record<RulesSection, RulesTabView>;

export type UpdateRulesTab = <T extends RulesTabView>(
  section: RulesSection,
  update: (previous: T) => T,
) => void;

/** Request ownership shared by tab loads and post-command readback. */
export interface RulesCatalogScope {
  readonly mountedRef: RefObject<boolean>;
  readonly tokenRef: RefObject<string | null>;
  readonly generationRef: RefObject<number>;
  readonly readbackOwnerRef: RefObject<number>;
}

export class RulesCatalogError extends ApiReadError {
  constructor(
    category: ConstructorParameters<typeof ApiReadError>[0],
    readonly status = 0,
    readonly code = "",
  ) {
    super(category);
  }
}

export function readError(error: unknown): ApiReadError {
  if (error instanceof ApiReadError) return error;
  return new RulesCatalogError("unavailable");
}

export function activeOf(value: {
  readonly version: number;
  readonly sequence: number;
}): RulesActive {
  return { version: value.version, sequence: value.sequence };
}

export function sameActive(left: RulesActive, right: RulesActive): boolean {
  return left.version === right.version && left.sequence === right.sequence;
}

export function olderActive(left: RulesActive, right: RulesActive): boolean {
  return (
    left.version < right.version ||
    (left.version === right.version && left.sequence < right.sequence)
  );
}

export function dedupeRows<T extends { readonly id: string }>(
  rows: readonly T[],
): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    result.push(row);
  }
  return result;
}

function sortRows<T extends { readonly id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
}

export function rowMatchesEvidence(
  row: RuleInventoryItem | RecognitionConfigurationRow,
  expected: RulesConfirmedEvidence | undefined,
): boolean {
  if (expected === undefined) return true;
  if (expected.name !== undefined) {
    const name = (row.name ?? "").trimEnd();
    if (name !== expected.name.trimEnd()) return false;
  }
  if (expected.enabled !== undefined && row.enabled !== expected.enabled) {
    return false;
  }
  return true;
}

export function orderRulesRows<T extends { readonly id: string }>(
  rows: readonly T[],
  placement: RulesPlacement | null,
): T[] {
  const base = sortRows(rows);
  if (placement === null) return base;
  const target = base.find((row) => row.id === placement.id);
  if (target === undefined) return base;
  const rest = base.filter((row) => row !== target);
  if (placement.action === "add") return [target, ...rest];
  if (placement.action === "copy" && placement.sourceVisible) {
    const sourceIndex = rest.findIndex((row) => row.id === placement.sourceId);
    if (sourceIndex >= 0) {
      return [
        ...rest.slice(0, sourceIndex + 1),
        target,
        ...rest.slice(sourceIndex + 1),
      ];
    }
  }
  return base;
}

export class VersionRestart extends Error {
  constructor(readonly active: RulesActive) {
    super("rules inventory version changed");
  }
}

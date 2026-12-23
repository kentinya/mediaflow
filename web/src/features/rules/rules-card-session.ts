/** Addressable policy form subjects and the inventory position for Edit. */

import { isRulesObjectId } from "../../entities/rules/recognition-configuration";
import {
  RULE_FORM_FAMILIES,
  type RuleFormFamily,
} from "../../entities/rules/rules-form";
import type {
  RecognitionEntry,
  RecognitionReceipt,
} from "../../entities/rules/recognition-editor";

export type RulesCardSession =
  | { readonly mode: "create"; readonly family: RuleFormFamily }
  | {
      readonly mode: "copy";
      readonly family: RuleFormFamily;
      readonly sourceId: string;
    }
  | {
      readonly mode: "edit";
      readonly family: RuleFormFamily;
      readonly objectId: string;
    };

const FORM_FAMILIES: ReadonlySet<string> = new Set(RULE_FORM_FAMILIES);

function isFormFamily(value: unknown): value is RuleFormFamily {
  return typeof value === "string" && FORM_FAMILIES.has(value);
}

/**
 * The stable subject key of one card. A key change always means a different
 * subject, so every in-flight read, draft and evidence is fenced by it.
 */
export function rulesCardSubject(session: RulesCardSession): string {
  if (session.mode === "create") return `create|${session.family}`;
  if (session.mode === "copy")
    return `copy|${session.family}|${session.sourceId}`;
  return `edit|${session.family}|${session.objectId}`;
}

/**
 * Read the open-card intent from the inventory route search.
 *
 * A malformed or out-of-family `dialog`/`source` resolves to no card at all —
 * it never opens a form, never performs a read and never becomes authority.
 */
export function readRulesDialogSession(
  search: Record<string, unknown> | null | undefined,
  family: string,
): RulesCardSession | null {
  if (search === null || search === undefined) return null;
  const dialog = search["dialog"];
  if (dialog !== "create" && dialog !== "copy") return null;
  if (!isFormFamily(family)) return null;
  if (dialog === "create") return { mode: "create", family };
  const source = search["source"];
  if (typeof source !== "string" || !isRulesObjectId(source)) return null;
  return { mode: "copy", family, sourceId: source };
}

export function rulesDialogSearch(
  session: Exclude<RulesCardSession, { mode: "edit" }>,
): Record<string, string> {
  return {
    section: session.family,
    dialog: session.mode,
    ...(session.mode === "copy" ? { source: session.sourceId } : {}),
  };
}

/**
 * The inventory's own local presentation, remembered across the one route
 * change an Edit card makes (the workspace remounts behind the edit route).
 *
 * It holds only scroll position and the row entry that should receive focus after the card
 * closes. It is consumed once on return, never persisted and never travels
 * into the card.
 */
export interface RulesListMemory {
  readonly scrollY: number;
  readonly focusObjectId: string | null;
  /** The exact list control to receive focus after an Add/Copy/Save return. */
  readonly focusEntry?: string | null;
}

let rulesListMemory: RulesListMemory | null = null;

export function rememberRulesList(memory: RulesListMemory): void {
  rulesListMemory = memory;
}

export function peekRulesList(): RulesListMemory | null {
  return rulesListMemory;
}

/** Forget the remembered list presentation without reading it. */
export function clearRulesList(): void {
  rulesListMemory = null;
}

/**
 * One explicit direct-entry card opened through the retained edit/dialog URL.
 * The URL is replaced with its list address at once; the new list instance
 * consumes this memory once. A refresh starts a new runtime and shows the list.
 */
export type RulesDirectCard =
  | {
      readonly kind: "recognition";
      readonly entry: RecognitionEntry;
    }
  | { readonly kind: "recognition-view"; readonly id: string }
  | { readonly kind: "policy"; readonly session: RulesCardSession };

let directCard: RulesDirectCard | null = null;

export function rememberRulesDirectCard(card: RulesDirectCard): void {
  directCard = card;
}

export function peekRulesDirectCard(): RulesDirectCard | null {
  return directCard;
}

export function takeRulesDirectCard(): RulesDirectCard | null {
  const card = directCard;
  directCard = null;
  return card;
}

export function clearRulesDirectCard(): void {
  directCard = null;
}

export interface RulesConfirmedEvidence {
  readonly name?: string;
  readonly enabled?: boolean;
}

export interface RulesConfirmedTarget {
  readonly id: string;
  readonly action: "create" | "edit" | "copy" | "enable" | "disable" | "remove";
  readonly sourceId?: string | null;
  /** The submitted row values this command's own read-back must still match. */
  readonly expected?: RulesConfirmedEvidence;
}

export type RulesConfirmedCallback = (
  result: Exclude<RecognitionReceipt, { state: "UNRESOLVED" }>,
  target: RulesConfirmedTarget,
) => void;

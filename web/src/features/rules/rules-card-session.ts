/** Addressable policy form subjects and the inventory position for Edit. */

import { isRulesObjectId } from "../../shared/api/api-client";
import {
  RULE_FORM_FAMILIES,
  type RuleFormFamily,
} from "../../entities/rules/rules-form";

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

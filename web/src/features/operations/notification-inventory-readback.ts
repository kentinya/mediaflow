/**
 * Page-session coordination for Notification inventory reads that start
 * before a card leaves.
 *
 * A confirmed command starts its read-only inventory read at the moment its
 * business result is confirmed; the card exit only decides when the result is
 * presented. Missing opening failures use the same ownership so their list
 * read begins with the failure mark and is released when that card finishes
 * exiting. Handles and starters live only in this page session, scoped to the
 * authenticated principal, and are discarded when the principal changes.
 */

import { authStore } from "../../shared/api/auth-store";
import { registerPrincipalSessionDataCleaner } from "../../shared/auth/principal-session-data";
import type {
  NotificationDefinitionsPage,
  NotificationDeliveriesPage,
} from "../../entities/operations/notification";

export interface InventoryReadHandle<T> {
  readonly promise: Promise<T>;
  /** The value already unavailable to wait for, or null while still reading. */
  settled(): { readonly value: T } | null;
}

export function createInventoryReadHandle<T>(
  promise: Promise<T>,
): InventoryReadHandle<T> {
  let resolved: { readonly value: T } | null = null;
  const wrapped = promise.then(
    (value) => {
      resolved = { value };
      return value;
    },
    (error: unknown) => {
      throw error;
    },
  );
  return {
    promise: wrapped,
    settled: () => resolved,
  };
}

export type DefinitionInventoryRead = NotificationDefinitionsPage | null;

type Starter<T> = (id: string) => InventoryReadHandle<T> | null;

const definitionStarters = new Map<string, Starter<DefinitionInventoryRead>>();
const definitionHandles = new Map<
  string,
  InventoryReadHandle<DefinitionInventoryRead>
>();

function tokenKey(token: string | null): string {
  return token ?? "";
}

function scopedKey(token: string | null, id: string): string {
  return `${tokenKey(token)}|${authStore.getGeneration()}|${id}`;
}

export function registerDefinitionReadbackStarter(
  token: string | null,
  starter: Starter<DefinitionInventoryRead>,
): () => void {
  const key = tokenKey(token);
  definitionStarters.set(key, starter);
  return () => {
    if (definitionStarters.get(key) === starter) definitionStarters.delete(key);
  };
}

/** Start (or reuse) the one inventory read owned by this confirmed request. */
export function startConfirmedDefinitionReadback(
  token: string | null,
  id: string,
): InventoryReadHandle<DefinitionInventoryRead> | null {
  const key = scopedKey(token, id);
  const existing = definitionHandles.get(key);
  if (existing !== undefined) return existing;
  const starter = definitionStarters.get(tokenKey(token));
  if (starter === undefined) return null;
  const handle = starter(id);
  if (handle === null) return null;
  definitionHandles.set(key, handle);
  return handle;
}

/** Claim the already-started read when its card exit completes. */
export function takeDefinitionReadback(
  token: string | null,
  id: string | undefined,
): InventoryReadHandle<DefinitionInventoryRead> | null {
  if (id === undefined) return null;
  const key = scopedKey(token, id);
  const handle = definitionHandles.get(key) ?? null;
  definitionHandles.delete(key);
  return handle;
}

type MissingStarter = (id: string) => {
  readonly release: () => void;
} | null;

const missingStarters = new Map<string, MissingStarter>();
const missingEntries = new Map<
  string,
  {
    readonly release: () => void;
    readonly token: string | null;
    readonly generation: number;
  }
>();
let missingSequence = 0;

export function registerMissingReadbackStarter(
  token: string | null,
  starter: MissingStarter,
): () => void {
  const key = tokenKey(token);
  missingStarters.set(key, starter);
  return () => {
    if (missingStarters.get(key) === starter) missingStarters.delete(key);
  };
}

export function newNotificationReadbackId(): string {
  missingSequence += 1;
  return `readback-${Date.now().toString(36)}-${missingSequence}`;
}

/**
 * Begin the list reread when an explicit missing-object failure mark appears.
 * Returns the cleanup that releases the held list after that card exits.
 */
export function beginMissingDefinitionReadback(
  token: string | null,
  scope: string,
): (() => void) | null {
  const starter = missingStarters.get(tokenKey(token));
  if (starter === undefined) return null;
  const id = `${scope}:${newNotificationReadbackId()}`;
  const started = starter(id);
  if (started === null) return null;
  const key = scopedKey(token, id);
  const generation = authStore.getGeneration();
  missingEntries.set(key, { release: started.release, token, generation });
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    const entry = missingEntries.get(key);
    if (entry === undefined) return;
    missingEntries.delete(key);
    if (
      authStore.getGeneration() !== entry.generation ||
      authStore.getToken() !== entry.token
    ) {
      return;
    }
    entry.release();
  };
}

export type DeliveryPageRead = NotificationDeliveriesPage | null;

const deliveryStarters = new Map<string, Starter<DeliveryPageRead>>();
const deliveryHandles = new Map<
  string,
  InventoryReadHandle<DeliveryPageRead>
>();

function deliveryKey(token: string | null, subject: string): string {
  return `${tokenKey(token)}|${subject}`;
}

export function registerDeliveryReadbackStarter(
  token: string | null,
  subject: string,
  starter: Starter<DeliveryPageRead>,
): () => void {
  const key = deliveryKey(token, subject);
  deliveryStarters.set(key, starter);
  return () => {
    if (deliveryStarters.get(key) === starter) deliveryStarters.delete(key);
  };
}

export function startConfirmedDeliveryReadback(
  token: string | null,
  subject: string,
  id: string,
): InventoryReadHandle<DeliveryPageRead> | null {
  const scoped = `${deliveryKey(token, subject)}|${authStore.getGeneration()}|${id}`;
  const existing = deliveryHandles.get(scoped);
  if (existing !== undefined) return existing;
  const starter = deliveryStarters.get(deliveryKey(token, subject));
  if (starter === undefined) return null;
  const handle = starter(id);
  if (handle === null) return null;
  deliveryHandles.set(scoped, handle);
  return handle;
}

export function takeDeliveryReadback(
  token: string | null,
  subject: string,
  id: string | undefined,
): InventoryReadHandle<DeliveryPageRead> | null {
  if (id === undefined) return null;
  const key = `${deliveryKey(token, subject)}|${authStore.getGeneration()}|${id}`;
  const handle = deliveryHandles.get(key) ?? null;
  deliveryHandles.delete(key);
  return handle;
}

registerPrincipalSessionDataCleaner(() => {
  definitionHandles.clear();
  missingEntries.clear();
  deliveryHandles.clear();
});

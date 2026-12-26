import { z } from "zod";

import { inboxCommandSchema, type InboxCommand } from "@/domains/pilot/inbox/port";

import { readDraft, saveDraft } from "../../setup/setup-api";

export type SendCommand = Extract<InboxCommand, { kind: "send" }>;
/** Why a message waits for the person: a refusal of the port, `doubt` when it may have arrived all the same, or `untried`. */
export type Why = { code: string; words: string };
/**
 * One message that was sent off. It keeps its key until the server has said what became of it, so it can be sent again as
 * often as it takes and never arrives twice.
 */
export type Outgoing = {
  operationKey: string; command: SendCommand;
  /** It went off at least once. */ tried: boolean;
  /** While this stands it is sent no more by itself: the person decides. */ refused: Why | null;
  /** The id it has now, until the page shows it. */ sentAs: string | null;
};
/** What a person is writing in one place, and what is on its way from there. */
export type Outbox = { draft: string; entries: Outgoing[] };
/** A chat, or a person where there is no chat yet, as the address of the page has it. */
export type Place = `id=${string}` | `with=${string}`;
export const EMPTY: Outbox = { draft: "", entries: [] };
/** Something here would be lost with the tab. */
export const isUnsent = ({ draft, entries }: Outbox): boolean => draft !== "" || entries.some(({ sentAs }) => sentAs === null);

const sendSchema = inboxCommandSchema.refine((command): command is SendCommand => command.kind === "send");
const outboxSchema = z.strictObject({
  draft: z.string(),
  entries: z.array(z.strictObject({
    operationKey: z.uuid(), command: sendSchema, tried: z.boolean(), refused: z.strictObject({ code: z.string(), words: z.string() }).nullable(), sentAs: z.string().nullable(),
  })),
});
const allSchema = z.record(z.string(), outboxSchema);

/**
 * All places of one account, kept for this tab with whatever else that account typed. So they go with it, when that person signs
 * out or somebody else signs in. A browser that keeps nothing still sends, but what waits there goes with the page.
 */
const SLOT = "inbox:v1";
function readAll(accountId: string): Record<string, Outbox> {
  try {
    return allSchema.parse(JSON.parse(readDraft(accountId, SLOT) ?? "{}"));
  } catch {
    return {};
  }
}

export const openOutbox = (accountId: string, place: Place): Outbox => readAll(accountId)[place] ?? EMPTY;

export function keepOutbox(accountId: string, place: Place, { draft, entries }: Outbox): void {
  const waiting = entries.filter(({ sentAs }) => sentAs === null);
  const all = { ...readAll(accountId), [place]: { draft, entries: waiting } };
  if (!isUnsent({ draft, entries })) delete all[place];
  saveDraft(accountId, SLOT, Object.keys(all).length === 0 ? null : JSON.stringify(all));
}

export const doubt = (words = "We didn’t get an answer to this, so it may have arrived already."): Why => ({ code: "doubt", words });
/** Leaves everything that has no answer to the person, in place of sending it by itself. */
export const asked = ({ draft, entries }: Outbox): Outbox => ({
  draft, entries: entries.map((entry) => (entry.refused !== null || entry.sentAs !== null ? entry : { ...entry, refused: entry.tried ? doubt() : { code: "untried", words: "This wasn’t sent." } })),
});
/** It is not at the other person's, and nothing is on its way there. */
const isStillHere = ({ tried, refused, sentAs }: Outgoing) => sentAs === null && (refused === null ? !tried : refused.code !== "doubt");
/** Those that wait behind this one and were never sent. */
export const behind = (entries: readonly Outgoing[], entry: Outgoing) => entries.slice(entries.indexOf(entry) + 1).filter((one) => one.refused === null && isStillHere(one));

const together = (...words: (string | null)[]) => words.filter(Boolean).join("\n");

/** Takes everything from one place to another as it is, in front of what waits there, and answers with all that is there then. */
export function moveOutbox(accountId: string, from: Place, to: Place, { draft, entries }: Outbox): Outbox {
  const there = openOutbox(accountId, to);
  const all = { draft: together(draft, there.draft), entries: [...entries, ...there.entries] };
  keepOutbox(accountId, from, EMPTY);
  keepOutbox(accountId, to, all);
  return all;
}

/**
 * Takes the words from a place where nothing can go out any more to the draft of another one, and answers with what stays: what
 * may have arrived, because it would be there twice, and what has no words.
 */
export function carryWords(accountId: string, { draft, entries }: Outbox, to: Place): Outbox {
  const goes = (entry: Outgoing) => isStillHere(entry) && entry.command.text !== null;
  const there = openOutbox(accountId, to);
  keepOutbox(accountId, to, { ...there, draft: together(there.draft, ...entries.filter(goes).map(({ command }) => command.text), draft) });
  return { draft: "", entries: entries.filter((entry) => !goes(entry)) };
}
/** Takes one out to be changed. Those behind it come along: they must not arrive before it. */
export function toChange({ draft, entries }: Outbox, entry: Outgoing): Outbox {
  const out = [entry, ...behind(entries, entry)];
  return { draft: together(...out.map(({ command }) => command.text), draft), entries: entries.filter((one) => !out.includes(one)) };
}

/** Whose answer is awaited now, on a page that may have been left since. */
const underway = new Set<string>();
const listeners = new Set<() => void>();
export function onUnsentChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const setOff = (operationKey: string): void => void underway.add(operationKey);
/** The answer is in. One that arrived after its page was left goes from here, and nothing else does: there may be a newer draft. */
export function answered(accountId: string, place: Place, operationKey: string, forget: boolean): void {
  underway.delete(operationKey);
  if (forget) {
    const { draft, entries } = openOutbox(accountId, place);
    keepOutbox(accountId, place, { draft, entries: entries.filter((entry) => entry.operationKey !== operationKey) });
  }
  for (const listener of listeners) listener();
}

/** Where a message of this account is not settled, and whether it waits for the person there. One that has just been sent is no news yet. */
export const unsentPlaces = (accountId: string): { place: string; asks: boolean }[] => Object.entries(readAll(accountId))
  .filter(([, { entries }]) => entries.length > 0 && !underway.has(entries[0].operationKey))
  .map(([place, { entries }]) => ({ place, asks: place.startsWith("with=") || entries[0].refused !== null }));

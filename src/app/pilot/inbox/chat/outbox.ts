import { z } from "zod";

import { inboxCommandSchema, type InboxCommand } from "@/domains/pilot/inbox/port";

import { readDraft, saveDraft } from "../../setup/setup-api";

export type SendCommand = Extract<InboxCommand, { kind: "send" }>;
/**
 * One message that was sent off. It keeps its key until the server has said what became of it, so it can be sent again as
 * often as it takes and never arrives twice.
 */
export type Outgoing = {
  operationKey: string; command: SendCommand;
  /** Why it was not taken, or why the person is asked first. It is sent no more by itself. */ refused: string | null;
  /** The id it has now, until the page shows it. */ sentAs: string | null;
};
/** What a person is writing in one place, and what is on its way from there. */
export type Outbox = { draft: string; entries: Outgoing[] };
/** A chat, or a person where there is no chat yet, as the address of the page has it. */
export type Place = `id=${string}` | `with=${string}`;
export const EMPTY: Outbox = { draft: "", entries: [] };

const sendSchema = inboxCommandSchema.refine((command): command is SendCommand => command.kind === "send");
const outboxSchema = z.strictObject({
  draft: z.string(),
  entries: z.array(z.strictObject({ operationKey: z.uuid(), command: sendSchema, refused: z.string().nullable(), sentAs: z.string().nullable() })),
});
const allSchema = z.record(z.string(), outboxSchema);

/**
 * All places of one account, kept for this tab with whatever else that account typed. So they go with it, when that person signs
 * out or somebody else signs in. A browser that keeps nothing still sends: it only forgets on a reload.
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
  if (draft === "" && waiting.length === 0) delete all[place];
  saveDraft(accountId, SLOT, Object.keys(all).length === 0 ? null : JSON.stringify(all));
}

const together = (...words: (string | null)[]) => words.filter(Boolean).join("\n");

/** Takes everything from one place to another as it is, in front of what waits there, and answers with all that is there then. */
export function moveOutbox(accountId: string, from: Place, to: Place, { draft, entries }: Outbox): Outbox {
  const there = openOutbox(accountId, to);
  const all = { draft: together(draft, there.draft), entries: [...entries, ...there.entries] };
  keepOutbox(accountId, from, EMPTY);
  keepOutbox(accountId, to, all);
  return all;
}

/** Takes the words that can't go out from here to the draft of another place, and answers with what stays. */
export function carryWords(accountId: string, { draft, entries }: Outbox, to: Place): Outbox {
  const goes = ({ refused, command }: Outgoing) => refused !== null && command.text !== null && command.photos.length === 0;
  const there = openOutbox(accountId, to);
  keepOutbox(accountId, to, { ...there, draft: together(there.draft, ...entries.filter(goes).map(({ command }) => command.text), draft) });
  return { draft: "", entries: entries.filter((entry) => !goes(entry)) };
}
export const withWords = (box: Outbox, words: string | null): string => together(words, box.draft);

/** Where a message of this account was not sent yet. */
export const unsentPlaces = (accountId: string): string[] => Object.entries(readAll(accountId)).filter(([, { entries }]) => entries.length > 0).map(([place]) => place);

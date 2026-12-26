import { z } from "zod";

import { inboxCommandSchema, type InboxCommand } from "@/domains/pilot/inbox/port";

export type SendCommand = Extract<InboxCommand, { kind: "send" }>;
/**
 * One message that was sent off. It keeps its key until the server has said what became of it, so it can be sent again as
 * often as it takes and never arrives twice.
 */
export type Outgoing = {
  operationKey: string; command: SendCommand;
  /** Why it was not taken. It is sent no more by itself. */ refused: string | null;
  /** The id it has now, until the page shows it. */ sentAs: string | null;
};
/** What a person is writing in one place, and what is on its way from there. */
export type Outbox = { draft: string; entries: Outgoing[] };
export const EMPTY: Outbox = { draft: "", entries: [] };

const sendSchema = inboxCommandSchema.refine((command): command is SendCommand => command.kind === "send");
const outboxSchema = z.strictObject({
  draft: z.string(),
  entries: z.array(z.strictObject({ operationKey: z.uuid(), command: sendSchema, refused: z.string().nullable(), sentAs: z.string().nullable() })),
});

/** `place` is the chat, or the person where there is no chat yet. */
const keyOf = (accountId: string, place: string) => `terroir:inbox:v1:${accountId}:${place}`;

/** Kept for this tab alone, and apart for each account. A browser that keeps nothing still sends: it only forgets on a reload. */
export function openOutbox(accountId: string, place: string): Outbox {
  try {
    const stored = sessionStorage.getItem(keyOf(accountId, place));
    const { draft, entries } = stored === null ? EMPTY : outboxSchema.parse(JSON.parse(stored));
    return { draft, entries: entries.filter(({ sentAs }) => sentAs === null) };
  } catch {
    return EMPTY;
  }
}

export function keepOutbox(accountId: string, place: string, box: Outbox): void {
  try {
    if (box.draft === "" && box.entries.length === 0) sessionStorage.removeItem(keyOf(accountId, place));
    else sessionStorage.setItem(keyOf(accountId, place), JSON.stringify(box));
  } catch {
    // Full or switched off. The page still has it.
  }
}

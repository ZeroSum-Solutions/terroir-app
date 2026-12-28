import { z } from "zod";

import { inboxCommandSchema, isInboxRefusal, provesNothingDone, type InboxCommand } from "@/domains/pilot/inbox/port";

import { INBOX_SLOT, readDraft, saveDraft } from "../../setup/setup-api";
import type { ResultOf, Sent } from "../inbox-api";

export type SendCommand = Extract<InboxCommand, { kind: "send" }>;
/** Why a message waits for the person: a refusal of the port, `doubt` when it may have arrived all the same, or `untried`. */
export type Why = { code: string; words: string };
/**
 * One message that was sent off. It keeps its key until the server has said what became of it, so it can be sent again as
 * often as it takes and never arrives twice.
 */
export type Outgoing = {
  operationKey: string; command: SendCommand;
  /** It went off, and may have arrived. */ tried: boolean;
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
 * All places of one account, kept for this tab with whatever else that account typed. So they go with it when that person signs out
 * or somebody else signs in, and also as soon as this tab hears that nobody is signed in. A browser that keeps nothing still sends,
 * but what waits there goes with the page.
 */
function readAll(accountId: string): Record<string, Outbox> {
  try {
    return allSchema.parse(JSON.parse(readDraft(accountId, INBOX_SLOT) ?? "{}"));
  } catch {
    return {};
  }
}

export const openOutbox = (accountId: string, place: Place): Outbox => readAll(accountId)[place] ?? EMPTY;

export function keepOutbox(accountId: string, place: Place, { draft, entries }: Outbox): void {
  const waiting = entries.filter(({ sentAs }) => sentAs === null);
  const all = { ...readAll(accountId), [place]: { draft, entries: waiting } };
  if (!isUnsent({ draft, entries })) delete all[place];
  saveDraft(accountId, INBOX_SLOT, Object.keys(all).length === 0 ? null : JSON.stringify(all));
}

export const doubt = (words = "We didn’t get an answer to this, so it may have arrived already."): Why => ({ code: "doubt", words });
/** Leaves everything that has no answer to the person, in place of sending it by itself. */
export const asked = ({ draft, entries }: Outbox): Outbox => ({
  draft, entries: entries.map((entry) => (entry.refused !== null || entry.sentAs !== null ? entry : { ...entry, refused: entry.tried ? doubt() : { code: "untried", words: "This wasn’t sent." } })),
});
/** It is not at the other person's, and nothing is on its way there. */
const isStillHere = ({ tried, sentAs }: Outgoing) => sentAs === null && !tried;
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

/** The answers that say a profile was closed, or may have been, and its keys with it. A message that went off before may have arrived. */
const KEYS_GONE: Readonly<Record<string, string>> = {
  PEOPLE_NOT_JOINED: "Your profile was closed before we got an answer, so this may have arrived already.",
  INBOX_NOT_FOUND: "This chat isn’t there any more, and we got no answer before that, so this may have arrived already.",
  INBOX_PROFILE_CHANGED: "You have a new profile since you wrote this, so it may have arrived already from the one before.",
};

/**
 * What an answer means for a message: it arrived, or it waits for the person and why. Null when it may still have arrived and can
 * go again by itself. `wasTried` is whether it had gone off before without a clear answer: then a word from something in front of
 * the server proves nothing, and neither does a closed profile, because the keys go with it. A message into a chat doesn't say which
 * profile it is from, so after a new profile its answer is that the chat isn't there.
 */
export function outcomeOf(sent: Sent<ResultOf<SendCommand>>, wasTried: boolean, to: SendCommand["to"]["kind"]): Pick<Outgoing, "tried" | "refused" | "sentAs"> | null {
  if (sent.ok) return { tried: true, refused: null, sentAs: sent.value.messageId };
  const { code, words } = sent;
  if (code === "unknown") return null;
  // No other try changes that. It says nothing of a try before it.
  if (code === "SETUP_ACTOR_DISABLED") {
    return { tried: wasTried, sentAs: null, refused: { code, words: `This account is turned off, ${wasTried ? "and we got no answer before that, so this may have arrived already." : "so this wasn’t sent."}` } };
  }
  const isWord = !isInboxRefusal(code) || (Object.hasOwn(KEYS_GONE, code) && (code !== "INBOX_NOT_FOUND" || to === "chat"));
  if (!isWord && !provesNothingDone(code)) return null;
  if (isWord && wasTried) return { tried: true, sentAs: null, refused: { ...doubt(KEYS_GONE[code]), ...(code === "INBOX_PROFILE_CHANGED" ? { code } : null) } };
  return { tried: false, sentAs: null, refused: { code, words } };
}

/** Every try whose answer is awaited now. Its page may have been left since, and the next page may have sent the same message again. */
const underway = new Set<{ operationKey: string; answer: Promise<unknown> }>();
export type Answered = { accountId: string; operationKey: string; command: SendCommand; sent: Sent<ResultOf<SendCommand>>; /** Null when it isn't settled. */ outcome: ReturnType<typeof outcomeOf> };
const listeners = new Set<(answered: Answered | null) => void>();
/** Told of every answer, also to a message whose page was left, and with null when a place was changed that has no page now. */
export function onUnsentChange(listener: (answered: Answered | null) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const tell = (answer: Answered | null) => { for (const listener of listeners) listener(answer); };
/** Says that a try went off, and answers with what says that its own answer is in. */
export function setOff(operationKey: string, answer: Promise<unknown>): () => void {
  const one = { operationKey, answer };
  underway.add(one);
  return () => { underway.delete(one); };
}
/** Waits until nothing is on its way, from whatever page it went off. A first message that comes after a no would take it back. */
export const settled = async (): Promise<void> => void await Promise.all([...underway].map(({ answer }) => answer));
/** For a list, where the place has no page: leaves what waits there to the person, and waits for what is on its way. */
export async function restPlace(accountId: string, place: Place): Promise<void> {
  keepOutbox(accountId, place, asked(openOutbox(accountId, place)));
  tell(null);
  await settled();
}
export function emptyPlace(accountId: string, place: Place): void {
  keepOutbox(accountId, place, EMPTY);
  tell(null);
}
/** The answer is in. What it means is kept with the message, wherever that waits now, and nothing else there changes: there may be a newer draft. */
export function answered(answer: Answered): void {
  const { accountId, operationKey, outcome } = answer;
  const at = Object.entries(readAll(accountId)).find(([, { entries }]) => entries.some((entry) => entry.operationKey === operationKey));
  if (at && outcome) keepOutbox(accountId, at[0] as Place, withOutcome(at[1], operationKey, outcome));
  tell(answer);
}
/** Once it has arrived, nothing changes that: the answer to an earlier try can come later. */
export const withOutcome = ({ draft, entries }: Outbox, operationKey: string, outcome: Partial<Outgoing>): Outbox =>
  ({ draft, entries: entries.map((entry) => (entry.operationKey === operationKey && entry.sentAs === null ? { ...entry, ...outcome } : entry)) });

/** A place with something that is not settled: it waits for the person there, was never sent, or may have arrived. */
export type Unsettled = { place: string; how: "asks" | "untried" | "doubt"; /** How the first one begins. */ words: string | null };
/** Where messages of this account are not settled. One that has just been sent is no news yet. What waits behind it is. */
export const unsentPlaces = (accountId: string): Unsettled[] => Object.entries(readAll(accountId)).flatMap(([place, { entries }]) => {
  const waiting = entries.filter((entry) => ![...underway].some(({ operationKey }) => operationKey === entry.operationKey));
  if (waiting.length === 0) return [];
  const how = place.startsWith("with=") || entries.some(({ refused }) => refused !== null) ? "asks" : waiting.some(({ tried }) => !tried) ? "untried" : "doubt";
  return [{ place, how, words: waiting[0].command.text }];
});

import type { FailureCode } from "./failure-codes";

type Note = (error: unknown, code?: FailureCode | null) => void;

let connected: Note | null = null;

/**
 * `noteFailure` for code that live database suites also load. Those suites may
 * not reach the global object, where the observer keeps its request store, so
 * this module does not: `note-failure.ts` connects itself here when a route
 * loads it. A route that relies on this must import `noteFailure`; without it
 * the record falls back to the upstream call, and the answer is the same.
 */
export const noteSharedFailure: Note = (error, code = null) => connected?.(error, code);

export function connectNotes(note: Note): void {
  connected = note;
}

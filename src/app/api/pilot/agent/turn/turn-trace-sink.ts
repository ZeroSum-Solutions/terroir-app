import type { TurnTraceRecord } from "@/domains/agents/conversation/turn-trace";

/** Where a turn's line goes. The default writes to this server's own output; tests keep it in memory. Nothing leaves the server. */
export type TurnTraceSink = Readonly<{ write(record: TurnTraceRecord): void }>;

export const logTraceSink: TurnTraceSink = { write: (record) => console.info(JSON.stringify(record)) };

export function memoryTraceSink(): TurnTraceSink & { readonly records: TurnTraceRecord[] } {
  const records: TurnTraceRecord[] = [];
  return { records, write: (record) => { records.push(record); } };
}

/** 12 random characters. Not a record id, and made from nothing. */
export function newTraceId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A broken sink never changes what the person gets. */
export function writeTrace(sink: TurnTraceSink, record: () => TurnTraceRecord): void {
  try {
    sink.write(record());
  } catch { /* The line is lost, not the answer. */ }
}

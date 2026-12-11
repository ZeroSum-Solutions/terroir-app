import { expect } from "@playwright/test";
import type { Facts } from "./contract";
export function appended<T extends { id: string }>(before: T[], after: T[]) {
  const old = new Set(before.map(row => row.id)); return after.filter(row => !old.has(row.id));
}
export function oneOperation(before: Facts, after: Facts, key: string, kind?: string) {
  const rows = after.operations.filter(row => row.key === key);
  expect(rows.length, "One actual operation per retained key").toBe(1);
  expect(before.operations.some(row => row.key === key)).toBe(false);
  if (kind) expect(rows[0].kind).toBe(kind);
  return rows[0];
}
export function totalPackages(facts: Facts) { return facts.balances.reduce((n, row) => n + row.quantity, 0); }
export function openMl(facts: Facts) { return facts.bottles.filter(b => b.status === "open" && !b.retired).reduce((n, b) => n + b.ml, 0); }
export function exceptionCounts(facts: Facts) {
  const result = { all: 0, unlinked_sales: 0, unmatched_pours: 0, reversed_links: 0, ambiguous_revisions: 0, commercial_status: 0, undone_pours: 0 };
  const pours = facts.events.filter(e => e.kind === "pour");
  const undone = new Set(facts.events.flatMap(e => e.reversesId ? [e.reversesId] : []));
  const linked = new Set(facts.links.map(l => l.eventId));
  for (const o of facts.observations) {
    const family = (source: string) => ["synthetic_csv_v1", "synthetic_csv_v2"].includes(source) ? "synthetic_csv" : source;
    const revisions = new Set(facts.observations.filter(p => p.sourceEventId === o.sourceEventId && family(p.sourceSystem) === family(o.sourceSystem)).map(p => p.revision));
    const link = facts.links.find(l => l.observationId === o.id);
    const ambiguous = revisions.size > 1;
    result.all++; if (ambiguous) result.ambiguous_revisions++;
    if (o.status !== "sale") result.commercial_status++;
    if (!ambiguous && o.status === "sale" && !link) result.unlinked_sales++;
    if (link && undone.has(link.eventId)) result.reversed_links++;
  }
  for (const pour of pours.filter(p => !linked.has(p.id))) {
    result.all++; if (undone.has(pour.id)) result.undone_pours++; else result.unmatched_pours++;
  }
  return result;
}
export function availability(facts: Facts) {
  const rows = new Map<string, { sealed: number | null; prepared: number; open: number; ml: number }>();
  const get = (key: string) => { const value = rows.get(key) ?? { sealed: null, prepared: 0, open: 0, ml: 0 }; rows.set(key, value); return value; };
  for (const balance of facts.balances) { const row = get(`${balance.packageId}:${balance.locationId}`); row.sealed = (row.sealed ?? 0) + balance.quantity; }
  for (const bottle of facts.bottles.filter(b => !b.retired && b.status !== "closed")) {
    const row = get(`${bottle.packageId}:${bottle.locationId}`);
    if (bottle.status === "sealed") row.prepared++; else { row.open++; row.ml += bottle.ml; }
  }
  return rows;
}
export function parseCsv(raw: string) {
  const rows: string[][] = []; let row: string[] = [], value = "", quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') { if (quoted && raw[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; }
    else if (!quoted && c === ",") { row.push(value); value = ""; }
    else if (!quoted && c === "\n") { row.push(value.replace(/\r$/, "")); rows.push(row); row = []; value = ""; }
    else value += c;
  }
  if (quoted) throw new Error("Incomplete exported CSV quoting");
  if (row.length || value) { row.push(value); rows.push(row); }
  const header = rows.shift(); if (!header || new Set(header).size !== header.length) throw new Error("Invalid exported CSV header");
  return rows.map(values => { if (values.length !== header.length) throw new Error("Incomplete exported CSV row"); return Object.fromEntries(header.map((key, i) => [key, values[i]])); });
}

export function reviewedImportMatches(expected: { disposition: string; packageId: string | null; quantityMl: string }, source: Record<string, string> | undefined, row: Facts["importRows"][number], observations: Facts["observations"]) {
  if (!source || row.disposition !== expected.disposition || row.packageId !== expected.packageId) return false;
  if (expected.disposition !== "accepted") return row.ml === null && row.observationId === null && row.packageId === null;
  if (row.ml !== Number(expected.quantityMl) || row.observationId === null) return false;
  const matches = observations.filter(o => o.id === row.observationId);
  return matches.length === 1 && matches[0].ml === row.ml && matches[0].packageId === row.packageId
    && matches[0].sourceSystem === "synthetic_csv_v1" && matches[0].sourceEventId === source.source_event_id
    && matches[0].revision === source.source_revision && matches[0].status === source.financial_status;
}

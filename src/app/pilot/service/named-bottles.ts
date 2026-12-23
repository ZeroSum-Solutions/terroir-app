import { readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { readServiceForm } from "@/domains/custody/service-form";
import type { StockWorkspace } from "@/domains/custody/stock-read";
import { readSent } from "@/domains/custody/service-sent";
import { sentStorage } from "./write-off/use-service-sent";
import { operationStorage } from "./use-physical-operation";

/** Every bottle this device's Service entries refer to: the last entry sent, any other still without an answer or a mark, the chosen bottle, then the kept entries. */
export function serviceNamedBottles({ actorUserId, scope }: StockWorkspace): string[] {
  const storage = operationStorage();
  const ids: string[] = [];
  const read = readPhysicalJournal(storage, actorUserId, scope, "service");
  const request = read.ok ? read.journal?.request : undefined;
  if (request?.action === "service" || request?.action === "write_off" || request?.action === "comp") ids.push(request.command.bottleId);
  try {
    for (const { request, outcome } of readSent(sentStorage(), actorUserId, scope).records) if (!outcome && (request.action === "service" || request.action === "write_off")) ids.push(request.command.bottleId);
  } catch { /* The screen says so when a record can't be read. */ }
  try {
    const form = readServiceForm(storage, actorUserId, scope);
    if (form) ids.push(...(form.selectedId ? [form.selectedId] : []), ...Object.keys(form.forms));
  } catch { /* An unreadable record is reported by the editor; it names no bottle here. */ }
  return [...new Set(ids)];
}

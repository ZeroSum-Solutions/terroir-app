"use client";
import { useState } from "react";
import type { CustodyScope } from "@/domains/custody/contract";
import type { PosWorkspace } from "@/domains/pilot/pos/contract";
import { posImportKey, readPosImportRecovery } from "@/domains/pilot/pos/import-recovery";
import { readV2Recovery, v2RecoveryKey } from "@/domains/pilot/pos/import-v2-recovery";
import { mappingRecoveryKey, readMappingRecovery } from "@/domains/pilot/pos/mapping-recovery";
import { posStorage } from "@/domains/pilot/pos/recovery";
import { PosImportPanel } from "./pos-import-panel";
import { PosMappingImportPanel } from "./pos-mapping-import-panel";
import { PosMappingPanel } from "./pos-mapping-panel";

type Props = { actorUserId: string; scope: CustodyScope; enabled: boolean; priorRevisions: PosWorkspace["observations"]; onConfirmed: () => void };
type Kept = { import: boolean; mapping: boolean; mappingImport: boolean };

/** Which test file tools hold a send this browser never saw confirmed. A record that can't be read counts too. */
export function keptTestFiles(actorUserId: string, scope: CustodyScope): Kept {
  const storage = posStorage();
  function kept(key: string, read: () => { journal: { status: string } | null }) {
    try { if (!storage || storage.getItem(key) === null) return false; } catch { return false; }
    try { return read().journal?.status === "uncertain"; } catch { return true; }
  }
  return {
    import: kept(posImportKey(actorUserId, scope), () => readPosImportRecovery(actorUserId, scope, storage)),
    mapping: kept(mappingRecoveryKey(actorUserId, scope), () => readMappingRecovery(actorUserId, scope, storage)),
    mappingImport: kept(v2RecoveryKey(actorUserId, scope), () => readV2Recovery(actorUserId, scope, storage)),
  };
}

export function PosTestFiles({ actorUserId, scope, enabled, priorRevisions, onConfirmed }: Props) {
  const [seen, setSeen] = useState(() => ({ enabled, priorRevisions, kept: keptTestFiles(actorUserId, scope) }));
  // Each new sales read looks again for unfinished sends. A tool already on screen stays after its send is
  // settled, so the outcome can be seen and cleared; turning the tools off keeps only what is unfinished then.
  if (seen.enabled !== enabled || seen.priorRevisions !== priorRevisions) {
    const now = keptTestFiles(actorUserId, scope), old = seen.kept;
    setSeen({ enabled, priorRevisions, kept: seen.enabled !== enabled ? now
      : { import: old.import || now.import, mapping: old.mapping || now.mapping, mappingImport: old.mappingImport || now.mappingImport } });
  }
  const show = enabled ? { import: true, mapping: true, mappingImport: true } : seen.kept;
  if (!show.import && !show.mapping && !show.mappingImport) return null;
  return <details open={!enabled || undefined} className="rounded-card border border-rule bg-surface px-md shadow-card">
    <summary className="flex min-h-12 cursor-pointer items-center rounded-[14px] text-control focus-ring">{enabled ? "Test sales files" : "Unfinished test sales file"}</summary>
    <div className="space-y-sm pb-md">
      <p className="text-control text-grey">{enabled
        ? "For setup and testing only. These tools read Terroir’s own made-up sales files. They can’t read a file from your till, and nothing here changes stock."
        : "A made-up test file was sent from this device and its result isn’t known yet. Open it to check and finish. Nothing here changes stock."}</p>
      {show.import && <PosImportPanel recoveryOnly={!enabled} actorUserId={actorUserId} scope={scope} onConfirmed={onConfirmed} />}
      {show.mapping && <PosMappingPanel recoveryOnly={!enabled} actorUserId={actorUserId} scope={scope} />}
      {show.mappingImport && <PosMappingImportPanel recoveryOnly={!enabled} actorUserId={actorUserId} scope={scope} priorRevisions={priorRevisions} onConfirmed={onConfirmed} />}
    </div>
  </details>;
}

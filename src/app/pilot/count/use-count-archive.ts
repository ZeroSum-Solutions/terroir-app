import { startTransition, useEffect, useState, type RefObject } from "react";
import { countConflictSnapshotCurrent, readCountConflictSnapshot, type CountConflictSnapshot } from "@/domains/custody/count-attempt";
import type { CountForm } from "@/domains/custody/count-form";
import { canonicalPhysicalRequest, type PhysicalRequest } from "@/domains/custody/physical-request";
import { operationStorage } from "../service/use-physical-operation";

type Gate = { binding: string | null; state: "unverified" | "absent" | "present" | "error"; snapshot?: CountConflictSnapshot };

/** A different set of numbers kept beside a sent count. Until it was read, or found absent, nothing in the count goes on. */
export function useCountArchive({ actorUserId, form, attempt, generation, identityCurrent, say }: {
  actorUserId: string; form: CountForm | null; attempt: Extract<PhysicalRequest, { action: "count" }> | null; generation: RefObject<number>;
  identityCurrent: (epoch: number) => boolean; say: (notice: { message: string; tone: "risk" | "retained" }) => void;
}) {
  const [archiveGate, setArchiveGate] = useState<Gate>({ binding: null, state: "unverified" });
  const archiveBinding = form && attempt ? JSON.stringify([actorUserId, form.session.scope, form.session, canonicalPhysicalRequest(attempt)]) : null;
  const archiveBlocked = archiveBinding !== null && (archiveGate.binding !== archiveBinding || archiveGate.state === "unverified" || archiveGate.state === "error");
  const conflictingForm = archiveGate.binding === archiveBinding && archiveGate.state === "present" ? archiveGate.snapshot?.form : null;
  function archiveCurrent(epoch = generation.current) {
    if (!identityCurrent(epoch)) return false;
    if (archiveBinding === null) return true;
    try {
      if (archiveBlocked || !archiveGate.snapshot || !countConflictSnapshotCurrent(operationStorage(), archiveGate.snapshot, () => identityCurrent(epoch))) throw new Error("archive_unverified");
      return true;
    } catch { if (identityCurrent(epoch)) setArchiveGate({ binding: archiveBinding, state: "error" }); return false; }
  }
  useEffect(() => {
    const epoch = generation.current;
    if (!form || !attempt || !identityCurrent(epoch)) return;
    try {
      const token = readCountConflictSnapshot(operationStorage(), form, attempt);
      if (!identityCurrent(epoch)) return;
      startTransition(() => setArchiveGate({ binding: archiveBinding, state: token.raw === null ? "absent" : "present", snapshot: token }));
    } catch { if (identityCurrent(epoch)) startTransition(() => setArchiveGate({ binding: archiveBinding, state: "error" })); }
  }, [form, attempt, archiveBinding, identityCurrent, generation]);
  function retryReadingArchive() {
    const epoch = generation.current;
    if (!form || !attempt || !identityCurrent(epoch)) return;
    try {
      const token = readCountConflictSnapshot(operationStorage(), form, attempt);
      if (!identityCurrent(epoch)) return;
      setArchiveGate({ binding: archiveBinding, state: token.raw === null ? "absent" : "present", snapshot: token });
      say({ message: "Both saved counts were checked. Nothing was changed.", tone: "retained" });
    } catch { if (identityCurrent(epoch)) { setArchiveGate({ binding: archiveBinding, state: "error" }); say({ message: "The saved counts still can’t be checked. Nothing was changed.", tone: "risk" }); } }
  }
  return { archiveGate, setArchiveGate, archiveBinding, archiveBlocked, conflictingForm, archiveCurrent, retryReadingArchive };
}

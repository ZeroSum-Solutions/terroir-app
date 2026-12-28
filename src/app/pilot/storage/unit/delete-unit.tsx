"use client";

import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import type { StorageUnit } from "@/domains/pilot/storage/port";
import { CARD, useLeaveGuard } from "../../setup/setup-api";
import { losing } from "../unit-words";
import type { Command } from "../use-storage";

/**
 * Asks once more before the map goes. The bottles never go: it says how many lose their slot, and where they stay. `command` belongs to
 * the page, because a page that is read again meanwhile finds nothing any more, and the good answer still has to arrive.
 */
export function DeleteUnit({ command, unit: opened, done, onDeleted, onClose }: {
  command: Command; unit: StorageUnit; /** It is deleted, and the next page is on its way. */ done: boolean; onDeleted: () => void;
  /** With whether the page has to read again what is saved. */ onClose: (again: boolean) => void;
}) {
  /** The person agrees to what they read here. When a later read finds more in it, the server refuses this one. */
  const [unit] = useState(opened);
  const { send, resend, clear, busy, problem, unsure } = command;
  const title = useRef<HTMLHeadingElement>(null);
  const answer = useRef<HTMLParagraphElement>(null);
  useLeaveGuard(busy);
  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => { if (problem) answer.current?.focus(); }, [problem]);

  async function confirm() {
    if (await (unsure ? resend() : send({ kind: "delete_unit", unitId: unit.unitId, expectedVersion: unit.unitVersion, takesOut: unit.filled }))) onDeleted();
  }
  return (
    <section className={`${CARD} grid gap-md`}>
      <h2 ref={title} tabIndex={-1} className="wrap-anywhere font-serif text-subheading outline-none">Delete {unit.name}?</h2>
      <p className="text-control">
        {unit.filled === 0 ? "No bottle has a slot in it." : losing(unit.filled, unit.place.path)}
        {unit.photo ? " Its photo goes too." : ""} You can’t undo this.
      </p>
      {problem ? <p ref={answer} tabIndex={-1} role="alert" className="rounded-md bg-risk-wash p-sm text-control text-risk-ink outline-none">{problem.words}</p> : null}
      <div className="flex flex-wrap gap-sm">
        <PressButton tone="danger" busy={busy || done} onClick={confirm}>{done ? "Deleted" : busy ? "Deleting…" : unsure ? "Send again" : "Delete it"}</PressButton>
        <PressButton disabled={busy || done} onClick={() => { clear(); onClose(problem !== null); }}>{problem ? "See what is saved" : "Keep it"}</PressButton>
      </div>
    </section>
  );
}

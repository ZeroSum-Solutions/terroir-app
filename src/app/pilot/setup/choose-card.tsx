import type { ReactNode } from "react";
import { CARD } from "./setup-api";

/** Shown instead of a page when the link names a place the person does not own: nothing opens until they pick. */
export function ChooseCard({ label, noun, children }: { label: string; noun: string; children: ReactNode }) {
  return (
    <section className={CARD}>
      <h2 className="font-serif text-subheading">Choose a {noun}</h2>
      <p className="mt-xs text-control text-ink-soft">This link names a {noun} you can&apos;t open here. Pick one of yours to go on.</p>
      <label className="mt-md block text-control">{label}{children}</label>
    </section>
  );
}

import type { ReactNode } from "react";

/** A group of parts. */
export function Parts({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="grid gap-md border-t border-rule pt-md">
      <div>
        <h3 className="font-serif text-subheading font-bold">{title}</h3>
        {hint ? <p className="text-control text-ink-soft">{hint}</p> : null}
      </div>
      <div className="grid gap-lg">{children}</div>
    </section>
  );
}

/** One part or one source. */
export function Part({ kind, number, children }: { kind: "part" | "source"; number: number; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 gap-sm">
      <legend className="text-control font-semibold">{kind === "part" ? "Part" : "Source"} {number}</legend>
      {children}
    </fieldset>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { NOT_THESE_MAX, type CatalogEntry, type Vintage } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { RefusedLine, type Refused } from "../people/form-parts";
import { maybeDone, useKeyed } from "../people/use-command";
import { WineRow, type WinePageRow } from "./wine-row";
import { sendWine, wineAddress, type AddCommand } from "./wines-api";

const JOIN = "/pilot/people/join";

/** Makes the page of a catalog's wine, and opens it. When pages have the same names already, the person looks at those first. */
export function EntryAdd({ accountId, entry, vintage, page, onSomeoneElse }: {
  accountId: string; entry: CatalogEntry; vintage: Vintage | null; /** Where to come back to after signing in. */ page: string; onSomeoneElse: () => void;
}) {
  const router = useRouter(), title = useRef<HTMLHeadingElement>(null);
  const { sending, run } = useKeyed(accountId, onSomeoneElse);
  const [refused, setRefused] = useState<Refused | null>(null);
  /** Sent without an answer. The same command goes again, so that nothing is added twice. */
  const [stuck, setStuck] = useState<AddCommand | null>(null);
  const [choice, setChoice] = useState<{ command: AddCommand; pages: WinePageRow[] } | null>(null);
  const [isAdded, setIsAdded] = useState(false);
  useEffect(() => { if (choice) title.current?.focus(); }, [choice]);

  async function send(command: AddCommand) {
    setRefused(null);
    const sent = await run("add_wine", command, (operationKey) => sendWine(accountId, operationKey, command));
    if (!sent) return;
    setStuck(maybeDone(sent) ? command : null);
    if (!sent.ok) return setRefused(sent);
    if (sent.data.outcome === "choose") return setChoice({ command, pages: sent.data.pages });
    setIsAdded(true);
    router.push(wineAddress(sent.data.wine));
  }
  const notThese = choice ? [...choice.command.notThese, ...choice.pages.map(({ wineId }) => wineId)] : [];
  const next: AddCommand = stuck ?? { kind: "add_wine", wine: entry, vintage, notThese };
  return (
    <div className="grid justify-items-start gap-md">
      {choice ? (
        <div className="w-full">
          <h3 ref={title} tabIndex={-1} className="font-medium outline-none">Is it one of these?</h3>
          <p className="text-ink-soft">Members added wines with the same names. Nothing was added yet. If you see this wine, open its page.</p>
          <ul className="mt-sm divide-y divide-rule border-y border-rule">{choice.pages.map((wine) => <WineRow key={wine.wineId} wine={wine} />)}</ul>
        </div>
      ) : null}
      {refused ? <RefusedLine refused={refused} page={page} /> : null}
      {refused?.code === "PEOPLE_NOT_JOINED" ? <Link href={JOIN} onClick={guarded(JOIN)} className="inline-flex min-h-11 items-center font-medium underline underline-offset-2 focus-ring">Finish joining</Link> : null}
      {isAdded ? <p role="status" className="text-ink-soft">The wine has a page. Opening it…</p>
        : notThese.length > NOT_THESE_MAX ? <p>Too many wines here have these names, so another one can&apos;t be added.</p>
          : <PressButton tone="primary" busy={sending} onClick={() => void send(next)}>{sending ? "Adding…" : stuck ? "Try again" : choice ? "None of these, add it" : "Add this wine"}</PressButton>}
    </div>
  );
}

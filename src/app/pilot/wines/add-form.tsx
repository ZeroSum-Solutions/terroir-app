"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { NOT_THESE_MAX, WINE_STYLES } from "@/domains/pilot/wines/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { RefusedLine, TextField, TickField, type Refused } from "../people/form-parts";
import { maybeDone, useKeyed } from "../people/use-command";
import { INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { dropDraft, keepDraft, lastDraft, type Draft } from "./last-draft";
import { FIELD_MAX, readWineForm, WINE_FIELDS, type WineProblems } from "./typed-wine";
import { WineRow, type WinePageRow } from "./wine-row";
import { sendWine, wineAddress, type AddCommand } from "./wines-api";

const JOIN = "/pilot/people/join", ME = "/pilot/people/me";
/** Where somebody answers what a refusal asks for. The form lets them go there, and has what they typed when they come back. */
const WAY_ON: Readonly<Record<string, string>> = { PEOPLE_NOT_JOINED: JOIN, PEOPLE_AGE_NEEDED: ME, PEOPLE_CONSENT_NEEDED: ME };
/** Pages with the same names, which the person looks at before theirs is added as another wine. */
type Choice = { command: AddCommand; pages: WinePageRow[] };

/**
 * One wine as somebody reads it off a label. When a page has the same names already, the person says whether theirs is that
 * wine: no name decides it. After a lost answer the fields stay as they were sent, so that "Try again" adds nothing twice.
 */
export function AddForm({ accountId, page, onSomeoneElse }: { accountId: string; page: string; onSomeoneElse: () => void }) {
  const id = useId(), router = useRouter(), form = useRef<HTMLFormElement>(null), note = useRef<HTMLDivElement>(null);
  const { sending, run } = useKeyed(accountId, onSomeoneElse);
  const [draft] = useState(() => lastDraft(accountId));
  const [isDirty, setIsDirty] = useState(draft !== null);
  /** The fields as they were read last. A field that is switched off can't be read. */
  const typed = useRef<Draft>(new Map());
  const [problems, setProblems] = useState<WineProblems>({});
  const [refused, setRefused] = useState<Refused | null>(null);
  const [stuck, setStuck] = useState<AddCommand | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [isAdded, setIsAdded] = useState(false);
  const isFixed = sending || stuck !== null || isAdded;
  // While the person looks at pages that may be their wine, opening one of those is the way on.
  const held = useLeaveGuardWithWords(!isAdded && (sending || stuck !== null || (isDirty && choice === null)),
    sending || stuck ? "We don’t know yet if this wine was added. Wait for the answer or try again, then leave." : "This wine isn’t added yet. Add it, or empty the form, then leave.",
    refused ? WAY_ON[refused.code] ?? null : null);
  // Back in the form it is no longer kept: what happens to this wine now says whether it is kept again.
  useEffect(() => { if (draft) { fillIn(form.current!, draft); dropDraft(); } }, [draft]);
  useEffect(() => { if (refused) note.current?.focus(); }, [refused]);
  // The question goes when the person wants to change the form, and the focus with it.
  const isBack = useRef(false);
  useEffect(() => { if (choice === null && isBack.current) { isBack.current = false; form.current?.querySelector("input")?.focus(); } }, [choice]);

  async function send(command: AddCommand) {
    setRefused(null);
    dropDraft();
    const sent = await run("add_wine", command, (operationKey) => sendWine(accountId, operationKey, command));
    if (!sent) return;
    setStuck(maybeDone(sent) ? command : null);
    if (!sent.ok) {
      if (sent.code in WAY_ON) keepDraft(accountId, typed.current);
      return setRefused(sent);
    }
    if (sent.data.outcome === "choose") return setChoice({ command, pages: sent.data.pages });
    setChoice(null);
    setIsAdded(true);
    router.push(wineAddress(sent.data.wine));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isFixed) return;
    const values = new FormData(event.currentTarget), read = readWineForm(values);
    typed.current = new Map([...values].map(([name, value]) => [name, String(value)]));
    setProblems(read.ok ? {} : read.problems);
    if (read.ok) return void send(read.command);
    const first = WINE_FIELDS.find((field) => read.problems[field]);
    if (first) (event.currentTarget.elements.namedItem(first) as HTMLElement | null)?.focus();
  }
  const field = { id, problems, disabled: isFixed, autoComplete: "off" };
  const said = refused ? (
    <div ref={note} tabIndex={-1} className="grid justify-items-start gap-sm outline-none">
      <RefusedLine refused={refused} page={page} />
      {refused.code === "PEOPLE_NOT_JOINED" ? <Link href={JOIN} onClick={guarded(JOIN)} className="inline-flex min-h-11 items-center text-control font-medium underline underline-offset-2 focus-ring">Finish joining</Link> : null}
    </div>
  ) : null;
  const again = stuck ? (
    <div className="flex flex-wrap gap-sm">
      <PressButton tone="primary" busy={sending} onClick={() => void send(stuck)}>Try again</PressButton>
    </div>
  ) : null;
  return (
    <>
      <form ref={form} onSubmit={submit} noValidate hidden={choice !== null} aria-busy={sending || undefined} className="grid gap-md [&[hidden]]:hidden"
        onInput={() => { dropDraft(); setIsDirty([...new FormData(form.current!).values()].some((value) => value !== "")); setProblems({}); setRefused(null); }}>
        <TextField {...field} name="producer" label="Producer" hint="As the label says it." maxLength={FIELD_MAX.producer} />
        <TextField {...field} name="name" label="Wine" hint="Its name without the year." maxLength={FIELD_MAX.name} />
        <TextField {...field} name="year" label="Vintage" hint="The year on the label. Leave it empty if you don’t know it." inputMode="numeric" maxLength={4} />
        <TickField id={id} name="nonVintage" problems={{}} disabled={isFixed}>The label says no year, because the wine is non-vintage</TickField>
        <div>
          <label htmlFor={`${id}-style`} className="text-control">Style</label>
          <SelectField id={`${id}-style`} name="style" defaultValue="" disabled={isFixed} className={INPUT}>
            <option value="">I don’t know</option>
            {Object.entries(WINE_STYLES).map(([value, words]) => <option key={value} value={value}>{words}</option>)}
          </SelectField>
        </div>
        <TextField {...field} name="country" label="Country" hint="Leave it empty if you don’t know it, as with the two below." maxLength={FIELD_MAX.country} />
        <TextField {...field} name="region" label="Region" maxLength={FIELD_MAX.region} />
        <TextField {...field} name="grapes" label="Grapes" hint="With commas between them, such as Syrah, Grenache." />
        {held}
        {choice ? null : said}
        {again ?? <PressButton type="submit" tone="primary" size="lg" busy={sending} disabled={isAdded} className="justify-self-start">{sending ? "Adding…" : "Add this wine"}</PressButton>}
        {isAdded ? <p role="status" className="text-control text-ink-soft">The wine has a page. Opening it…</p> : null}
      </form>
      {choice ? (
        <Same choice={choice} sending={sending} isStuck={stuck !== null} onBack={() => { isBack.current = true; setChoice(null); setRefused(null); }}
          onNone={() => void send({ ...choice.command, notThese: noneOf(choice) })}>
          {held}{said}{again}
        </Same>
      ) : null}
    </>
  );
}

const noneOf = ({ command, pages }: Choice) => [...command.notThese, ...pages.map(({ wineId }) => wineId)];

function fillIn(form: HTMLFormElement, draft: Draft): void {
  for (const [name, value] of draft) {
    const field = form.elements.namedItem(name);
    if (field instanceof HTMLInputElement && field.type === "checkbox") field.checked = true;
    else if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = value;
  }
}

/** Pages with the same producer and name. Two wines can share both, so the person says which it is. */
function Same({ choice, sending, isStuck, onBack, onNone, children }: {
  choice: Choice; sending: boolean; isStuck: boolean; onBack: () => void; onNone: () => void; children: ReactNode;
}) {
  const { command, pages } = choice, title = useRef<HTMLHeadingElement>(null), { producer, name } = command.wine as Extract<AddCommand["wine"], { producer: string }>;
  // One more "none of these" would have to forget the first pages, which would then come back for ever.
  const isFull = noneOf(choice).length > NOT_THESE_MAX;
  // The form is gone, so this takes over. A second list of pages is another question.
  useEffect(() => { title.current?.focus(); }, [pages]);
  return (
    <section className="grid gap-md">
      <div>
        <h2 ref={title} tabIndex={-1} className="font-serif text-subheading outline-none">Is it one of these?</h2>
        <p className="text-control text-ink-soft wrap-anywhere">{producer}, {name} may be here already. Nothing was added yet. If you see your wine, open its page.</p>
      </div>
      <ul className="divide-y divide-rule border-y border-rule">{pages.map((wine) => <WineRow key={wine.wineId} wine={wine} />)}</ul>
      {children}
      {isFull ? <p className="text-control">Too many wines here have this producer and name, so another one can’t be added under them. If yours is none of these, change what you typed and give more of its name.</p> : null}
      {isStuck ? null : (
        <div className="flex flex-wrap gap-sm">
          {isFull ? null : <PressButton tone="primary" busy={sending} onClick={onNone}>None of these, add mine</PressButton>}
          <PressButton disabled={sending} onClick={onBack}>Change what I typed</PressButton>
        </div>
      )}
    </section>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { PressButton, SECONDARY_LINK } from "@/components/terroir-ui/press-button";
import { SelectField } from "@/components/terroir-ui/select-field";
import { PRODUCER_NAME_MAX } from "@/domains/pilot/producers/port";
import { guarded } from "@/lib/pilot/guarded-link";
import { countries } from "../people/countries";
import { RISK_NOTICE, TextField } from "../people/form-parts";
import { SheetProblem } from "../safety/safety-sheet";
import { INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { nameProblem, tidyName } from "./name-problem";
import { producerHref } from "./producer-words";
import { useFieldProblems } from "./use-field-problems";
import { useProducerCommand } from "./use-producer-command";
import { WayOn } from "./way-on";
import { WhileSignedIn } from "./while-signed-in";

/** Adds a producer that is missing: a name and a country, nothing else. Nobody runs it until somebody's claim is accepted. */
export function AddProducer({ start }: { /** What was looked for and not found. */ start: string }) {
  return (
    <WhileSignedIn typing why="Sign in to add a producer.">
      {(accountId) => <Form accountId={accountId} start={start} />}
    </WhileSignedIn>
  );
}

function Form({ accountId, start }: { accountId: string; start: string }) {
  const router = useRouter();
  const { send, busy, problem } = useProducerCommand(accountId);
  const { problems, refuse, line } = useFieldProblems();
  const [typed, setTyped] = useState(false);
  /** Until the new page is there, another press would add it again. */
  const [added, setAdded] = useState(false);
  const sending = busy !== null || added;
  // While nobody knows if it was added, the same words can go out again, and only those: others would add a second page for good.
  const unsure = problem?.code === "unknown";
  const locked = sending || unsure;
  // After a problem nothing here is worth staying for, and its words lead somewhere else.
  const open = typed && problem === null;
  const held = useLeaveGuardWithWords(!added && (busy !== null || open), busy ? "The producer is being added. Wait for the answer." : "This producer isn’t added yet. Add it, or empty the form first.");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    const form = event.currentTarget, given = new FormData(form);
    const name = String(given.get("name")), country = String(given.get("country"));
    if (!unsure && refuse(form, { name: nameProblem(name), country: country ? null : "Choose the country where they make the wine." })) return;
    const result = await send(unsure ? problem.command : { kind: "add_page", name: tidyName(name), country });
    if (!result) return;
    setAdded(true);
    router.push(producerHref(result.pageId));
  }

  const search = `/pilot/producers?${new URLSearchParams({ name: problem?.command.kind === "add_page" ? problem.command.name : "" })}`;
  return (
    <form
      noValidate onSubmit={submit} className="grid gap-md"
      onChange={(event) => {
        const given = new FormData(event.currentTarget), name = given.get("name");
        setTyped((name !== "" && name !== start) || given.get("country") !== "");
      }}
    >
      <TextField
        id="add" name="name" problems={problems} label="Name of the producer" hint="As it stands on the bottle." defaultValue={start}
        maxLength={PRODUCER_NAME_MAX} autoCapitalize="words" autoComplete="off" readOnly={locked}
      />
      <div className="min-w-0">
        <label htmlFor="add-country" className="text-control">Country</label>
        <p id="add-country-hint" className="text-control text-ink-soft">It can’t be changed later.</p>
        <SelectField
          id="add-country" name="country" defaultValue="" autoComplete="off" disabled={locked} className={INPUT} aria-invalid={problems.country ? true : undefined}
          aria-describedby={problems.country ? "add-country-hint add-country-problem" : "add-country-hint"}
        >
          <option value="">Choose a country</option>
          {countries().map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
        </SelectField>
        {problems.country ? <p id="add-country-problem" className={`mt-xs ${RISK_NOTICE}`}>{problems.country}</p> : null}
      </div>
      {problem ? (
        <div className="grid justify-items-start gap-sm">
          <SheetProblem>{problem.words}</SheetProblem>
          {unsure ? <p className="text-control text-ink-soft">Until that is clear, you can’t change the words. You can also look if it is there now.</p> : null}
          {unsure || problem.code === "PRODUCER_EXISTS" ? <Link href={search} onClick={guarded(search)} className={SECONDARY_LINK}>Look it up</Link> : <WayOn code={problem.code} />}
        </div>
      ) : null}
      {line}
      {held}
      <div><PressButton type="submit" tone="primary" size="lg" busy={sending}>{sending ? "Adding…" : "Add producer"}</PressButton></div>
    </form>
  );
}

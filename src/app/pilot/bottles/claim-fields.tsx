import type { ReactNode } from "react";

import { CLAIM_CONFIDENCES, CLAIM_KINDS, CLAIM_SOURCES } from "@/domains/pilot/bottles/port";

import type { ClaimEntry, ClaimField } from "./claim-check";
import { Choice, Labelled } from "./form-parts";

const two = (value: number) => String(value).padStart(2, "0");
const MONTHS = Array.from({ length: 12 }, (_, index) => [two(index + 1),
  new Intl.DateTimeFormat(undefined, { calendar: "gregory", month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2020, index, 1)))] as const);
const DAYS = Array.from({ length: 31 }, (_, index) => [two(index + 1), String(index + 1)] as const);

/** What the owner knows of a bottle's past. Nothing is chosen for them, and a line that they change starts with what it says. */
export function ClaimFields({ said, field, wrong }: {
  said: ClaimEntry["said"] | null; /** What a field is given, by its name. */ field: (name: ClaimField) => { name: string; className: string; disabled: boolean }; /** What is wrong with it. */ wrong: (name: ClaimField) => ReactNode;
}) {
  const [year, month, day] = said?.when?.split("-") ?? [];
  return (
    <>
      <Labelled label="What happened" problem={wrong("kind")}><Choice {...field("kind")} choices={Object.entries(CLAIM_KINDS)} chosen={said?.kind} /></Labelled>
      <fieldset className="min-w-0">
        <legend className="mb-xs text-control">When, as far as you know</legend>
        <div className="grid gap-sm sm:grid-cols-[1fr_1.5fr_1fr]">
          <Labelled label="Year"><input {...field("when")} name="year" inputMode="numeric" maxLength={4} autoComplete="off" defaultValue={year} /></Labelled>
          <Labelled label="Month"><Choice {...field("when")} name="month" choices={MONTHS} chosen={month} none="Not known" /></Labelled>
          <Labelled label="Day"><Choice {...field("when")} name="day" choices={DAYS} chosen={day} none="Not known" /></Labelled>
        </div>
        {wrong("when")}
      </fieldset>
      <Labelled label="In your words, if you like. Needed for “Something else”." problem={wrong("words")}><textarea {...field("words")} className={`${field("words").className} py-sm`} rows={3} defaultValue={said?.words ?? ""} /></Labelled>
      <Labelled label="How you know" problem={wrong("source")}><Choice {...field("source")} choices={Object.entries(CLAIM_SOURCES)} chosen={said?.source} /></Labelled>
      <Labelled label="How sure you are" problem={wrong("confidence")}><Choice {...field("confidence")} choices={Object.entries(CLAIM_CONFIDENCES)} chosen={said?.confidence} /></Labelled>
    </>
  );
}

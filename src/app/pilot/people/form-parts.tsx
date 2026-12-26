import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { AGE_RULE } from "@/domains/pilot/people/port";
import { SelectField } from "@/components/terroir-ui/select-field";
import { guarded } from "@/lib/pilot/guarded-link";
import { INPUT } from "../setup/setup-api";
import { countries } from "./countries";
import { signInTo } from "./people-api";

/** What the People forms share. The fields keep their own values, so a form reads them once, when it is sent. */

const NOTICE = "rounded-md border px-sm py-xs text-control";
export const RISK_NOTICE = `${NOTICE} border-risk-ink/30 bg-risk-wash text-risk-ink`;
export const OK_NOTICE = `${NOTICE} border-ready-ink/30 bg-ready-wash text-ready-ink`;

/** What is wrong with each field, by its name. */
export type Problems = Record<string, string | null | undefined>;
type Field = { id: string; name: string; problems: Problems };

/** Ties a field to its hint and its problem, so both are read out when it takes the focus. */
function tied({ id, name, problems }: Field, hint = false) {
  const words = [hint ? `${id}-${name}-hint` : null, problems[name] ? `${id}-${name}-problem` : null].filter(Boolean).join(" ");
  return { id: `${id}-${name}`, name, "aria-invalid": problems[name] ? true : undefined, "aria-describedby": words || undefined };
}
function Problem({ id, name, problems }: Field) {
  return problems[name] ? <p id={`${id}-${name}-problem`} className={`mt-xs ${RISK_NOTICE}`}>{problems[name]}</p> : null;
}

/** A label, a line of help, the field and what is wrong with it. */
function Labelled({ label, hint, children, ...field }: Field & { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label className="text-control" htmlFor={`${field.id}-${field.name}`}>{label}</label>
      {hint ? <p id={`${field.id}-${field.name}-hint`} className="text-control text-ink-soft">{hint}</p> : null}
      {children}
      <Problem {...field} />
    </div>
  );
}

export function TextField({ id, name, problems, label, hint, ...input }: Field & { label: string; hint?: string } & ComponentProps<"input">) {
  const field = { id, name, problems };
  return (
    <Labelled {...field} label={label} hint={hint}>
      <input autoCapitalize="none" spellCheck={false} {...input} {...tied(field, hint !== undefined)} className={INPUT} />
    </Labelled>
  );
}

/** A box to tick. It always starts empty: nobody's age or agreement is answered for them. */
export function TickField({ id, name, problems, disabled, children }: Field & { disabled: boolean; children: ReactNode }) {
  const field = { id, name, problems };
  return (
    <div>
      <label className="flex min-h-11 items-start gap-sm py-xs text-control" htmlFor={`${id}-${name}`}>
        <input {...tied(field)} type="checkbox" disabled={disabled} className="mt-0.5 size-5 shrink-0 focus-ring" />
        <span className="min-w-0">{children}</span>
      </label>
      <Problem {...field} />
    </div>
  );
}

/** Self-declared age, and the country whose rule was used. A birth date is never asked for. */
export function AgeFields({ id, problems, disabled }: Omit<Field, "name"> & { disabled: boolean }) {
  const country = { id, name: "country", problems };
  return (
    <div className="grid gap-sm">
      <Labelled {...country} label="Country you live in" hint="Only you can see this. We keep it with your answer about your age.">
        <SelectField {...tied(country, true)} className={INPUT} defaultValue="" disabled={disabled} autoComplete="country">
          <option value="">Choose a country</option>
          {countries().map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
        </SelectField>
      </Labelled>
      <TickField id={id} name="oldEnough" problems={problems} disabled={disabled}>I am {AGE_RULE.minimumAge} or older</TickField>
    </div>
  );
}

export type Refused = { code: string; message: string };
/** Why something was refused, with the way out where this lane has one: signing in again, or an answer that is missing. */
export function RefusedLine({ refused: { code, message }, page }: { refused: Refused; page: string }) {
  const link = "inline-flex min-h-11 items-center font-medium underline focus-ring";
  return (
    <div role="alert" className={RISK_NOTICE}>
      <p>{message}</p>
      {code === "SETUP_AUTH_REQUIRED" ? <a href={signInTo(page)} className={link}>Sign in</a>
        : code === "PEOPLE_AGE_NEEDED" || code === "PEOPLE_CONSENT_NEEDED" ? <Link href="/pilot/people/me" onClick={guarded("/pilot/people/me")} className={link}>Answer on Your profile</Link> : null}
    </div>
  );
}

/** What a member agrees to. It is a stand-in: the owner supplies the real text, under a new version. */
export function MemberTerms() {
  return (
    <div className="grid gap-xs text-control">
      <h3 className="font-medium">Member terms (test build)</h3>
      <p className="text-ink-soft">This is stand-in text for testing. The owner replaces it before real people join.</p>
      <ul className="grid list-disc gap-xs pl-md">
        <li>We keep your email address, handle, name and country, and when you gave each answer on this page.</li>
        <li>Your profile never shows your email address, your country or your own bottles.</li>
        <li>What you share is shown to the people you choose. Moderators can see something that was reported.</li>
      </ul>
    </div>
  );
}

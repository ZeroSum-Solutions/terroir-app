import { randomUUID } from "node:crypto";

import { z } from "zod";

import {
  AGE_RULE, createAccountSchema, isReservedHandle, MEMBER_CONSENT, MEMBER_MARK, type JoinPort, type PeopleCommand,
} from "@/domains/pilot/people/port";
import { endOwnSession } from "@/lib/auth/pinned-session";
import { classifyAuthError } from "@/lib/auth/session-http";
import { createStatelessAuthClient } from "@/lib/auth/stateless-client";
import { reportFailure } from "@/lib/observability/failure-report";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { ReceivingDb } from "../receiving-catalog";
import { createMember } from "./member";
import { callsAs } from "@/lib/pilot/member-calls";
import { callMember, pause, MemberCallFailed, type MemberRpc } from "@/lib/pilot/member-rpc";

type Form = Extract<PeopleCommand, { kind: "create_account" }>;
type ServerClient = NonNullable<ReturnType<typeof createServiceRoleClient>>;
/** Has work go on after the answer was sent. */
type Later = (work: Promise<void>) => void;

/**
 * When the answer goes out, whatever was found by then. Making an account takes longer than finding that the email is in
 * use, so an answer sent when the work is done would tell the two apart. A slow server finishes the work after it.
 */
export const ANSWER_AFTER_MS = 1500;
/** What Auth says about an address it doesn't take, whether anyone uses it or not. */
const BAD_EMAIL = new Set(["validation_failed", "email_address_invalid"]);

function problemWith({ age, consent, handle }: Form) {
  if (age.ruleVersion !== AGE_RULE.version || consent.version !== MEMBER_CONSENT.version) return "PEOPLE_RULES_CHANGED";
  if (!age.oldEnough) return "PEOPLE_AGE_NEEDED";
  if (!consent.agreed) return "PEOPLE_CONSENT_NEEDED";
  return isReservedHandle(handle) ? "PEOPLE_HANDLE_RESERVED" : null;
}

/** The server's own key does this one thing, so no shared helper is given its client. */
const announce = (server: ReceivingDb): MemberRpc => (name, args) => server.rpc(name, args);

/** When the email is in use, nothing about that account is read, tried or changed. */
async function makeAccount(server: ServerClient, { email, password }: Form): Promise<{ id: string } | "in_use" | "bad_email"> {
  const id = randomUUID();
  // Committed before Auth adds the account: the sign-up trigger looks for this row, and makes a restaurant without it.
  const announced = await callMember(announce(server), "open_member_signup", { p_account_id: id }, z.null())
    .catch((cause: unknown) => { throw new MemberCallFailed("sign-up was not announced", { cause, nothingDone: true }); });
  if (!announced.ok) throw new MemberCallFailed("sign-up was not announced", { nothingDone: true });
  // Mail is off, so no message can prove the email. Auth lets nobody sign in without this flag; the mark says what it is worth.
  const make = () => server.auth.admin.createUser({ id, email, password, email_confirm: true, app_metadata: { [MEMBER_MARK]: true } });
  let made = await make();
  // Of two forms with one email at the same moment, Auth answers the second with a fault of its own. Asked again, it knows.
  const askedAgain = made.error !== null && classifyAuthError(made.error) === 503;
  if (askedAgain) made = await make();
  const { data, error } = made;
  if (error?.code === "email_exists") return askedAgain && await isMade(server, id) ? { id } : "in_use";
  if (BAD_EMAIL.has(error?.code ?? "")) return "bad_email";
  if (error) throw new MemberCallFailed("account was not made", { cause: error });
  // An Auth server that ignores the id would have made a restaurant account, which must never join as a member's.
  if (data.user.id !== id) throw new MemberCallFailed("account has another id");
  return { id };
}

/** The first request may have made the account although its answer was lost. Then the email is in use by this very form. */
async function isMade(server: ServerClient, id: string): Promise<boolean> {
  const { data, error } = await server.auth.admin.getUserById(id);
  const ours = data.user?.id === id;
  if (!ours && error?.code !== "user_not_found") report(new MemberCallFailed("can't tell whose account the email is", { cause: error }));
  return ours;
}

/** Joins the new account in a session of its own, which ends here and is handed to nobody. */
async function joinOnce(id: string, form: Form): Promise<void> {
  const { data, error } = await createStatelessAuthClient().auth.signInWithPassword({ email: form.email, password: form.password });
  if (error) throw error;
  const { access_token: accessToken } = data.session;
  try {
    const { handle, displayName, age, consent } = form;
    // Refused, and nothing sent, if this is not the account that was just made.
    const joined = await createMember({ accountId: data.user.id, rpc: callsAs(accessToken) })
      .run({ version: 1, kind: "join", accountId: id, operationKey: randomUUID(), handle, displayName, age, consent });
    // A handle that is taken is the person's to change once they sign in. The answer keeps it to itself.
    if (!joined.ok && joined.code !== "PEOPLE_HANDLE_TAKEN") throw new MemberCallFailed("joining was refused");
  } finally {
    const cause = await endOwnSession(accessToken);
    if (cause) report(Object.assign(new Error("sign-up session left open", { cause }), { code: "CHECK_SESSION_LEFT_OPEN" }));
  }
}

/** The person's answer does not say that something here went wrong, so no response carries it to the record. */
function report(error: unknown): void {
  reportFailure({ route: "/api/pilot/people", operation: "POST", status: 500, error });
}

/**
 * Makes an account for someone who is signed out. The caller has checked the attempt limit and that nobody is signed in.
 * Once the form passes, there is one answer, at one moment, for a new email, a used one and a handle that is taken. If
 * joining fails after the account was made, that is the answer too: the person signs in, and the join page asks for the rest.
 */
export function createDoor(later: Later): JoinPort {
  return {
    async createAccount(sent) {
      const { data: form } = createAccountSchema.safeParse(sent);
      if (!form) return { ok: false, code: "PEOPLE_REQUEST_INVALID" };
      const problem = problemWith(form);
      if (problem) return { ok: false, code: problem };
      const server = createServiceRoleClient();
      if (!server) throw new MemberCallFailed("the server's own key is missing", { nothingDone: true });
      let answered = false;
      const moment = pause(ANSWER_AFTER_MS).then(() => { answered = true; });
      const making = makeAccount(server, form);
      later(making.then(
        (made) => {
          if (typeof made !== "string") return joinOnce(made.id, form).catch(report);
          // Too late to ask for another address: they were told to sign in, and that will not work.
          if (made === "bad_email" && answered) report(new MemberCallFailed("email was refused after the answer"));
        },
        (error: unknown) => { if (answered) report(error); },
      ));
      if (await Promise.race([making, moment]) === "bad_email") return { ok: false, code: "PEOPLE_REQUEST_INVALID" };
      await moment;
      return { ok: true, value: { version: 1, kind: "create_account", next: "sign_in" } };
    },
  };
}

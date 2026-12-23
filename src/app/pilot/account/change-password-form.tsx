"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { PressButton } from "@/components/terroir-ui/press-button";
import { disputeAccount, recheckAccount, recheckEveryTab } from "@/lib/pilot/page-account";
import {
  ACCESS_LINGERS, ACCOUNT_CHANGED, CURRENT_PASSWORD_WRONG, NEW_PASSWORD_MIN, NOT_ALLOWED, PASSWORD_OUTCOME_UNKNOWN, gateRefusalSchema,
  passwordChangedSchema, passwordProblem, passwordRefusalSchema, type ChangePasswordRequest,
} from "@/lib/pilot/account-contract";
import { CARD, INPUT, useAnswerGuard, useLeaveGuard } from "../setup/setup-api";

type Outcome =
  | { kind: "changed"; otherDevicesSignedOut: boolean }
  | { kind: "refused"; code: string; message: string; signedOut: boolean };

/** Sends the change once. An answer that is lost or can't be read is reported as unknown, never as a failure. */
async function sendChange(body: ChangePasswordRequest): Promise<Outcome> {
  const unknown: Outcome = { kind: "refused", code: "PASSWORD_OUTCOME_UNKNOWN", message: PASSWORD_OUTCOME_UNKNOWN, signedOut: false };
  try {
    const response = await fetch("/api/pilot/account/password", {
      method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const payload: unknown = await response.json();
    if (response.ok) {
      const changed = passwordChangedSchema.safeParse(payload);
      return changed.success ? { kind: "changed", otherDevicesSignedOut: changed.data.otherDevicesSignedOut } : unknown;
    }
    const refusal = passwordRefusalSchema.safeParse(payload);
    if (refusal.success) return { kind: "refused", ...refusal.data, signedOut: response.status === 401 };
    // The app's own gate refuses with a message and no code, before anything is sent to Auth.
    return response.status === 403 && gateRefusalSchema.safeParse(payload).success
      ? { kind: "refused", code: "NOT_ALLOWED", message: NOT_ALLOWED, signedOut: false } : unknown;
  } catch {
    return unknown;
  }
}

const FIELDS = [
  { name: "currentPassword", label: "Current password", autoComplete: "current-password" },
  { name: "newPassword", label: "New password", autoComplete: "new-password" },
  { name: "confirmation", label: "New password again", autoComplete: "new-password" },
] as const;

/**
 * The typed passwords stay in the form's own inputs, never in stored state. `checking` holds sending while the page
 * reads again who is signed in; the parent starts the form over for another account.
 */
export function ChangePasswordForm({ accountId, email, checking, onSignedOut, onSomeoneElse }: {
  /** The account on screen. The server changes nothing if it is no longer the one signed in. */
  accountId: string;
  email: string | null;
  checking: boolean;
  onSignedOut: (message: string) => void;
  /** Null clears what was said, once the person here now sends their own change. */
  onSomeoneElse: (message: string | null) => void;
}) {
  const id = useId();
  const [sending, setSending] = useState(false);
  const [visible, setVisible] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "risk"; text: string } | null>(null);
  // Set at once, so a second press in the same moment sends nothing.
  const inFlight = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const answerGuard = useAnswerGuard();
  useLeaveGuard(sending);

  function field(name: (typeof FIELDS)[number]["name"]): HTMLInputElement {
    return formRef.current!.elements.namedItem(name) as HTMLInputElement;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || checking) return;
    const body = { accountId, currentPassword: field("currentPassword").value, newPassword: field("newPassword").value, confirmation: field("confirmation").value };
    const problem = passwordProblem(body);
    if (problem) { setNotice({ tone: "risk", text: problem }); return; }
    inFlight.current = true; setSending(true); setNotice(null); setVisible(false); onSomeoneElse(null);
    const current = answerGuard();
    const outcome = await sendChange(body), someoneElse = outcome.kind === "refused" && outcome.code === ACCOUNT_CHANGED;
    if (someoneElse) disputeAccount(accountId);
    // Someone else may be here now, and the answer is not about them. It can carry a renewed sign-in into the cookie all
    // tabs share, so all ask who is.
    if (!current()) { formRef.current?.reset(); recheckEveryTab(); return; }
    inFlight.current = false; setSending(false);
    // The page has yet to notice who is here now, and they must not find the typed passwords.
    if (someoneElse) { formRef.current?.reset(); onSomeoneElse(outcome.message); recheckAccount(); return; }
    if (outcome.kind === "changed") {
      formRef.current?.reset();
      setNotice(outcome.otherDevicesSignedOut
        ? { tone: "ok", text: `Your password is changed. Your other devices are signed out, and this one stays signed in. ${ACCESS_LINGERS}` }
        : { tone: "risk", text: "Your password is changed, but we couldn't sign out your other devices. Use “Sign out on every device” below." });
      return;
    }
    if (outcome.signedOut) { formRef.current?.reset(); onSignedOut(outcome.message); return; }
    setNotice({ tone: "risk", text: outcome.message });
    if (outcome.code === CURRENT_PASSWORD_WRONG) { field("currentPassword").value = ""; field("currentPassword").focus(); }
  }

  const noticeId = `${id}-notice`;
  // While it isn't certain who is looking, nothing typed can be read or changed.
  const held = sending || checking;
  return (
    <form ref={formRef} onSubmit={submit} noValidate aria-labelledby={`${id}-title`} aria-busy={sending || undefined} className={CARD} method="post">
      <h2 id={`${id}-title`} className="font-serif text-subheading">Change your password</h2>
      <p id={`${id}-rule`} className="mt-xs text-control text-ink-soft">Use at least {NEW_PASSWORD_MIN} characters. Changing it signs out your other devices.</p>
      {/* Tells a password manager which account the new password belongs to. */}
      <input type="text" name="username" autoComplete="username" value={email ?? ""} readOnly hidden />
      <div className="mt-md grid gap-md">
        {FIELDS.map(({ name, label, autoComplete }) => (
          <label key={name} className="block text-control" htmlFor={`${id}-${name}`}>{label}
            <input id={`${id}-${name}`} name={name} type={visible && !held ? "text" : "password"} autoComplete={autoComplete} required readOnly={held}
              autoCapitalize="none" autoCorrect="off" spellCheck={false} className={INPUT}
              aria-describedby={[name === "newPassword" ? `${id}-rule` : null, notice ? noticeId : null].filter(Boolean).join(" ") || undefined} />
          </label>
        ))}
        <label className="flex min-h-11 items-center gap-sm text-control">
          <input type="checkbox" checked={visible} disabled={held} onChange={(event) => setVisible(event.target.checked)} className="size-5 focus-ring" />
          Show passwords
        </label>
      </div>
      {notice ? (
        <p id={noticeId} role={notice.tone === "ok" ? "status" : "alert"}
          className={`mt-md rounded-md border px-sm py-xs text-control ${notice.tone === "ok" ? "border-ready-ink/30 bg-ready-wash text-ready-ink" : "border-risk-ink/30 bg-risk-wash text-risk-ink"}`}>{notice.text}</p>
      ) : null}
      <PressButton type="submit" tone="primary" size="lg" className="mt-md w-full sm:w-auto" busy={sending} disabled={checking}>{sending ? "Changing…" : "Change password"}</PressButton>
    </form>
  );
}

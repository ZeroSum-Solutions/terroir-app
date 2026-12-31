"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import { PressButton } from "@/components/terroir-ui/press-button";
import { FIRST_DAY, reviewsCommandSchema, seenOnSchema, SHOP_MAX, shopSchema } from "@/domains/pilot/reviews/port";
import { readAmount } from "../market/listing-check";
import { PriceFields, type PriceTyped } from "../market/price-fields";
import { RISK_NOTICE } from "../people/form-parts";
import { INPUT, useLeaveGuardWithWords } from "../setup/setup-api";
import { RefusedWithWay } from "./refused";
import { ELSEWHERE, tidy, today } from "./reviews-words";
import type { Outcome, ReviewsSender } from "./use-reviews";

type Problems = { amount?: string; currency?: string; shop?: string; seenOn?: string };

/** Adds what one bottle cost somewhere. `editionId` is what it is about, also after the page turned to another vintage. */
export function PriceForm({ wineId, editionId, isElsewhere, sender, onSaved, onClose }: {
  wineId: string; editionId: string | null; isElsewhere: boolean; sender: ReviewsSender; onSaved: () => void; onClose: () => void;
}) {
  const id = useId(), slot = `price:${wineId}:${editionId}`;
  const [typed, setTyped] = useState<PriceTyped>({ amount: "", currency: "" });
  const [shop, setShop] = useState("");
  const [seenOn, setSeenOn] = useState(() => today());
  const [problems, setProblems] = useState<Problems>({});
  const [refused, setRefused] = useState<Extract<Outcome, { ok: false }> | null>(null);
  const form = useRef<HTMLFormElement>(null), end = useRef<HTMLDivElement>(null);
  const isSending = sender.sending === slot;
  const held = useLeaveGuardWithWords(typed.amount !== "" || shop !== "" || isSending, isSending ? "Your price is still being sent. Wait for the answer, then leave." : "Your price isn't saved yet. Save it, or press Not now, then leave.");
  const goTo = (name: string) => form.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
  useEffect(() => { form.current?.querySelector<HTMLElement>("[name=amount]")?.focus({ preventScroll: true }); }, []);
  // The button that was pressed lost the focus while it was sending.
  useEffect(() => { if (refused) end.current?.focus(); }, [refused]);
  const change = (one: () => void) => { one(); setProblems({}); setRefused(null); };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (sender.busy) return;
    const amount = typed.currency === "" ? null : readAmount(typed.amount, typed.currency);
    const found: Problems = {
      ...(typed.amount.trim() === "" ? { amount: "Write the price first." } : amount && "problem" in amount ? { amount: amount.problem } : {}),
      ...(typed.currency === "" && { currency: "Choose the currency." }),
      ...(!shopSchema.safeParse(tidy(shop)).success && { shop: tidy(shop) === "" ? "Say where it was." : "This name can't be saved. Type it again." }),
      ...((!seenOnSchema.safeParse(seenOn).success || seenOn > today()) && { seenOn: "Choose a day from 2000 until today." }),
    };
    const command = reviewsCommandSchema.safeParse({ kind: "add_price", wineId, editionId, price: amount && "price" in amount ? amount.price : null, shop: tidy(shop), seenOn });
    setProblems(found);
    const [wrong] = Object.keys(found);
    if (wrong !== undefined || !command.success) return goTo(wrong ?? "shop");
    setRefused(null);
    const outcome = await sender.send(slot, command.data);
    if (outcome?.ok) onSaved(); else if (outcome) setRefused(outcome);
  }
  const field = (name: "shop" | "seenOn") => ({
    id: `${id}-${name}`, name, disabled: sender.busy, "aria-invalid": problems[name] ? true : undefined, "aria-describedby": problems[name] ? `${id}-${name}-problem` : undefined, className: INPUT,
  });
  const wrongWith = (name: "shop" | "seenOn") => (problems[name] ? <p id={`${id}-${name}-problem`} className={`mt-xs ${RISK_NOTICE}`}>{problems[name]}</p> : null);
  return (
    <form ref={form} onSubmit={(event) => void save(event)} noValidate aria-label="Add a price" aria-busy={isSending || undefined} className="grid w-full gap-md rounded-card border border-rule bg-surface-raised p-md">
      <PriceFields legend="What one 750 ml bottle cost" reads="You add" typed={typed} problems={problems} disabled={sender.busy} onType={(next) => change(() => setTyped(next))}
        hint={isElsewhere ? ELSEWHERE : editionId === null ? "For the wine, vintage not given. To add a price for one vintage, choose it at the top of the page." : "For the vintage that the page shows."} />
      <div>
        <label htmlFor={`${id}-shop`} className="text-control">Shop, restaurant or website</label>
        <input {...field("shop")} type="text" autoComplete="off" maxLength={SHOP_MAX} dir="auto" value={shop} onChange={(event) => change(() => setShop(event.target.value))} />
        {wrongWith("shop")}
      </div>
      <div>
        <label htmlFor={`${id}-seenOn`} className="text-control">Day you saw or paid it</label>
        <input {...field("seenOn")} type="date" min={FIRST_DAY} max={today()} value={seenOn} onChange={(event) => change(() => setSeenOn(event.target.value))} />
        {wrongWith("seenOn")}
      </div>
      <p className="text-control text-ink-soft">Everyone can see the price, the place and the day, but not that you added it. Moderators can see that if someone reports it.</p>
      {held}
      <div ref={end} tabIndex={-1} className="grid justify-items-start gap-sm outline-none">
        {refused ? <RefusedWithWay refused={refused} /> : null}
        <div className="flex flex-wrap gap-xs">
          <PressButton type="submit" tone="primary" busy={isSending} disabled={sender.busy}>{isSending ? "Saving…" : "Save price"}</PressButton>
          <PressButton disabled={sender.busy} onClick={onClose}>Not now</PressButton>
        </div>
      </div>
    </form>
  );
}

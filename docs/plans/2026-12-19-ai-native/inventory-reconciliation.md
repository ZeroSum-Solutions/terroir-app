# Inventory reconciliation

Date: 2026-12-19 · Status: PROPOSED · Slices 7 and 8 of `README.md`.

## Outcome

After a count, the venue sees expected stock against counted stock for every wine, and
each gap comes with the movements that explain it. Gaps with no explanation stay visible
as unexplained. The system never invents a cause.

## The calculation

For one venue, one cutoff time and one package of one wine:

```
expected = opening stock
         + receipts
         + transfers in − transfers out
         − expected consumption (sales mapped to recipes)
         − documented waste, breakage and comps
variance = counted − expected
```

- The cutoff is explicit. A movement after the cutoff is not in the count.
- Two views are kept apart: the commercial view (what was sold) and the physical view
  (what left the bottle). A sale and its pour are matched, never both deducted.
- Point-of-sale observations do not move stock on their own. The contract in
  `src/domains/pilot/pos/contract.ts` fixes `stockEffect: "none"`.
- Sales map to wine through the effective recipe mapping
  (`src/domains/pilot/pos/mapping-resolution.ts`). Unmapped and ambiguous lines use the
  exception classes in `src/domains/pilot/pos/exceptions.ts`.

## Explanation

Each variance row lists, in order of likelihood and with the evidence rows attached:
unmatched pours, voids and refunds, duplicate imports, late receipts, transfers not
received, unmapped sales lines, count entry against the wrong package or vintage. What is
left is shown as unexplained with its amount.

The assistant reads the same result through a tool. It may phrase the explanation. It may
not change a number.

## Resolution (slice 8)

From a variance row the user can open a proposal: a correction, a waste record, a late
receipt or a mapping fix. The proposal follows the existing flow: reviewed state,
confirmation by a person, replay protection and reversal. A proposal is stale when the
cutoff or the underlying rows changed after review.

## Proof

A sale and a recorded pour can be evidence of the same consumption. The commercial and
physical balances are kept separately and compared at the same cutoff. Required fixture:
one linked sale and pour reduce expected stock exactly once.

Golden closing shifts built from synthetic data, covering: a clean close, voids, a
duplicate import, unmatched pours, a late receipt, a transfer in flight, a concurrent
correction and a reversal. Each fixture has a fixed expected variance table. The same input
gives the same table on every run.

Pass line for a venue trial: one week of real sales reconciles with every variance row
either explained by evidence or shown as unexplained. Not yet run.

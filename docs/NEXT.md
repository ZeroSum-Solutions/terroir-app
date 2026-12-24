# Start here

Where the work stood on 2026-12-24 and what comes next. Rules are in [AGENTS.md](../AGENTS.md).
Replace this page when it is out of date; git keeps the old one.

## What the app is now

One app for three kinds of people: Service (a restaurant's floor), Collection (a cellar at home)
and Discovery (choosing a wine). [persona-flows.md](design/persona-flows.md) lists what each
person needs first and the taps each job takes. [DESIGN.md](../DESIGN.md) holds the look: a grey
field, black ink, one red next step on a screen. Keep it that way: few buttons, titles of six
words or fewer, large rows split by rules, phone first.

## Working on a fresh machine or in a cloud session

- Node 24 and pnpm 10. In a Claude cloud session Node 22 is the default, so put Node 24 first:
  `export PATH=/opt/node24/bin:$PATH`.
- Install and check with the commands in AGENTS.md, "Run and check". Source tests, the type
  check, lint and the build need no database.
- The database stack needs Docker and the Supabase CLI. `pnpm db:bootstrap` builds it from empty;
  [local-stack.md](runbooks/local-stack.md) has the steps. This has not been tried on Linux or in
  a cloud session.
- `pnpm db:types` is pinned to an arm64 image and refuses on another architecture. Change that
  pin on purpose, in its own commit, or run that one command on an arm64 machine.
- A fresh machine has no accounts and no wine. `pnpm demo:restaurant provision` adds a made-up
  restaurant.

## Do next, in this order

1. **#245, stock counts and corrections** (migrations 0191 to 0197; it contains #241, #219 and the guards
   that replace #196). A counted delivery can be corrected, always recorded and with a note, as the owner
   decided on 2026-12-24. The app goes out before the migrations, and the runbook gives the order.
   **Do not land it yet.** The last review (of 75a012bb) found these, checked by reading the code, not yet
   run as tests:
   - 0197: all bottles stand in a bin, the empty home place is counted at zero, the bottles come back: the
     delivery passes as counted, and a replacement of 8 becomes the old number.
   - 0197: one of two bottles is in a bin, the one at home is written off, the bin is counted, the write-off
     is undone and the bin bottle comes back: the partial count passes as whole.
   - 0197: another place is counted between the start and the end of a full count: the full count is ignored.
   - `live-window-stock.ts`, also on `main`: a count begun before the closing count and recorded while the
     report is being read is missed, because the check reads `occurred_at`, not `recorded_at`. The report can
     then say "no difference" when both counts left bottles out.
   Three rounds each found a new hole in the 0197 rule, because it works out from old history whether a
   delivery was counted whole. Replace the rule, don't patch it: a count stands only when it is the last
   thing that happened to the delivery's bottles, in the place where they are. If they moved or changed
   after it, refuse and ask for a new count there first; then the correction goes through.
2. **#230, health questions in Ask.** Not solved. A list of words can't be the gate: each round closed
   the listed examples and left near ones open. Even without a live model, Ask misses "Does Hill Red
   have milk?". In live mode, allow only questions the app recognises as stock, place, delivery or
   count work, and store the refusal with the conversation. **Keep the live model off until then.**
3. **#239, five read tools for Ask** (losses, open bottles, venue, places, settings). Needs one short
   review of its last commit, then it can land.
4. **#236 and #237, better answers in Ask.** Land the screen redirects of #236 first and alone. #237
   needs figures checked by unit against what the tools returned, not by word patterns.
5. **#238, the Ask exam.** Use it to compare guided runs. It can't judge a live model yet.
6. **#234, stuck place changes in Service**, which replaces #223. Three confirmed blockers are listed
   on the pull request.
7. **#231, a damaged stored sales record.** Needs one recovery state and a lock shared by every write.
8. **#165, keep at least a set number of each wine.** Rebuild from `main` with only its own commits.
9. **#240, a live model for a private demo.** After #230. It has never called a provider.

Older drafts, still parked: #187, then #172, then #173 (receiving); #167 and #168 (counts); #170
(currency); #179, then #183 (wine list); #174 (Ask cards); #157 with #169 (batch moves); #188 and #198
(reproduce each fault on `main` first); #181 (only "pour on the house" is still missing). Rebuild each
from `main` and carry over only the named part.

## Switched off or missing

- Password reset is built but off until the site has its final address and a mail service.
  See "Turning password reset on" in [rebuild-release.md](runbooks/rebuild-release.md).
- There is no public hosting, live language model, till connection or invoice photo reading.
  Hosting and paid services need the owner's approval.

## Known faults that are still open

- In Service, a place change with no answer stops every pour once the person's place access is
  gone, and a room name typed on a full device can't be saved or dropped (#234).
- Two tabs can write a stored place change at the same moment; the later one wins
  (`src/domains/custody/venue-place-recovery.ts`).
- Losing access while an edit lives only in memory drops that edit
  (`src/app/pilot/service/feature-access.tsx`).
- A damaged stored sales record keeps offering the same retry
  (`src/app/pilot/count/pos-panel.tsx`, #231).
- Ask refuses some fair questions about names such as "Open Road" or "Box Room".
- Many supplier lists now ask which wine a row means, because a wine is filled in only when its
  full identity matches.
- Ask stops a link that would lose what was typed in it. The browser's own back button can't be
  stopped that way.
- Work typed in Ask is still lost without a question in three places: "Change venue" inside Ask, a
  rejection note when "New chat" is pressed, and the plain links on Receiving's own error pages
  (`src/app/pilot/receiving/receiving-states.tsx`).
- In Collection, if a photo is being checked when you leave the tab and the page then can't refresh,
  you can't leave or sign out until it does. Hold on `photoBusy` only while the form can be used.
- In Collection, removing a photo before its retry succeeds leaves the date and kind you chose, so
  the next bottle asks about unsent work that is already saved.
- In Cellar, a count of a million may clip on a narrow phone. This was not looked at again.
- In Settings, an unsaved venue edit or a typed team email is lost on a venue switch.
- Cellar reads each place from the whole stock list, which is slow for a venue with very many places.
- A personal account that opens `/pilot/cellar` by its address finds nothing there: it is for venues.

In the sample tour (`/pilot/tour`) only:

- Undoing an earlier change leaves later answers with the old amounts, and two equal changes to
  different wines read the same.
- Changing the starting point drops a question that was not sent.
- The strip that offers Undo covers part of the heading on a very short phone.
- "Show another" drops the keyboard focus, and the confirm step shows no ring and names no wine.
- Discover can say how much is left in an open bottle.

Not checked: a screen reader, the iOS keyboard, a real reset email, and the live-database suites
on a clean database.

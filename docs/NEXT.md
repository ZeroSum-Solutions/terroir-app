# Start here

Where the work stood on 2026-12-24, with the consumer side brought up to 2026-12-28, and what comes next. Rules are in [AGENTS.md](../AGENTS.md).
Replace this page when it is out of date; git keeps the old one.

## What the app is now

One app for three kinds of people: Service (a restaurant's floor), Collection (a cellar at home)
and Discovery (choosing a wine). [persona-flows.md](design/persona-flows.md) lists what each
person needs first and the taps each job takes. [DESIGN.md](../DESIGN.md) holds the look: a grey
field, black ink, one red next step on a screen. Keep it that way: few buttons, titles of six
words or fewer, large rows split by rules, phone first.

## Working on a fresh machine or in a cloud session

- Node 24 and pnpm 10. Check `node --version` in a Claude cloud session. If it is older, put Node 24
  first: `export PATH=/opt/node24/bin:$PATH`.
- Install and check with the commands in AGENTS.md, "Run and check". Source tests, the type
  check, lint and the build need no database.
- The database stack needs Docker and the Supabase CLI. `pnpm db:bootstrap` builds it from empty;
  [local-stack.md](runbooks/local-stack.md) has the steps. It works in a cloud session on x86-64
  Linux, in about two minutes, once `dockerd` runs.
- `pnpm db:types` runs one pinned generator image. Its digest covers arm64 and x86-64, and the
  refusal prints the pull command. Change that pin on purpose, in its own commit.
- A fresh machine has no accounts and no wine. `pnpm demo:restaurant provision` adds a made-up
  restaurant. `pnpm demo:consumer` adds four made-up members with wines, a cellar, posts, a sale and a
  chat, once the local app runs.

## Two tracks

The consumer side is built from [2026-12-26-consumer-build.md](plans/2026-12-26-consumer-build.md),
in many small pull requests at once. The list below is the restaurant track. It is worked separately,
and its drafts stay as they are. A migration from either track takes the next free number through the
schema lane in that plan.

## The consumer side on 2026-12-31

In the app, each behind its switch in `surface_switches`: members, posts and comments, wine pages, Inbox,
Learn, Story, Market (0219), Producers (0220), and reviews and prices on a wine page (0222). Clubs has only its stub page.

- A wine page says how such a wine usually tastes, what goes with it, how to serve it, and tells of its region, vintage and grapes. That is
  worked out from the page's facts by `src/domains/pilot/wines/guide/`. Its texts are general notes that nobody in the trade has checked yet.
- Market's sale terms (`market-terms-test-1`) are test wording. The owner approves real terms before real use.
- Not built in Market: a notice to the other side, and a shared bottle history. The seller takes a sold bottle out of their
  collection on the bottle's own page, with the reason "Sold" (0227). A finished sale doesn't do that by itself.
- Nothing links to the waiting claims (`/pilot/producers/manage?claims=waiting`). Add it to the moderation desk.
- Reviews: no ratings from outside Terroir, and reviews are not in a wine's story yet. The rating asks each writer's standing, about
  0.4 ms a review: keep a total per wine before one wine has thousands.
- Producer pages have no photos, no following and no posts of their own yet.

On the restaurant side, `/pilot/setup` takes a whole cellar from an .xlsx or CSV file (0221): dropped or chosen, read in the
browser, checked, then saved 200 rows at a time.

Follow-ups from the last reviews, none of which shows anyone something they could not already read:

- Market: rows stay on an open listing when a re-read gets no answer (`market-lists.tsx`); closing the offer
  form loses its retry key; `offers.tsx` tells its parent what is typed during render; `list-bottle.tsx` keeps
  the new wine, not the sent one, for a retry after the bottle was linked again; an edit takes the bottle's
  newest wine link (0219); `withdraw_offer` locks the listing before it refuses a finished offer (0219).
- Producers: a cached team list shows until it is read again; `withdraw_invite` locks early (0220); a press on
  "Take it back" for an older claim says nothing (`reader-part.tsx`); the directory ignores a changed address;
  the people search is not cancelled when the words change.
- Story: Back to another vintage; reading order against the watch time; marking as read offline says nothing.

## Do next on the restaurant track, in this order

1. **#230, health questions in Ask.** Not solved. A list of words can't be the gate: each round closed
   the listed examples and left near ones open. Even without a live model, Ask misses "Does Hill Red
   have milk?". In live mode, allow only questions the app recognises as stock, place, delivery or
   count work, and store the refusal with the conversation. **Keep the live model off until then.**
2. **#239, five read tools for Ask** (losses, open bottles, venue, places, settings). Needs one short
   review of its last commit, then it can land.
3. **#236 and #237, better answers in Ask.** Land the screen redirects of #236 first and alone. #237
   needs figures checked by unit against what the tools returned, not by word patterns.
4. **#238, the Ask exam.** Use it to compare guided runs. It can't judge a live model yet.
5. **#234, stuck place changes in Service**, which replaces #223. Three confirmed blockers are listed
   on the pull request.
6. **#231, a damaged stored sales record.** Needs one recovery state and a lock shared by every write.
7. **#165, keep at least a set number of each wine.** Rebuild from `main` with only its own commits.
8. **#240, a live model for a private demo.** After #230. It has never called a provider.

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

- A counted delivery stays refused for correction when a count changed the number in another place,
  also after a new count at home (0197). Counting still sets the right number.
- When only another, empty place was counted, the refusal of a correction talks about bottles that moved
  after a count. Say "or only another place was counted" too (`src/app/pilot/receiving/correction-panel.tsx`
  and the correction route).
- The closing-shift report dates a count at the moment it began. A count left open across the opening and
  closing counts and saved later speaks for its start; it is refused when its bottles moved in between.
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

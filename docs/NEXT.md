# Start here

Where the work stood on 2026-12-23 and what comes next. Rules are in [AGENTS.md](../AGENTS.md).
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

1. **#219, a late count can overwrite newer stock.** The fix is written, but its database tests
   have never run. They need a clean database built from `main`. The steps are on the pull request.
2. **#196, undo and corrections that contradict a count.** Start again from its three database
   guards only, on top of #219. The owner decided on 2026-12-24 that
   a counted delivery can be corrected, always recorded and with a note: migration 0197.
3. **#193, the allergy sentence.** Ask Terroir must not answer allergy questions from guesswork.
   Finish this before a live language model is connected.
4. **#198 and #188**, small fixes in Venue settings and in Ask when two people share a device.
5. **#223, stuck place changes in Service.** Rebuild it smaller; do not patch it again. The review
   on the pull request lists what it broke.
6. **#165, keep at least a set number of each wine.** The strongest parked feature.

The other open drafts are parked. Each one says why at the top of its description.

## Switched off or missing

- Password reset is built but off until the site has its final address and a mail service.
  See "Turning password reset on" in [rebuild-release.md](runbooks/rebuild-release.md).
- There is no public hosting, live language model, till connection or invoice photo reading.
  Hosting and paid services need the owner's approval.

## Known faults that are still open

- In Service, a place change with no answer stops every pour once the person's place access is
  gone, and a room name typed on a full device can't be saved or dropped (#223).
- Two tabs can write a stored place change at the same moment; the later one wins
  (`src/domains/custody/venue-place-recovery.ts`).
- Losing access while an edit lives only in memory drops that edit
  (`src/app/pilot/service/feature-access.tsx`).
- A damaged stored sales record keeps offering the same retry
  (`src/app/pilot/count/pos-panel.tsx`).
- Ask refuses some fair questions about names such as "Open Road" or "Box Room".
- Many supplier lists now ask which wine a row means, because a wine is filled in only when its
  full identity matches.
- Ask stops a link that would lose what was typed in it. The browser's own back button can't be
  stopped that way.
- Work typed in Ask is still lost without a question in three places: "Change venue" inside Ask,
  the plain links to home on Team, Set up, Today and a refused Collection, and a rejection note
  when "New chat" is pressed. Send the links through `requestWorkspaceNavigation` and ask first in
  the other two.
- In Collection, if a photo is being checked when you leave the tab and the page then can't refresh,
  you can't leave or sign out until it does. Hold on `photoBusy` only while the form can be used.
- In Collection, removing a photo before its retry succeeds leaves the date and kind you chose, so
  the next bottle asks about unsent work that is already saved.
- In Cellar, an open rack covers the notice that stock may be out of date, a failed refresh with no
  time from the server offers no "Refresh stock", and a count of a million clips on a narrow phone.
- In Discover, a failed stock check stays on screen after the search or filter changes.
- On Start, a click meant for a new tab still asks about work typed in Ask.
- In Settings, an unsaved venue edit or a typed team email is lost on a venue switch.
- Cellar reads each place from the whole stock list, which is slow for a venue with very many places.
- A personal account that opens `/pilot/cellar` by its address finds nothing there: it is for venues.

In the sample tour (`/pilot/tour`) only:

- Undoing an earlier change leaves later answers with the old amounts, and two equal changes to
  different wines read the same.
- Changing the starting point drops a question that was not sent.
- The strip that offers Undo covers part of the heading on a very short phone.
- "Show another" drops the keyboard focus, and the confirm step shows no ring and names no wine.
- "Pour - 20 ml of Fennomar", with a space after the minus, is read as 20 ml.
- A bottle that is too young still offers "Open one", staff answers promise prices that aren't
  shown, and Discover can say how much is left in an open bottle.

Not checked: a screen reader, the iOS keyboard, a real reset email, and the live-database suites
on a clean database.

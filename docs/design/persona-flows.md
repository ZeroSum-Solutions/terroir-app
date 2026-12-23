# Persona flows

Who opens Terroir, what they need first, and what each step costs in taps. Counts
come from reading the code on 2026-12-23, not from watching real users. Typing is
marked "+ typing". "Now" is the app before the Red Field work; "Target" is what the
new screens aim for.

## Service: someone on the floor

Top needs, in order: which bottle and where; record what happened to it; put a
mistake right; know what is waiting.

| Job | Path | Now | Target | Component |
|---|---|---|---|---|
| Find a bottle | Service, search | 1 + typing | 1 + typing | search field, bottle card |
| Pour | bottle, Pour, amount, Record | 3 | 3 | pour form |
| Open | bottle, Open, checks, Record | 4 | 4 | service form |
| Waste or close | bottle, action, reason, Record | 3–4 | 3–4 | service form |
| Undo the last thing | Undo on the receipt, confirm | 3 | 2–3 | receipt |
| Receive a delivery | Receive, match, count, Save | 4–5 | 4–5 | receipt lines |
| Count a shelf | Count, start, lines, Submit | 4 + 2 a line | same | count sheet |
| See what is waiting | Today | 1–2 | 1 | Today list |
| Ask about stock | Ask, question | 1 + typing | 1 + typing | Ask piece |

Ask can look up stock, history and deliveries, and can prepare a delivery or a
count for someone to confirm. It cannot open, pour, waste or close a bottle. It
sends the person to Service for those.

Never removed for speed: naming the exact bottle, the confirm step, "nothing was
saved", "not sure it was saved", and the undo limits.

## Collection: someone with a cellar at home

Top needs, in order: what I own and where it lies; add a bottle; move a bottle;
keep a photo.

| Job | Path | Now | Target | Component |
|---|---|---|---|---|
| Browse | Collection | 0–1 | 0 | bottle wall |
| Find a bottle | search | 1 + typing | 1 + typing | search field |
| See where it lies | bottle | 1 | 1 | bottle detail |
| Add a bottle | place, wine, bottles, Save | about 5 + typing | 3–4 + typing | add form |
| Move a sealed bottle | bottle, Move, place, Save | 4 | 3 | bottle detail |
| Add a photo | bottle, Add photo, file, agree | 3–4 | 3–4 | photo field |
| Take my list away | Export | 1 | 1 | quiet link |

Not in the product yet, so no screen may promise it: recording a bottle as drunk,
prices, drinking windows, import, a drawn cellar, and Ask for a home collection.

## Discovery: someone choosing a wine

Top needs, in order: something for this dish; something like what I enjoy; know it
is here now.

| Job | Path | Now | Target | Component |
|---|---|---|---|---|
| Match a dish | Discover, dish | 1 + typing | 1 + typing | dish field, match |
| Match a taste | same field | typing | typing | same field |
| Why this one | shown on the match | 0 | 0 | reasons |
| Check it is still here | Check again | 1 | 1 | stock line |

Real facts here: producer, wine, vintage, size, sealed and open counts, and the
sourced grapes, style, sweetness and body. There is no photo, price, region or
tasting note, so the screen says nothing about them.

## First sign-in

| | Now | Target |
|---|---|---|
| Choose how to start | 5 taps, 3 steps | 1 tap, 1 step |

"I work with wine" opens the first screen the person may use: Service, then Receive,
then Count, then Today. A goal saved earlier, such as counting, still opens its own
screen while the person may use it. The choice can be changed any time under
Personalize. It never grants permission.
